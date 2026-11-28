import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
  sessionRecord,
  succeeded,
} from "../testing/fake-page";

import {
  heldThroughBusy,
  makeReadCache,
  readSnapshot,
  type ReadTranscript,
} from "./read";
import { agentRecordOf, routineOf } from "./testing/records";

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
    expect(live.results.get("turn_one")).toBe("The worker failed the turn.");
  });
});
