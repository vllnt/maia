import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type {
  ApprovalListResult,
  SessionAttachFrame,
  SessionEventsListResult,
  TurnShowResult,
} from "@maiaos/protocol";
import { Effect, Fiber, Queue, Stream } from "effect";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { makeReadySession } from "../../../testing/seeds/index.js";
import {
  assignChildWakeBatches,
  listPendingChildWakes,
  listRemoteChildWatches,
  recordRemoteChildRead,
} from "../storage/index.js";

import {
  callsForRead,
  followedWatches,
  type RemoteChildReader,
  startRemoteChildWakes,
} from "./index.js";

const AT = "2026-08-10T08:00:10.000Z";

const turnEvent = (
  cursor: string,
  eventType: "turn.completed" | "turn.started",
  turnId: string,
) => ({
  commandId: "command_child",
  eventType,
  globalCursor: cursor,
  payload:
    eventType === "turn.completed"
      ? { outputDigest: `sha256:${"0".repeat(64)}`, turnId }
      : { turnId },
  recordedAt: AT,
  schemaVersion: "maia.session-event/v1",
  sessionCursor: cursor,
  sessionId: "session_remote",
});

const page = (
  items: readonly ReturnType<typeof turnEvent>[],
): SessionEventsListResult =>
  // The fixture keeps the fields the reader reads; the Node's own schema checks the rest.
  JSON.parse(
    JSON.stringify({
      headSessionCursor: items.at(-1)?.sessionCursor ?? "0",
      items,
      method: "session.events.list",
      sessionId: "session_remote",
    }),
  ) as SessionEventsListResult;

const noRequests: ApprovalListResult = { items: [], method: "approval.list" };

/** The child's ended turn as its Node shows it, with the result it wrote. */
const shownTurn = (turnId: string, responseText: string): TurnShowResult =>
  // The fixture keeps the fields the reader reads; the Node's own schema checks the rest.
  JSON.parse(
    JSON.stringify({
      method: "turn.show",
      turn: { id: turnId, responseText, state: "completed" },
    }),
  ) as TurnShowResult;

/** A parent here that takes its wakes, with one child linked on Node `node-b`. */
const remoteFamily = () => {
  const database = makeSessionTestDatabase();
  const parent = makeReadySession(database, "", { wakeOnChildSettle: true });
  database
    .prepare(
      `INSERT INTO session_remote_children(child_session_id, parent_session_id,
        node, state, linked_at, updated_at)
        VALUES ('session_remote', ?, 'node-b', 'linked', ?, ?)`,
    )
    .run(parent, AT, AT);
  return { database, parent };
};

const servicesOver = (database: DatabaseSync, reader: RemoteChildReader) => ({
  database: {
    listRemoteChildWatches: () =>
      Effect.sync(() => listRemoteChildWatches(database)),
    recordRemoteChildRead: (
      input: Omit<Parameters<typeof recordRemoteChildRead>[1], "recordedAt">,
    ) =>
      Effect.sync(() => {
        recordRemoteChildRead(database, { ...input, recordedAt: AT });
      }),
  },
  reader,
});

/** A frame of the child's stream; the fixture keeps the fields the follower reads. */
const frameOf = (kind: string, data: unknown): SessionAttachFrame =>
  JSON.parse(
    JSON.stringify({
      correlationId: "request_follow",
      data,
      kind,
      operationId: "session.attach",
      streamId: "stream_follow",
      terminal: false,
    }),
  ) as SessionAttachFrame;

const recordOf = (type: string, extra: object) => ({
  epoch: "epoch_1",
  recordedAt: AT,
  sequence: "1",
  sessionId: "session_remote",
  turnId: "turn_remote",
  type,
  ...extra,
});

const attached = frameOf("attached", {
  epoch: "epoch_1",
  mode: "snapshot",
  sessionId: "session_remote",
});
const turnEnded = frameOf("records", {
  records: [recordOf("turn.completed", { status: "completed" })],
});
const asked = frameOf("records", {
  records: [
    recordOf("item.started", {
      item: { approvalId: "approval_q", kind: "approval_request" },
      itemId: "item_ask",
    }),
  ],
});
const said = frameOf("records", {
  records: [
    recordOf("item.started", {
      item: { kind: "message", text: "Working." },
      itemId: "item_say",
    }),
  ],
});
const heartbeat = frameOf("heartbeat", { sequence: "1" });

