import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../../connection";
import { DEFAULT_WORKSPACE_ID } from "../../../preview-shell";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
  succeeded,
} from "../../../testing/fake-page";
import { agentRecordOf, routineOf } from "../../testing/records";
import { standInPathOf, workspacesOf } from "../snapshot";
import { fieldOf, hex, pageOf, requestOf } from "../testing/read-fixture";

import { makeReadCache, readSnapshot } from "..";

/** A Node with one Project holding 106 Agents and 108 Routines. */
const longLists = (sent: Sent) => {
  switch (requestOf(sent).method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
      ]);
    case "session.list":
      return listed(sent, "session.list", []);
    case "agents.list":
      return pageOf(sent, {
        count: 106,
        make: (index) => ({ ...agentRecordOf(), id: `agent_${hex(index)}` }),
        method: "agents.list",
      });
    case "routine.list":
      return pageOf(sent, {
        count: 108,
        make: (index) =>
          routineOf(
            { at: "2026-12-01T06:00:00.000Z" },
            { id: `routine_${hex(index)}` },
          ),
        method: "routine.list",
      });
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

describe("readSnapshot", () => {
  it("reads every page of the Agents and Routines, so a list past 100 holds them all", async () => {
    const page = fakePage(longLists);
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.agents).toHaveLength(106);
    expect(live.routines).toHaveLength(108);
    expect(live.more).toBeUndefined();
  });
});

const container = (id: string, name: string) => ({
  createdAt: "2026-12-01T06:00:00.000Z",
  id,
  name,
  revision: "1",
  schemaVersion: "maia.container/v1",
  updatedAt: "2026-12-01T06:00:00.000Z",
});

/** A Workspace of two Projects whose index runs over two pages: the page ends between them. */
const splitIndex = (sent: Sent) => {
  switch (requestOf(sent).method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
        projectRecord("project_two", "Two"),
      ]);
    case "session.list":
      return listed(sent, "session.list", []);
    case "container.index.list": {
      const studio = container("container_studio", "Studio");
      const project = (id: string, name: string) => ({
        id,
        name,
        revision: "1",
      });
      return fieldOf(requestOf(sent).parameters, "afterCursor") === undefined
        ? succeeded(sent, {
            items: [
              {
                container: studio,
                projectCount: 2,
                projects: [project("project_one", "One")],
              },
            ],
            method: "container.index.list",
            nextCursor: "cursor_1",
          })
        : succeeded(sent, {
            items: [
              {
                container: studio,
                projectCount: 2,
                projects: [project("project_two", "Two")],
              },
              {
                container: container("container_empty", "Empty"),
                projectCount: 0,
                projects: [],
              },
            ],
            method: "container.index.list",
          });
    }
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

describe("readSnapshot's Workspaces", () => {
  it("reads every page of the index and joins a Workspace whose Projects run over two", async () => {
    const page = fakePage(splitIndex);
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.containers).toEqual([
      {
        id: "container_studio",
        name: "Studio",
        projectIds: ["project_one", "project_two"],
      },
      { id: "container_empty", name: "Empty", projectIds: [] },
    ]);
  });

  it("reads container.index.list in the first wave and recovers a stand-in route once it answers", async () => {
    const order: string[] = [];
    let containerReads = 0;
    const page = fakePage((sent) => {
      const { method } = requestOf(sent);
      order.push(method);
      if (method === "project.list")
        return listed(sent, "project.list", [
          projectRecord("project_mobile", "Mobile"),
        ]);
      if (method === "session.list") return listed(sent, "session.list", []);
      if (method === "container.index.list") {
        containerReads += 1;
        if (containerReads === 1) throw new TypeError("Failed to fetch");
        return succeeded(sent, {
          items: [
            {
              container: container("container_mobile", "Mobile"),
              projectCount: 1,
              projects: [
                { id: "project_mobile", name: "Mobile", revision: "1" },
              ],
            },
          ],
          method: "container.index.list",
        });
      }
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
    });
    const cache = makeReadCache();
    const [first, second] = await Effect.runPromise(
      Effect.gen(function* () {
        const initial = yield* readSnapshot(cache);
        yield* (yield* Connection).forgetReads;
        return [initial, yield* readSnapshot(cache)] as const;
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(order.slice(0, 2).toSorted()).toEqual([
      "container.index.list",
      "project.list",
    ]);
    expect(workspacesOf(first).map(({ id }) => id)).toEqual([
      DEFAULT_WORKSPACE_ID,
    ]);
    expect(
      standInPathOf(second, {
        kind: "workspace",
        workspaceId: DEFAULT_WORKSPACE_ID,
      }),
    ).toBe("/preview/w/container_mobile");
  });
});

/** Two Projects; `routine.list` answers each Project's own Routines, and both Projects' to a read with no Project. */
const twoProjects = (routineReads: (string | undefined)[]) => (sent: Sent) => {
  const { method, parameters } = requestOf(sent);
  switch (method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
        projectRecord("project_two", "Two"),
      ]);
    case "session.list":
      return listed(sent, "session.list", []);
    case "routine.list": {
      const projectId = fieldOf(parameters, "projectId");
      const asked = typeof projectId === "string" ? projectId : undefined;
      routineReads.push(asked);
      const counts = { ["project_one"]: 2, ["project_two"]: 101 };
      const projects = asked === undefined ? Object.keys(counts) : [asked];
      const routines = projects.flatMap((owner) =>
        Array.from(
          { length: counts[owner as keyof typeof counts] },
          (_, index) =>
            routineOf(
              { at: "2026-12-01T06:00:00.000Z" },
              {
                id: `routine_${hex(index + (owner === "project_one" ? 0 : 1000))}`,
                template: {
                  executor: "codex",
                  projectId: owner,
                  prompt: "Check",
                },
              },
            ),
        ),
      );
      return pageOf(sent, {
        count: routines.length,
        make: (index) => routines[index] ?? {},
        method: "routine.list",
      });
    }
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

describe("readSnapshot's Routines", () => {
  it("reads each Project's Routines with its own filter, every page, so each count is exact", async () => {
    const reads: (string | undefined)[] = [];
    const page = fakePage(twoProjects(reads));
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    // No read of the whole Node's list: one Project's crowd never caps another's count.
    expect(reads).not.toContain(undefined);
    expect(new Set(reads)).toEqual(new Set(["project_one", "project_two"]));
    const owners = (live.routines ?? []).map(
      ({ template }) => template.projectId,
    );
    expect(owners.filter((owner) => owner === "project_one")).toHaveLength(2);
    expect(owners.filter((owner) => owner === "project_two")).toHaveLength(101);
    expect(live.more).toBeUndefined();
  });
});
