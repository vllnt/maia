import assert from "node:assert/strict";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import {
  type NodeChange,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  type PresentationSessionListResult,
} from "@maiaos/sdk";
import { Clock, Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import { hasRunningTurn, NodeChanges, watchSessionList } from "./live.js";
import {
  PresentationApi,
  PresentationError,
  type SessionListRequest,
} from "./service/index.js";
import { makeSessionListView, type SessionListState } from "./session-view.js";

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
  nodeInstanceId: string,
): PresentationSessionListResult => ({
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: input.generation,
  method: "presentation.session-list.show",
  nodeInstanceId,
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

/** The Node behind the reads: whether it answers, its instance, and the time of each read. */
type NodeStub = { down: boolean; instance: string; reads: number[] };

/**
 * Presentation reads whose Session runs a turn while `turn.current` holds,
 * answered as `node` says; without a stub the Node always answers as
 * `instance_one`.
 */
const presentation = (turn: { current: boolean }, node?: NodeStub) =>
  Layer.succeed(PresentationApi, {
    directory: () => Effect.fail(new PresentationError("unavailable")),
    identifier: Effect.succeed("view_one"),
    projects: () => Effect.fail(new PresentationError("unavailable")),
    sessions: (input) =>
      Effect.gen(function* () {
        node?.reads.push(yield* Clock.currentTimeMillis);
        if (node?.down === true) return yield* new PresentationError("offline");
        return page(input, turn.current, node?.instance ?? "instance_one");
      }),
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

void test("a lost watch resubscribes to the instance the Node reports after a restart", () => {
  const node = { down: false, instance: "instance_one", reads: [] };
  const watched: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const { view } = yield* loadedView;
      // The Node restarts: every watch of its old instance fails.
      node.instance = "instance_two";
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, {
              watch: (instanceId) => {
                watched.push(instanceId);
                return instanceId === "instance_one"
                  ? Stream.fail(new PresentationError("offline"))
                  : Stream.never;
              },
            }),
          ),
        ),
      );
      yield* TestClock.adjust("1 millis");
      yield* TestClock.adjust("3 seconds");
      assert.deepEqual(watched, ["instance_one", "instance_two"]);
      yield* Fiber.interrupt(fiber);
    }).pipe(
      Effect.provide(presentation({ current: false }, node)),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  );
});

void test("a watch lost while the Node is down recovers when it answers, reading the list once per retry period", () => {
  const node = { down: false, instance: "instance_one", reads: [] as number[] };
  const watched: string[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const { view } = yield* loadedView;
      node.reads.splice(0);
      // The Node goes down: its watch fails and the list read after it fails.
      node.down = true;
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, {
              watch: (instanceId) => {
                watched.push(instanceId);
                return instanceId === "instance_one"
                  ? Stream.fail(new PresentationError("offline"))
                  : Stream.never;
              },
            }),
          ),
        ),
      );
      yield* TestClock.adjust("1 millis");
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(watched, ["instance_one"]);
      const whileDown = [...node.reads];
      assert.ok(
        whileDown.length >= 3,
        `read ${String(whileDown.length)} times`,
      );
      const gaps = whileDown
        .slice(1)
        .map((at, index) => at - (whileDown[index] ?? 0));
      assert.ok(
        gaps.every((gap) => gap >= 2000),
        `reads ${gaps.join(", ")} ms apart`,
      );
      // The Node comes back as a new instance.
      node.down = false;
      node.instance = "instance_two";
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(watched, ["instance_one", "instance_two"]);
      yield* Fiber.interrupt(fiber);
    }).pipe(
      Effect.provide(presentation({ current: false }, node)),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  );
});

const isCollector = (value: unknown): value is () => void =>
  typeof value === "function";

/** Heap in use after a full collection; the flag exposes `gc` to a new context. */
const settledHeap = (): number => {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  if (isCollector(collect)) collect();
  return process.memoryUsage().heapUsed;
};

void test("a watch that fails on every retry while the Node is down keeps no memory per retry", () => {
  const retries = 1000;
  const watched = { count: 0 };
  return Effect.runPromise(
    Effect.gen(function* () {
      const { view } = yield* loadedView;
      const fiber = yield* Effect.forkChild(
        watchSessionList(view).pipe(
          Effect.provide(
            Layer.succeed(NodeChanges, {
              watch: () => {
                watched.count += 1;
                return Stream.fail(new PresentationError("offline"));
              },
            }),
          ),
        ),
      );
      yield* TestClock.adjust("1 millis");
      const pass = Effect.forEach(
        Array.from({ length: retries }),
        () => TestClock.adjust("2 seconds"),
        { discard: true },
      );
      // A warm-up of the same count settles caches before the measurement.
      yield* pass;
      const before = settledHeap();
      yield* pass;
      const kept = settledHeap() - before;
      yield* Fiber.interrupt(fiber);
      assert.ok(
        watched.count >= 2 * retries,
        `watched ${String(watched.count)} times`,
      );
      assert.ok(
        kept < 1024 * 1024,
        `${String(retries)} retries kept ${String(Math.round(kept / 1024))} KiB`,
      );
    }).pipe(
      Effect.provide(presentation({ current: false })),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
    ),
  );
});
