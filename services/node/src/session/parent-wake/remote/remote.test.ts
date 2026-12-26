import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import type {
  ApprovalListResult,
  SessionAttachFrame,
  SessionEventsListResult,
  TurnShowResult,
} from "@maiaos/protocol";
import { type Cause, Effect, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { makeReadySession } from "../../../testing/seeds/index.js";
import {
  listRemoteChildWatches,
  recordRemoteChildRead,
} from "../storage/index.js";

import {
  type RemoteChildReader,
  startRemoteChildWakes,
  STREAMS_UNSUPPORTED_CODE,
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

const attached = frameOf("attached", {
  epoch: "epoch_1",
  mode: "snapshot",
  sessionId: "session_remote",
});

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
  it.effect(
    "reads what a lost stream missed at once, then follows the child again after the interval",
    () =>
      Effect.gen(function* () {
        const { database } = remoteFamily();
        const lost = yield* Queue.unbounded<
          SessionAttachFrame,
          Cause.Done | NodeRuntimeError
        >();
        const state = { ended: false, reads: 0 };
        let subscriptions = 0;
        let nudges = 0;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(
                () =>
                  Stream.unwrap(
                    Effect.sync(() => {
                      subscriptions += 1;
                      return subscriptions === 1
                        ? Stream.fromQueue(lost)
                        : Stream.never;
                    }),
                  ),
                state,
              ),
            ),
            Effect.sync(() => {
              nudges += 1;
            }),
            quiet,
          ),
        );
        yield* until(() => state.reads === 1 && subscriptions === 1);
        state.ended = true;
        yield* Queue.fail(
          lost,
          makeNodeRuntimeError("transport_failed", "The bridge closed.", true),
        );
        yield* until(() => nudges === 1);
        expect(subscriptions).toBe(1);
        yield* TestClock.adjust("5 seconds");
        yield* until(() => subscriptions === 2);
        yield* Fiber.interrupt(loop);
      }),
  );

  it.effect(
    "follows no child of a Node whose bridge streams no Session, and reads it at the interval",
    () =>
      Effect.gen(function* () {
        const { database } = remoteFamily();
        const state = { ended: false, reads: 0 };
        let subscriptions = 0;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(
                () =>
                  Stream.unwrap(
                    Effect.sync(() => {
                      subscriptions += 1;
                      return Stream.fail(
                        makeNodeRuntimeError(
                          STREAMS_UNSUPPORTED_CODE,
                          "Node node-b streams no Session over its bridge.",
                        ),
                      );
                    }),
                  ),
                state,
              ),
            ),
            Effect.void,
            quiet,
          ),
        );
        yield* until(() => subscriptions === 1 && state.reads === 2);
        yield* TestClock.adjust("15 seconds");
        yield* until(() => state.reads >= 5);
        expect(subscriptions).toBe(1);
        yield* Fiber.interrupt(loop);
      }),
  );

  it.effect(
    "follows a child linked after the loop started at the next commit, with no interval elapsed",
    () =>
      Effect.gen(function* () {
        const { database } = remoteFamily();
        database.exec("UPDATE sessions SET wake_on_child_settle = 0");
        const committed = yield* Queue.unbounded<true>();
        const commits = {
          awaitAfter: () => Queue.take(committed).pipe(Effect.asVoid),
          generation: Effect.succeed(0),
        };
        const state = { ended: false, reads: 0 };
        let subscriptions = 0;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(
                () =>
                  Stream.unwrap(
                    Effect.sync(() => {
                      subscriptions += 1;
                      return Stream.concat(Stream.make(attached), Stream.never);
                    }),
                  ),
                state,
              ),
            ),
            Effect.void,
            commits,
          ),
        );
        yield* Effect.repeat(Effect.yieldNow, { times: 20 });
        expect([subscriptions, state.reads]).toEqual([0, 0]);
        database.exec("UPDATE sessions SET wake_on_child_settle = 1");
        yield* Queue.offer(committed, true);
        yield* until(() => subscriptions === 1 && state.reads === 1);
        yield* Fiber.interrupt(loop);
      }),
  );

  it.effect(
    "follows a child again after the interval when its stream ends with no error",
    () =>
      Effect.gen(function* () {
        const { database } = remoteFamily();
        const state = { ended: false, reads: 0 };
        let subscriptions = 0;
        const loop = yield* Effect.forkChild(
          startRemoteChildWakes(
            servicesOver(
              database,
              countedReader(
                () =>
                  Stream.unwrap(
                    Effect.sync(() => {
                      subscriptions += 1;
                      return subscriptions === 1
                        ? Stream.make(attached)
                        : Stream.never;
                    }),
                  ),
                state,
              ),
            ),
            Effect.void,
            quiet,
          ),
        );
        yield* until(() => subscriptions === 1 && state.reads >= 2);
        yield* Effect.repeat(Effect.yieldNow, { times: 20 });
        expect(subscriptions).toBe(1);
        yield* TestClock.adjust("5 seconds");
        yield* until(() => subscriptions === 2);
        yield* Fiber.interrupt(loop);
      }),
  );
});
