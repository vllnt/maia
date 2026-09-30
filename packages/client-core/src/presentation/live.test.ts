import assert from "node:assert/strict";
import test from "node:test";

import type { NodeApiObservationFrame } from "@maiaos/sdk";
import { Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  changeFromFrame,
  hasRunningTurn,
  type NodeChange,
  NodeChanges,
  watchSessionList,
} from "./live.js";
import type { SessionListState, SessionListView } from "./session-view.js";

const checkpoint = {
  coverage: "complete",
  cursor: "cursor_1",
  eventCursor: "9",
  instanceId: "instance_one",
  policyRevision: "1",
  principalId: "principal_one",
  scopeDigest: `sha256:${"a".repeat(64)}`,
} as const;
const frameBase = {
  checkpoint,
  correlationId: "message_one",
  operationId: "observe.events",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  sequence: "1",
  streamId: "stream_one",
  terminal: false,
} as const;

void test("only committed events and snapshots become change signals", () => {
  const record = {
    aggregateId: "session_one",
    aggregateRevision: "5",
    aggregateType: "session",
    eventCursor: "9",
    eventType: "turn.completed",
    recordedAt: "2026-09-30T00:00:00.000Z",
    schemaVersion: "maia.node-observation/v1",
  } as const;
  const frames = [
    { ...frameBase, data: { records: [record] }, kind: "event" },
    { ...frameBase, data: { aggregates: [] }, kind: "snapshot", sequence: "0" },
    { ...frameBase, data: {}, kind: "heartbeat" },
  ] as unknown as NodeApiObservationFrame[];
  assert.deepEqual(frames.map(changeFromFrame), [
    { aggregateTypes: ["session"], kind: "records" },
    { kind: "resync" },
    undefined,
  ]);
});

const liveState = (turn: boolean): SessionListState =>
  ({
    generation: 1,
    page: {
      nodeInstanceId: "instance_one",
      observations: {
        items: [
          {
            sessionId: "session_one",
            ...(turn
              ? { runtime: { turn: { turnId: "turn_one" } } }
              : { runtime: {} }),
          },
        ],
      },
    },
    status: "ready",
  }) as unknown as SessionListState;

const fakeView = (state: { current: SessionListState }) => {
  const refreshes: number[] = [];
  const view = {
    read: Effect.sync(() => state.current),
    refresh: Effect.sync(() => {
      refreshes.push(refreshes.length);
    }),
  } as unknown as SessionListView;
  return { refreshes, view };
};

const withChanges = (queue: Queue.Queue<NodeChange>) =>
  Layer.succeed(NodeChanges, {
    watch: (instanceId) => {
      assert.equal(instanceId, "instance_one");
      return Stream.fromQueue(queue);
    },
  });

void test("rereads once per burst of Session changes and ignores other aggregates", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { refreshes, view } = fakeView({ current: liveState(false) });
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(Effect.provide(withChanges(queue))),
      );
      yield* TestClock.adjust("1 millis");
      yield* Queue.offer(queue, {
        aggregateTypes: ["terminal"],
        kind: "records",
      });
      yield* TestClock.adjust("500 millis");
      assert.equal(refreshes.length, 0);
      yield* Queue.offerAll(queue, [
        { aggregateTypes: ["session"], kind: "records" },
        { aggregateTypes: ["session", "session"], kind: "records" },
        { kind: "resync" },
      ]);
      yield* TestClock.adjust("500 millis");
      assert.equal(refreshes.length, 1);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  ));

void test("polls every two seconds only while a turn runs", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const state = { current: liveState(true) };
      const { refreshes, view } = fakeView(state);
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(Effect.provide(withChanges(queue))),
      );
      yield* TestClock.adjust("4500 millis");
      const whileRunning = refreshes.length;
      assert.ok(whileRunning >= 2, `refreshed ${String(whileRunning)} times`);
      state.current = liveState(false);
      yield* TestClock.adjust("6 seconds");
      assert.ok(refreshes.length <= whileRunning + 1);
      assert.equal(hasRunningTurn(state.current), false);
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  ));
