import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  nodeApiObservationFrameSchema,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationSessionListResult,
} from "@maiaos/sdk";
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  changeFromFrame,
  hasRunningTurn,
  type NodeChange,
  NodeChanges,
  watchSessionList,
} from "./live.js";
import {
  PresentationApi,
  PresentationError,
  type SessionListRequest,
} from "./service.js";
import { makeSessionListView, type SessionListState } from "./session-view.js";

const checkpoint = {
  coverage: "complete",
  cursor: `scur_${"c".repeat(48)}`,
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
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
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
  ].map((frame) => nodeApiObservationFrameSchema.parse(frame));
  assert.deepEqual(frames.map(changeFromFrame), [
    {
      aggregateTypes: ["session"],
      changed: [{ id: "session_one", revision: "5", type: "session" }],
      kind: "records",
    },
    { kind: "resync" },
    undefined,
  ]);
});

const target = {
  containerId: "container_one",
  containerRevision: "2",
  membershipCursor: "cursor_membership",
  projectId: "project_one",
  projectRevision: "3",
};
const runtime = {
  activity: {
    declinedRequests: 0,
    eventCount: 12,
    idleMilliseconds: 800,
    lastEventAt: "2026-09-20T00:00:04.000Z",
    lastEventKind: "stream:content_block_delta",
  },
  health: "working",
  runtime: "claude-code",
  runtimeThreadId: "887b31e7-0000-4000-8000-000000000000",
  startedAt: "2026-09-20T00:00:01.000Z",
  turn: {
    elapsedMilliseconds: 3000,
    runtimeTurnId: "claude.turn.1",
    startedAt: "2026-09-20T00:00:02.000Z",
    turnId: "turn_one",
  },
} as const;
const page = (
  input: SessionListRequest,
  turn: boolean,
): PresentationSessionListResult => ({
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: input.generation,
  method: "presentation.session-list.show",
  nodeInstanceId: "instance_one",
  observations: {
    items: [{ sessionId: "session_one", ...(turn ? { runtime } : {}) }],
    observedAt: "2026-09-20T00:00:05.000Z",
    stallAfterSeconds: 180,
  },
  releaseQualified: false,
  resources: {
    items: [
      {
        createdAt: "2026-09-20T00:00:00.000Z",
        id: "session_one",
        projectId: input.target.projectId,
        revision: "4",
        schemaVersion: 4,
        state: "idle",
        updatedAt: "2026-09-20T00:00:00.000Z",
        workspaceId: "workspace_one",
        workspaceRevision: "1",
      },
    ],
    method: "session.list",
  },
  spec: {
    elements: {
      ["session_0"]: {
        children: [],
        props: { revision: "4", sessionId: "session_one" },
        type: "SessionReference",
      },
      sessions: {
        children: ["session_0"],
        props: {
          containerId: input.target.containerId,
          containerRevision: input.target.containerRevision,
          projectId: input.target.projectId,
          projectRevision: input.target.projectRevision,
        },
        type: "SessionList",
      },
    },
    root: "sessions",
  },
  target: { ...input.target },
  viewId: input.viewId,
});

/** Presentation reads whose Session runs a turn while `turn.current` holds. */
const presentation = (turn: { current: boolean }) =>
  Layer.succeed(PresentationApi, {
    directory: () => Effect.fail(new PresentationError("unavailable")),
    identifier: Effect.succeed("view_one"),
    projects: () => Effect.fail(new PresentationError("unavailable")),
    sessions: (input) => Effect.sync(() => page(input, turn.current)),
  });

/** A loaded Session list view whose refreshes the test counts. */
const loadedView = Effect.gen(function* () {
  const ready = yield* Deferred.make<SessionListState>();
  const view = yield* makeSessionListView(target, (state) => {
    if (state.status === "ready")
      Effect.runSync(Deferred.succeed(ready, state));
  });
  yield* view.load();
  yield* Deferred.await(ready);
  const refreshes: number[] = [];
  return {
    refreshes,
    view: {
      ...view,
      refresh: Effect.sync(() => {
        refreshes.push(refreshes.length);
      }).pipe(Effect.andThen(view.refresh)),
    },
  };
});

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
      const { refreshes, view } = yield* loadedView;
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
    }).pipe(
      Effect.provide(presentation({ current: false })),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  ));

void test("polls every two seconds only while a turn runs", () => {
  const turn = { current: true };
  return Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<NodeChange>();
      const { refreshes, view } = yield* loadedView;
      assert.equal(hasRunningTurn(yield* view.read), true);
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(Effect.provide(withChanges(queue))),
      );
      yield* TestClock.adjust("4500 millis");
      const whileRunning = refreshes.length;
      assert.ok(whileRunning >= 2, `refreshed ${String(whileRunning)} times`);
      turn.current = false;
      yield* TestClock.adjust("6 seconds");
      assert.ok(refreshes.length <= whileRunning + 1);
      assert.equal(hasRunningTurn(yield* view.read), false);
      yield* Fiber.interrupt(fiber);
    }).pipe(
      Effect.provide(presentation(turn)),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  );
});
