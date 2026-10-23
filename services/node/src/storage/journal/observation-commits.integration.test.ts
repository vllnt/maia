import { createHash } from "node:crypto";
import { arch, cpus, loadavg, release } from "node:os";
import { join } from "node:path";
import process from "node:process";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  type NodeApiObservationFrame,
} from "@maiaos/protocol";
import { subscribeNodeApiObservations } from "@maiaos/sdk/node";
import {
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Queue,
  Ref,
  type Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import { NodeApiServer } from "../../runtime/node-api/index.js";
import { NodeDatabase, type NodeDatabaseResource } from "../database/index.js";

const token = "b".repeat(43);
const instanceId = "instance_live_lane";
const aggregateId = "session_live";
// `pnpm --filter @maiaos/node test:observation-benchmark` sets this.
const benchmark = process.env.MAIA_OBSERVATION_BENCHMARK === "1";

// The benchmark measures the acceptance shape: idle gaps of 0-3 s, and 60 s
// of idle CPU with the Node API's full observation capacity subscribed.
const settings = {
  idleCpuSeconds: 60,
  maxIdleMs: 3000,
  samples: 100,
  seed: 20_261_001,
  subscribers: 8,
};

const wakeCommits = 20;
const HANG_GUARD = Duration.seconds(30);

// Seeded gaps keep runs comparable before and after a change (mulberry32).
const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 1_831_565_813) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const range = (count: number): readonly number[] =>
  Array.from({ length: count }, (_, index) => index + 1);

const percentile = (sorted: readonly number[], quantile: number): number =>
  sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)] ?? Number.NaN;

const summarize = (samples: readonly number[]) => {
  const sorted = samples.toSorted((left, right) => left - right);
  return {
    maxMs: sorted.at(-1) ?? Number.NaN,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    samples: sorted.length,
  };
};

const withIdleReads = (
  database: NodeDatabaseResource,
  idleReads: Queue.Queue<string>,
): NodeDatabaseResource => ({
  ...database,
  listObservationRecords: (input) =>
    database
      .listObservationRecords(input)
      .pipe(
        Effect.tap((records) =>
          records.length === 0
            ? Queue.offer(idleReads, input.afterCursor)
            : Effect.void,
        ),
      ),
});

