import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { DEFAULT_WORKSPACE_ID } from "../../preview-shell";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";
import { agentRecordOf, routineOf } from "../testing/records";

import {
  heldThroughBusy,
  isUnreachableRefresh,
  makeReadCache,
  readSnapshot,
  type ReadTranscript,
  snapshotOf,
} from "./read";
import { standInPathOf, workspacesOf } from "./snapshot";

const HELD: ReadTranscript = {
  messages: [{ index: 0, role: "user", text: "Fix it", truncated: false }],
  running: true,
  sessionId: "session_one",
};

describe("heldThroughBusy", () => {
  it("keeps the transcript the page shows through a busy read, marked busy", () => {
    expect(heldThroughBusy(HELD, "session_one")).toEqual({
      ...HELD,
      fault: "busy",
    });
  });

  it("shows another Session's busy read as empty and busy, never with the last one's messages", () => {
    expect(heldThroughBusy(HELD, "session_two")).toEqual({
      fault: "busy",
      messages: [],
      notYetRead: true,
      running: false,
      sessionId: "session_two",
    });
    expect(heldThroughBusy(undefined, "session_one").messages).toEqual([]);
  });
});

/** A field of an object the page sent, or nothing. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** The operation and parameters of one request the page sent (its envelope's payload). */
const requestOf = (sent: Sent) => {
  const payload = fieldOf(JSON.parse(sent.body), "payload");
  return {
    method: String(fieldOf(payload, "method")),
    parameters: fieldOf(payload, "parameters"),
  };
};

/** One page of a list of `count` records after the request's cursor, with the next cursor while more remain. */
const pageOf = (
  sent: Sent,
  list: {
    readonly count: number;
    readonly make: (index: number) => object;
    readonly method: string;
  },
) => {
  const cursor = fieldOf(requestOf(sent).parameters, "afterCursor");
  const from =
    typeof cursor === "string" ? Number(cursor.replace("cursor_", "")) : 0;
  const to = Math.min(from + 100, list.count);
  return succeeded(sent, {
    items: Array.from({ length: to - from }, (_, index) =>
      list.make(from + index),
    ),
    method: list.method,
    ...(to < list.count ? { nextCursor: `cursor_${String(to)}` } : {}),
  });
};

/** A record id as the Node writes it: 32 hex digits. */
const hex = (index: number) => index.toString(16).padStart(32, "0");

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

const AT = "2026-11-23T08:00:00.000Z";

/** A Node with one Session whose latest turn failed, and the turn's reason. */
const failedTurn = (sent: Sent) => {
  switch (requestOf(sent).method) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
      ]);
    case "session.list":
      return listed(sent, "session.list", [
        sessionRecord("session_one", {
          latestTurnId: "turn_one",
          latestTurnState: "failed",
          status: "error",
        }),
      ]);
    case "turn.show":
      return succeeded(sent, {
        method: "turn.show",
        turn: {
          createdAt: AT,
          failure: {
            code: "worker_start_failed",
            message: "The worker failed the turn.",
          },
          failureReason: "runtime_failed",
          id: "turn_one",
          input: { text: "Run it", type: "text" },
          revision: "2",
          schemaVersion: 1,
          sessionId: "session_one",
          sessionRevision: "3",
          state: "failed",
          updatedAt: AT,
        },
      });
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

describe("readSnapshot's turn words", () => {
  it("reads why the latest turn failed, for the Failed notice", async () => {
    const page = fakePage(failedTurn);
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.results.get("turn_one")).toEqual({
      code: "worker_start_failed",
      message: "The worker failed the turn.",
    });
  });
});

/**
 * A Node with one Project and one Agent whose `agents.list` answers
 * `answered` reads, then turns away (`busy`), fails (`failed`), stops
 * answering (`unanswered`) or refuses the role (`refused`).
 */
const agentsThatStop = (
  answered: number,
  then: "busy" | "failed" | "refused" | "unanswered" = "unanswered",
) => {
  let reads = 0;
  return (sent: Sent) => {
    switch (requestOf(sent).method) {
      case "project.list":
        return listed(sent, "project.list", [
          projectRecord("project_one", "One"),
        ]);
      case "session.list":
        return listed(sent, "session.list", []);
      case "agents.list":
        reads += 1;
        if (reads > answered && then === "busy")
          return failedWith(
            sent,
            {
              code: "saturated",
              message: "Busy.",
              saturation: "admission",
            },
            429,
          );
        if (reads > answered && then === "failed")
          return failedWith(
            sent,
            { code: "configuration_invalid", message: "Broken." },
            500,
          );
        if (reads > answered && then === "refused")
          return failedWith(
            sent,
            { code: "role_denied", message: "This role may not read Agents." },
            403,
          );
        if (reads > answered) throw new TypeError("Failed to fetch");
        return pageOf(sent, {
          count: 1,
          make: (index) => ({ ...agentRecordOf(), id: `agent_${hex(index)}` }),
          method: "agents.list",
        });
      default:
        return failedWith(sent, { code: "not_found", message: "None." }, 404);
    }
  };
};

describe("readSnapshot's optional parts", () => {
  it("keeps a part's last answer through a busy 429, and drops stale rows on failed, offline or refused refreshes", async () => {
    const busyPage = fakePage(agentsThatStop(1, "busy"));
    const busyRead = readSnapshot(makeReadCache());
    const [first, held] = await Effect.runPromise(
      Effect.gen(function* () {
        const before = yield* busyRead;
        // The connection shares an answer for 2 s; forgetting it sends the second snapshot to the Node.
        yield* (yield* Connection).forgetReads;
        return [before, yield* busyRead] as const;
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(busyPage.platform)),
        ),
      ),
    );
    expect(first.agents).toHaveLength(1);
    expect(held.agents).toHaveLength(1);

    await Promise.all(
      (["unanswered", "failed", "refused"] as const).map(async (fault) => {
        const page = fakePage(agentsThatStop(1, fault));
        const read = readSnapshot(makeReadCache());
        const [before, after] = await Effect.runPromise(
          Effect.gen(function* () {
            const initial = yield* read;
            yield* (yield* Connection).forgetReads;
            return [initial, yield* read] as const;
          }).pipe(
            Effect.provide(
              Layer.succeed(Connection, makeConnection(page.platform)),
            ),
          ),
        );
        expect(before.agents, fault).toHaveLength(1);
        expect(after.agents, fault).toBeUndefined();
      }),
    );
  });

  it("marks failed and offline refreshes unreachable, never busy or clear ones", () => {
    expect(isUnreachableRefresh()).toBe(false);
    expect(isUnreachableRefresh("busy")).toBe(false);
    expect(isUnreachableRefresh("failed")).toBe(true);
    expect(isUnreachableRefresh("offline")).toBe(true);
  });

  it("holds no list past a sign-out: after the signed-out read, even a busy list is absent", async () => {
    const page = fakePage(agentsThatStop(1, "busy"));
    const cache = makeReadCache();
    const second = await Effect.runPromise(
      Effect.gen(function* () {
        yield* readSnapshot(cache);
        yield* snapshotOf(cache, false);
        yield* (yield* Connection).forgetReads;
        return yield* readSnapshot(cache);
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(second.agents).toBeUndefined();
  });

  it("leaves a part absent while the Node never answered it", async () => {
    const page = fakePage(agentsThatStop(0));
    const live = await Effect.runPromise(
      readSnapshot(makeReadCache()).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    expect(live.agents).toBeUndefined();
  });
});