/** A Node whose journal commits nothing while the test runs. */
const quiet = {
  awaitAfter: () => Effect.never,
  generation: Effect.succeed(0),
};

/** Waits, without the clock, until the loop has done what the test needs. */
const until = (done: () => boolean) =>
  Effect.gen(function* () {
    yield* Effect.yieldNow;
    if (!done()) return yield* Effect.fail("not yet");
  }).pipe(Effect.eventually);

/** A child Node whose reads count, and whose turn ends once the test says so. */
const countedReader = (
  follow: RemoteChildReader["follow"],
  state: { ended: boolean; reads: number },
): RemoteChildReader => ({
  approvals: () => Effect.succeed(noRequests),
  events: () =>
    Effect.sync(() => {
      state.reads += 1;
      return page(
        state.ended ? [turnEvent("5", "turn.completed", "turn_remote")] : [],
      );
    }),
  follow,
  turn: (_node, turnId) => Effect.succeed(shownTurn(turnId, "CHILD-DONE")),
});

describe("following children on other Nodes", () => {
  it("reads at a new stream, a turn's end or a request, and at nothing else", () => {
    expect([attached, turnEnded, asked].map(callsForRead)).toEqual([
      true,
      true,
      true,
    ]);
    expect([said, heartbeat].map(callsForRead)).toEqual([false, false]);
  });

  it("follows the last linked children of each Node, as many as one bridge streams", () => {
    const watches = ["b", "b", "b", "b", "b", "c"].map((node, index) => ({
      childSessionId: `session_${String(index)}`,
      cursor: "0",
      node,
      parentSessionId: "session_parent",
    }));
    expect(
      followedWatches(watches).map((watch) => watch.childSessionId),
    ).toEqual([
      "session_5",
      "session_4",
      "session_3",
      "session_2",
      "session_1",
    ]);
    expect(
      followedWatches(watches, new Set(["b"])).map(
        (watch) => watch.childSessionId,
      ),
    ).toEqual(["session_5"]);
  });

  it.effect(
    "wakes the parent as soon as the child's stream reports the turn ended, with no interval elapsed",
    () =>
      Effect.gen(function* () {
        const { database, parent } = remoteFamily();
        const frames = yield* Queue.unbounded<SessionAttachFrame>();
        const state = { ended: false, reads: 0 };
        let nudges = 0;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(() => Stream.fromQueue(frames), state),
            ),
            Effect.sync(() => {
              nudges += 1;
            }),
            quiet,
          ),
        );
        yield* until(() => state.reads === 1);
        state.ended = true;
        yield* Queue.offer(frames, turnEnded);
        yield* until(() => nudges === 1);
        expect(listRemoteChildWatches(database)[0]?.cursor).toBe("5");
        assignChildWakeBatches(database);
        expect(listPendingChildWakes(database, 0)[0]?.parentSessionId).toBe(
          parent,
        );
        yield* Fiber.interrupt(loop);
      }),
  );

  it.effect(
    "stops following a child whose parent no longer takes its wakes",
    () =>
      Effect.gen(function* () {
        const { database, parent } = remoteFamily();
        const frames = yield* Queue.unbounded<SessionAttachFrame>();
        const state = { ended: false, reads: 0 };
        let stopped = false;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(
                () =>
                  Stream.fromQueue(frames).pipe(
                    Stream.ensuring(
                      Effect.sync(() => {
                        stopped = true;
                      }),
                    ),
                  ),
                state,
              ),
            ),
            Effect.void,
            quiet,
          ),
        );
        yield* until(() => state.reads === 1);
        database
          .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
          .run(AT, parent);
        yield* Queue.offer(frames, asked);
        yield* until(() => stopped);
        yield* Fiber.interrupt(loop);
      }),
  );
});