const acquireLiveNode = Effect.gen(function* () {
  const filesystem = yield* FileSystem.FileSystem;
  const root = yield* filesystem.makeTempDirectoryScoped({
    prefix: "maia-observation-live-",
  });
  const database = yield* Effect.acquireRelease(
    (yield* NodeDatabase).acquire({
      connectionDescriptorPath: join(root, "connection.json"),
      credentialPath: join(root, "auth.token"),
      databasePath: join(root, "maia.sqlite"),
      endpointAddress: join(root, "node.sock"),
      lockPath: join(root, "instance.lock"),
      observabilityPath: join(root, "events.ndjson"),
      profile: "test",
      runtimeDirectory: root,
      stateDirectory: root,
      transport: "unix",
    }),
    (resource) => resource.release.pipe(Effect.ignore),
  );
  const idleReads = yield* Queue.unbounded<string>();
  const server = yield* (yield* NodeApiServer).acquire({
    cursorSigningKey: Buffer.alloc(32, 23),
    database: withIdleReads(database, idleReads),
    executeRequest: () =>
      Effect.fail(
        makeNodeRuntimeError("internal_error", "Unexpected fixture operation."),
      ),
    instanceId,
    localCredential: token,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { database, idleReads, origin: server.origin };
});
type LiveNode = Effect.Success<typeof acquireLiveNode>;

const liveNode = <TValue, TError>(
  use: (live: LiveNode) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  acquireLiveNode.pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(NodeApiServer.layer),
    Effect.provide(NodeDatabase.layer),
    Effect.provide(NodeFileSystem.layer),
  );

const runLive = <TValue, TError>(
  use: (live: LiveNode) => Effect.Effect<TValue, TError, Scope.Scope>,
) => Effect.runPromise(liveNode(use));

const hangGuard = TestClock.withLive(Effect.sleep(HANG_GUARD)).pipe(
  Effect.andThen(Effect.fail(new Error("The frozen-clock wake test hung."))),
);

const runFrozenLive = <TValue, TError>(
  use: (live: LiveNode) => Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    liveNode(use).pipe(
      Effect.raceFirst(hangGuard),
      Effect.provide(TestClock.layer()),
    ),
  );

// Commits through the Node's own command journal, the production writer path.
const commitEvent = (live: LiveNode, revision: number) => {
  const commandId = `command_live_${String(revision)}`;
  return live.database.commit({
    actorId: "actor_local",
    aggregateId,
    aggregateType: "session",
    commandId,
    eventPayloadJson: "{}",
    eventType: "session.updated",
    expectedRevision: BigInt(revision - 1),
    method: "session.update",
    requestDigest: createHash("sha256").update(commandId).digest("hex"),
    resultJson: "{}",
    targetId: aggregateId,
    targetType: "session",
  });
};

type SubscribeOptions = {
  readonly afterCursor?: string;
  readonly messageId: string;
  readonly origin: string;
};

// The public SDK transport over real loopback WebSockets. The stream ends when
// its consumer stops, and `closed` completes once the peer closed the socket.
const observe = (
  options: SubscribeOptions,
  closed?: Deferred.Deferred<true>,
): Stream.Stream<NodeApiObservationFrame, unknown> =>
  Stream.fromAsyncIterable(
    subscribeNodeApiObservations({
      credential: token,
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin: options.origin,
        transport: "http-websocket",
      },
      subscribe: {
        kind: "subscribe",
        messageId: options.messageId,
        operationId: "observe.events",
        parameters: {
          ...(options.afterCursor === undefined
            ? {}
            : { afterCursor: options.afterCursor }),
          maxBatchRecords: 64,
          scopes: [
            { aggregateId, aggregateType: "session", kind: "aggregate" },
          ],
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
      },
      webSocketFactory: (url, protocols) => {
        const socket = new WebSocket(url, [...protocols]);
        if (closed !== undefined) {
          socket.addEventListener(
            "close",
            () => {
              Deferred.doneUnsafe(closed, Effect.succeed(true));
            },
            { once: true },
          );
        }
        return socket;
      },
    }),
    (error) => error,
  );

type Arrival = {
  readonly eventCursor: string;
  readonly receivedAtNs: bigint;
};

// Starts one subscriber and resolves once its snapshot arrived, so every later
// commit is a change the subscriber must observe live.
const startSubscriber = (
  live: LiveNode,
  messageId: string,
  onFrame: (frame: NodeApiObservationFrame) => Effect.Effect<void>,
) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<true, unknown>();
    yield* observe({ messageId, origin: live.origin }).pipe(
      Stream.runForEach((frame) =>
        frame.kind === "snapshot"
          ? Deferred.succeed(ready, true).pipe(Effect.asVoid)
          : onFrame(frame),
      ),
      Effect.catchCause((cause) => Deferred.failCause(ready, cause)),
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
  });

const recordArrivals =
  (arrivals: Queue.Queue<Arrival>) => (frame: NodeApiObservationFrame) =>
    frame.kind === "event"
      ? Clock.currentTimeNanos.pipe(
          Effect.flatMap((receivedAtNs) =>
            Queue.offerAll(
              arrivals,
              frame.data.records.map((record) => ({
                eventCursor: record.eventCursor,
                receivedAtNs,
              })),
            ),
          ),
          Effect.asVoid,
        )
      : Effect.void;

const awaitIdleRead = (live: LiveNode, afterCursor: string) =>
  Queue.take(live.idleReads).pipe(
    Effect.repeat({ until: (cursor) => cursor === afterCursor }),
  );

const wakeSample = (input: {
  readonly arrivals: Queue.Queue<Arrival>;
  readonly live: LiveNode;
  readonly revision: number;
}) =>
  Effect.gen(function* () {
    yield* awaitIdleRead(input.live, String(input.revision - 1));
    const committed = yield* commitEvent(input.live, input.revision);
    const arrival = yield* Queue.take(input.arrivals);
    expect(arrival.eventCursor).toBe(committed.eventCursor);
  });

const wakeIdleSubscriber = (live: LiveNode) =>
  Effect.gen(function* () {
    const arrivals = yield* Queue.unbounded<Arrival>();
    yield* startSubscriber(
      live,
      "observation_live_wake",
      recordArrivals(arrivals),
    );
    yield* Effect.forEach(
      range(wakeCommits),
      (revision) => wakeSample({ arrivals, live, revision }),
      { discard: true },
    );
  });

// One sample: an idle gap, a commit, and the time until the subscriber has it.
const sampleLatency = (input: {
  readonly arrivals: Queue.Queue<Arrival>;
  readonly idleMs: number;
  readonly live: LiveNode;
  readonly revision: number;
}) =>
  Effect.gen(function* () {
    yield* Effect.sleep(Duration.millis(input.idleMs));
    const committedAt = yield* Clock.currentTimeNanos;
    const committed = yield* commitEvent(input.live, input.revision);
    const arrival = yield* Queue.take(input.arrivals).pipe(
      Effect.timeout(Duration.millis(NODE_API_OBSERVATION_HEARTBEAT_MS * 2)),
    );
    expect(arrival.eventCursor).toBe(committed.eventCursor);
    return Number(arrival.receivedAtNs - committedAt) / 1_000_000;
  });

const measureLatency = (live: LiveNode) =>
  Effect.gen(function* () {
    const arrivals = yield* Queue.unbounded<Arrival>();
    yield* startSubscriber(
      live,
      "observation_live_latency",
      recordArrivals(arrivals),
    );
    const random = seededRandom(settings.seed);
    const latencies = yield* Effect.forEach(
      range(settings.samples),
      (revision) =>
        sampleLatency({
          arrivals,
          idleMs: random() * settings.maxIdleMs,
          live,
          revision,
        }),
    );
    return summarize(latencies);
  });

const measureIdleCpu = (live: LiveNode) =>
  Effect.gen(function* () {
    const heartbeats = yield* Ref.make(0);
    yield* Effect.forEach(
      range(settings.subscribers),
      (index) =>
        startSubscriber(live, `observation_live_idle_${String(index)}`, () =>
          Ref.update(heartbeats, (count) => count + 1),
        ),
      { concurrency: "unbounded", discard: true },
    );
    // Two heartbeat rounds first, so the window measures steady state rather
    // than the first compilation of the heartbeat path.
    yield* Effect.sleep(
      Duration.millis(NODE_API_OBSERVATION_HEARTBEAT_MS * 2 + 1000),
    );
    const before = process.cpuUsage();
    const startedAt = yield* Clock.currentTimeMillis;
    yield* Ref.set(heartbeats, 0);
    yield* Effect.sleep(Duration.seconds(settings.idleCpuSeconds));
    const used = process.cpuUsage(before);
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    const cpuMs = (used.user + used.system) / 1000;
    return {
      cpuMs,
      cpuPercent: (cpuMs / elapsedMs) * 100,
      elapsedMs,
      heartbeatFrames: yield* Ref.get(heartbeats),
      subscribers: settings.subscribers,
    };
  });

// Commits `total` events with bursts and idle gaps, so both the busy re-read
// and the commit wake deliver records.
const commitStream = (live: LiveNode, total: number) => {
  const random = seededRandom(settings.seed + 1);
  return Effect.forEach(
    range(total),
    (revision) =>
      commitEvent(live, revision).pipe(
        Effect.andThen(
          Effect.suspend(() => {
            const roll = random();
            if (roll < 0.005) {
              return Effect.sleep(Duration.millis(random() * 40));
            }
            return roll < 0.2 ? Effect.yieldNow : Effect.void;
          }),
        ),
      ),
    { discard: true },
  );
};

const terminalKinds = new Set(["error", "gap", "reset"]);

type ResumeState = {
  readonly cursor: string;
  readonly received: readonly string[];
  readonly subscriptions: number;
};

const foldFrames = (
  state: ResumeState,
  frames: readonly NodeApiObservationFrame[],
): ResumeState =>
  frames.reduce<ResumeState>((current, frame) => {
    expect(terminalKinds.has(frame.kind)).toBe(false);
    if (frame.kind === "heartbeat") {
      return { ...current, cursor: frame.checkpoint.cursor };
    }
    return frame.kind === "event"
      ? {
          ...current,
          cursor: frame.checkpoint.cursor,
          received: [
            ...current.received,
            ...frame.data.records.map((record) => record.eventCursor),
          ],
        }
      : current;
  }, state);

// Each subscription takes 1-12 frames, closes, and resumes from the last
// signed checkpoint it received.
type ResumeInput = {
  readonly last: string;
  readonly live: LiveNode;
  readonly random: () => number;
};

const readResumed = (
  input: ResumeInput,
  state: ResumeState,
): Effect.Effect<ResumeState, unknown> =>
  state.received.at(-1) === input.last
    ? Effect.succeed(state)
    : Effect.gen(function* () {
        const subscriptions = state.subscriptions + 1;
        const closed = yield* Deferred.make<true>();
        const frames = yield* observe(
          {
            afterCursor: state.cursor,
            messageId: `observation_live_resume_${String(subscriptions)}`,
            origin: input.live.origin,
          },
          closed,
        ).pipe(
          Stream.takeUntil(
            (frame) =>
              frame.kind === "event" &&
              frame.data.records.at(-1)?.eventCursor === input.last,
          ),
          Stream.take(1 + Math.floor(input.random() * 12)),
          Stream.runCollect,
        );
        yield* Deferred.await(closed);
        return yield* readResumed(
          input,
          foldFrames({ ...state, subscriptions }, frames),
        );
      });

const writeBenchmarkReport = (name: string, report: Record<string, unknown>) =>
  Effect.gen(function* () {
    const filesystem = yield* FileSystem.FileSystem;
    const directory = join(
      import.meta.dirname,
      "../../../../../.artifacts/benchmarks",
    );
    yield* filesystem.makeDirectory(directory, { recursive: true });
    yield* filesystem.writeFileString(
      join(directory, name),
      `${JSON.stringify(
        {
          ...report,
          capturedAt: new Date().toISOString(),
          host: {
            architecture: arch(),
            cpuCount: cpus().length,
            cpuModel: cpus()[0]?.model ?? "unknown",
            loadAverage: loadavg(),
            node: process.version,
            osRelease: release(),
            platform: process.platform,
          },
          settings,
        },
        undefined,
        2,
      )}\n`,
    );
  }).pipe(Effect.provide(NodeFileSystem.layer));

describe("Node API live observation lane", () => {
  it(
    "wakes an idle subscriber at each commit while the frozen clock holds back the heartbeat",
    () => runFrozenLive(wakeIdleSubscriber),
    60_000,
  );

  it.runIf(benchmark)(
    "delivers a commit made after an idle gap within the latency budget",
    () =>
      runLive((live) =>
        Effect.gen(function* () {
          const latency = yield* measureLatency(live);
          yield* writeBenchmarkReport("observation-live-latency.json", {
            latency,
          });
          expect(latency.p95Ms).toBeLessThan(50);
        }),
      ),
    20 * 60_000,
  );

  it.runIf(benchmark)(
    "keeps idle CPU flat with every observation slot subscribed",
    () =>
      runLive((live) =>
        Effect.gen(function* () {
          const idle = yield* measureIdleCpu(live);
          yield* writeBenchmarkReport("observation-live-idle.json", { idle });
          // Heartbeats keep their liveness role: one per subscriber per 5 s.
          expect(idle.heartbeatFrames).toBeGreaterThanOrEqual(
            settings.subscribers *
              (Math.floor(
                (settings.idleCpuSeconds * 1000) /
                  NODE_API_OBSERVATION_HEARTBEAT_MS,
              ) -
                1),
          );
        }),
      ),
    5 * 60_000,
  );

  it(
    "delivers 10,000 commits exactly once across forced reconnects",
    () =>
      runLive((live) =>
        Effect.gen(function* () {
          const total = 10_000;
          const closed = yield* Deferred.make<true>();
          const snapshot = yield* observe(
            { messageId: "observation_live_origin", origin: live.origin },
            closed,
          ).pipe(Stream.take(1), Stream.runCollect);
          yield* Deferred.await(closed);
          const origin = snapshot[0];
          if (origin?.kind !== "snapshot")
            throw new Error("Expected a snapshot.");
          expect(origin.checkpoint.eventCursor).toBe("0");
          const writer = yield* commitStream(live, total).pipe(
            Effect.forkScoped,
          );
          const { received, subscriptions } = yield* readResumed(
            {
              last: String(total),
              live,
              random: seededRandom(settings.seed + 2),
            },
            {
              cursor: origin.checkpoint.cursor,
              received: [],
              subscriptions: 0,
            },
          );
          yield* Fiber.join(writer);
          if (benchmark) {
            yield* writeBenchmarkReport("observation-live-exactly-once.json", {
              exactlyOnce: {
                distinct: new Set(received).size,
                received: received.length,
                subscriptions,
                total,
              },
            });
          }
          expect(new Set(received).size).toBe(received.length);
          expect(received).toEqual(range(total).map(String));
          // Resubscribing every 1-12 frames forces hundreds of resumes.
          expect(subscriptions).toBeGreaterThan(100);
        }),
      ),
    180_000,
  );
});
