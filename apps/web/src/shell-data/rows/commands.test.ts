import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  Connection,
  makeConnection,
  type WriteFailure,
} from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  sessionRecord,
  succeeded,
} from "../../testing/fake-page";

import { settleInbox, snoozeInbox, startGoal, stopTurn } from "./commands";

const AT = "2026-11-23T08:00:00.000Z";

const payloadOf = (sent: Sent): object =>
  Reflect.get(JSON.parse(sent.body), "payload") as object;
const methodOf = (sent: Sent): string =>
  String(Reflect.get(payloadOf(sent), "method"));
const parametersOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(payloadOf(sent), "parameters") as Record<string, unknown>;

/** The running turn: its own revision differs from the Session's on purpose. */
const ACTIVE_TURN = { id: "turn_live", revision: "2", state: "running" };

/** The Session's revision, the one `turn.interrupt` takes. */
const SESSION_REVISION = "7";

const interrupted = (sent: Sent) => {
  const { commandId, turnId } = parametersOf(sent);
  return succeeded(sent, {
    delivery: "new",
    method: "turn.interrupt",
    receipt: {
      actorId: "actor_panel",
      aggregateRevision: "3",
      commandId,
      createdAt: AT,
      eventCursor: "1",
      method: "turn.interrupt",
      receiptId: "receipt_interrupt",
      schemaVersion: 1,
      state: "succeeded",
      target: { id: turnId, type: "turn" },
      updatedAt: AT,
    },
    turn: {
      createdAt: AT,
      id: turnId,
      input: { text: "x", type: "text" },
      revision: "3",
      schemaVersion: 1,
      sessionId: "session_one",
      sessionRevision: SESSION_REVISION,
      state: "interrupted",
      updatedAt: AT,
    },
  });
};

/**
 * A Node with a running turn: it answers `turn.queue.list`, `session.show`
 * and `turn.interrupt`, unless `refuse` names a method it refuses.
 */
const nodeWithRunningTurn = (
  refuse: Readonly<Record<string, Parameters<typeof failedWith>[1]>> = {},
) =>
  fakePage((sent) => {
    const method = methodOf(sent);
    const refusal = refuse[method];
    if (refusal !== undefined) return failedWith(sent, refusal);
    switch (method) {
      case "session.show":
        return succeeded(sent, {
          method,
          session: sessionRecord("session_one", {
            revision: SESSION_REVISION,
          }),
        });
      case "turn.interrupt":
        return interrupted(sent);
      case "turn.queue.list":
        return succeeded(sent, {
          activeTurn: ACTIVE_TURN,
          method,
          queue: [],
          sessionId: "session_one",
        });
      default:
        return failedWith(sent, { code: "unknown", message: `No ${method}.` });
    }
  });

const stopOn = (page: ReturnType<typeof fakePage>, turnId = "turn_live") =>
  Effect.runPromise(
    Effect.result(stopTurn("session_one", turnId)).pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );

describe("stopTurn", () => {
  // The Node checks an interrupt against the Session's revision (`requireSessionRevision`), never the turn's.
  it("interrupts the active turn at the Session's revision, the one turn.interrupt takes", async () => {
    const page = nodeWithRunningTurn();
    expect(await stopOn(page)).toMatchObject({ _tag: "Success" });
    const interrupts = page.sent.filter(
      (sent) => methodOf(sent) === "turn.interrupt",
    );
    expect(interrupts.map(parametersOf)).toEqual([
      expect.objectContaining({
        expectedRevision: SESSION_REVISION,
        turnId: "turn_live",
      }),
    ]);
  });

  it("leaves a replacement turn running when the displayed turn already ended", async () => {
    const page = nodeWithRunningTurn();
    expect(await stopOn(page, "turn_earlier")).toMatchObject({
      _tag: "Success",
    });
    expect(page.sent.map(methodOf)).not.toContain("turn.interrupt");
  });

  it("shows the Node's words when it refuses the interrupt for a stale revision", async () => {
    const message =
      "The session revision changed before the turn interrupt was accepted: the session is now at revision 8 (an interrupt takes the session revision); retry at it with the same command id.";
    const page = nodeWithRunningTurn({
      ["turn.interrupt"]: { code: "storage_conflict", message },
    });
    expect(await stopOn(page)).toMatchObject({
      _tag: "Failure",
      failure: { text: message },
    });
  });

  it("says the Node did not say which turn runs when turn.queue.list fails, and interrupts nothing", async () => {
    const page = nodeWithRunningTurn({
      ["turn.queue.list"]: {
        code: "storage_unavailable",
        message: "The queue is unreadable.",
      },
    });
    expect(await stopOn(page)).toMatchObject({
      _tag: "Failure",
      failure: { text: "The Node did not say which turn runs." },
    });
    expect(page.sent.map(methodOf)).not.toContain("turn.interrupt");
  });
});

describe("startGoal", () => {
  it("claims the task at its revision for the longest lease first, and starts no Session when the Node refuses the claim", async () => {
    // A stale revision, not a 401: a 401 also makes the page check its session (`node.status`).
    const page = fakePage((sent) =>
      failedWith(sent, {
        code: "storage_conflict",
        message: "The task changed since revision 4.",
      }),
    );
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const failure = await Effect.runPromise(
      startGoal({
        projectId: "project_one",
        revision: "4",
        taskId: "task_one",
        text: "Ship the release notes",
      }).pipe(Effect.flip, Effect.provide(layer)),
    );
    expect(failure.text).not.toBe("");
    expect(page.sent).toHaveLength(1);
    expect(page.sent[0]?.body).toContain('"method":"board.task.claim"');
    expect(page.sent[0]?.body).toContain('"expectedRevision":"4"');
    expect(page.sent[0]?.body).toContain('"leaseSeconds":3600');
  });
});

const ITEM = { id: `inbox_${"a".repeat(32)}`, revision: "3" };
const runInbox = async (
  command: Effect.Effect<unknown, WriteFailure, Connection>,
) => {
  const page = fakePage((sent) =>
    failedWith(sent, {
      code: "storage_conflict",
      message: "The item changed.",
    }),
  );
  const failure = await Effect.runPromise(
    command.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const [sent] = page.sent;
  return { failure, sent };
};

describe("Inbox Done and Snooze", () => {
  it("settles the item at the revision the page read", async () => {
    const { failure, sent } = await runInbox(settleInbox(ITEM));
    expect(sent === undefined ? "" : methodOf(sent)).toBe("inbox.settle");
    expect(sent === undefined ? {} : parametersOf(sent)).toMatchObject({
      expectedRevision: "3",
      itemId: ITEM.id,
    });
    expect(failure.text).toBe("The item changed.");
  });

  it("snoozes the item until the time given", async () => {
    const { sent } = await runInbox(snoozeInbox(ITEM, AT));
    expect(sent === undefined ? "" : methodOf(sent)).toBe("inbox.snooze");
    expect(sent === undefined ? {} : parametersOf(sent)).toMatchObject({
      expectedRevision: "3",
      itemId: ITEM.id,
      until: AT,
    });
  });
});
