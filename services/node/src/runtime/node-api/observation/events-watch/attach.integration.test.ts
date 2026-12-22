import { performance } from "node:perf_hooks";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import { type CliDependencies, type CliIo, makeCli } from "@maiaos/cli";
import {
  MAIA_PROTOCOL_VERSION,
  MAX_SESSION_ITEM_TEXT_BYTES,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_PROTOCOL,
  SESSION_STREAM_SCHEMA_VERSION,
  type SessionAttachFrame,
  type SessionStreamRecord,
} from "@maiaos/protocol";
import {
  initialSessionAttachView,
  reduceSessionAttach,
  type SessionAttachView,
} from "@maiaos/sdk";
import { attachSession } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Metric,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import { describe, expect, it } from "vitest";

import { ClaudeItemStream } from "../../../../harness/claude/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
  type SessionItemSink,
  type SessionStreamDatabaseOperations,
  type SessionStreamHub,
} from "../../../../session/stream/index.js";
import { writeBenchmarkReport } from "../../../../testing/benchmark-report.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../../testing/database.js";
import { quietObservationCommits } from "../../../../testing/observation-commits.js";
import { NodeApiServer } from "../../index.js";
import { makeLocalNodeRequestExecutor } from "../../request/index.js";

const credential = Buffer.alloc(32, 41).toString("base64url");
const EPOCH = "instance_attach_benchmark";
const HANG_GUARD_MS = 120_000;
// `pnpm --filter @maiaos/node test:observation-benchmark` sets this for
// `pnpm metrics --suite observation`, which records the S12b numbers.
const benchmark = process.env.MAIA_OBSERVATION_BENCHMARK === "1";
/**
 * The S12b budgets: delta to CLI line p95, and catch-up median CPU work. Wall
 * time, and CPU time less so, stretch on a loaded host, so the benchmark holds
 * a run to them and `pnpm test` to ten times each budget, which a hang, an
 * added wait or a tenfold regression still exceeds.
 */
const LATENCY_BUDGET_MS = 100;
const CATCH_UP_CPU_BUDGET_MS = 150;
const BUDGET_FACTOR = benchmark ? 1 : 10;
/** One delta every 20 ms for 3 seconds per streaming Session. */
const STREAM_STEPS = 150;
/** The fewest deltas the stalled-subscriber flood publishes, as in the other benchmarks. */
const MIN_FLOOD_DELTAS = 150;
/** Fails a flood that never stalls the paused subscriber instead of publishing forever. */
const MAX_FLOOD_DELTAS = 2000;
/** Near the cap on one item's text: fewer deltas fill the socket buffers. */
const FLOOD_PADDING = "x".repeat(MAX_SESSION_ITEM_TEXT_BYTES - 1024);
/** Ten times the 150 ms budget plus a margin: a guard against added waits, never the budget. */
const CATCH_UP_WALL_GUARD_MS = 2000;

type Fixture = {
  readonly commits: Map<string, number>;
  readonly endpoint: {
    readonly observationPath: typeof NODE_API_OBSERVATION_PATH;
    readonly operationPath: typeof NODE_API_OPERATION_PATH;
    readonly origin: string;
    readonly transport: "http-websocket";
  };
  readonly hub: SessionStreamHub;
  readonly store: SessionStreamDatabaseOperations;
};

const sessionIds = (count: number) =>
  Array.from({ length: count }, (_, index) => `session_bench_${String(index)}`);

/** Real SQLite, the real hub and the real Node API server on loopback. */
const acquireFixture = (count: number) =>
  Effect.gen(function* () {
    const database = makeSessionTestDatabase();
    sessionIds(count).forEach((sessionId) => {
      database
        .prepare(
          `INSERT INTO sessions(
            session_id, workspace_id, workspace_revision, runtime, profile,
            state, revision, created_at, updated_at
          ) VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
        )
        .run(sessionId, sessionTestRecordedAt, sessionTestRecordedAt);
    });
    const real = makeSessionStreamDatabaseOperations(
      database,
      yield* Semaphore.make(1),
    );
    const commits = new Map<string, number>();
    const store: SessionStreamDatabaseOperations = {
      ...real,
      appendSessionStreamRecords: (records) => {
        new Set(records.map((record) => record.sessionId)).forEach((id) => {
          commits.set(id, (commits.get(id) ?? 0) + 1);
        });
        return real.appendSessionStreamRecords(records);
      },
    };
    const hub = yield* makeSessionStreamHub({ epoch: EPOCH, store });
    const server = yield* (yield* NodeApiServer).acquire({
      attach: { hub, sessionExists: store.sessionStreamSessionExists },
      cursorSigningKey: Buffer.alloc(32, 42),
      database: {
        listObservationRecords: () => Effect.succeed([]),
        observationCommits: quietObservationCommits,
        readEventJournalSnapshot: () =>
          Effect.succeed({
            aggregates: [],
            eventCursor: "0",
            oldestAvailableEventCursor: "1",
          }),
      },
      executeRequest: makeLocalNodeRequestExecutor({
        executeControlRequest: () =>
          Effect.die(new Error("The attach fixture serves no operations.")),
        localCredential: credential,
        status: () =>
          Effect.die(new Error("The attach fixture has no status.")),
      }),
      instanceId: EPOCH,
      localCredential: credential,
      requestForce: Effect.void,
      requestStop: Effect.void,
    });
    return {
      commits,
      endpoint: {
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin: server.origin,
        transport: "http-websocket",
      },
      hub,
      store,
    } satisfies Fixture;
  });

const withFixture = <TValue>(
  count: number,
  use: (fixture: Fixture) => Effect.Effect<TValue, unknown, Scope.Scope>,
): Promise<TValue> =>
  Effect.runPromise(
    Effect.scoped(acquireFixture(count).pipe(Effect.flatMap(use))).pipe(
      Effect.provide(NodeApiServer.layer),
      Effect.timeout(HANG_GUARD_MS),
    ),
  );

const sdkFrames = (
  fixture: Fixture,
  parameters: {
    readonly after?: { readonly epoch: string; readonly sequence: number };
    readonly sessionId: string;
  },
) =>
  Stream.fromAsyncIterable(
    attachSession({
      credential,
      endpoint: fixture.endpoint,
      request: {
        kind: "subscribe",
        messageId: `attach_${parameters.sessionId}`,
        operationId: "session.attach",
        parameters,
        protocolVersion: MAIA_PROTOCOL_VERSION,
        schemaVersion: NODE_API_SCHEMA_VERSION,
      },
    }),
    (cause) => cause,
  );

/** A dependency `session attach` must not call; a call is a defect. */
const unused = (): Effect.Effect<never> =>
  Effect.die(new Error("The attach command called another dependency."));

/** Every other CLI operation; the attach command uses none of them. */
const unusedDependencies = {
  acknowledgeRunDelivery: unused,
  acquireTerminalController: unused,
  attachWorkspaceRepository: unused,
  cancelRunQuestion: unused,
  checkRunInbox: unused,
  closeTerminal: unused,
  createRun: unused,
  createSession: unused,
  createTerminal: unused,
  getReceipt: unused,
  interruptTurn: unused,
  listProjectContext: unused,
  listProjects: unused,
  listReceipts: unused,
  listRuns: unused,
  listSessionEvents: unused,
  listSessions: unused,
  listTasks: unused,
  listTerminalEvents: unused,
  listTerminals: unused,
  listWorkspaces: unused,
  openRunQuestion: unused,
  readStatus: unused,
  readTerminal: unused,
  recordProjectContext: unused,
  registerProject: unused,
  releaseTerminalController: unused,
  replyRunQuestion: unused,
  requestTerminalController: unused,
  resizeTerminal: unused,
  sendTurn: unused,
  settleRunDispatchTerminal: unused,
  showCurrentContext: unused,
  showDispatch: unused,
  showProject: unused,
  showProjectContext: unused,
  showRun: unused,
  showSession: unused,
  showTask: unused,
  showTerminal: unused,
  showTerminalControllerRequest: unused,
  showTurn: unused,
  showWorkspace: unused,
  signalTerminal: unused,
  startSession: unused,
  writeTerminalInput: unused,
} satisfies CliDependencies;

/**
 * The exact `maia session attach` command, its transport bound to the fixture.
 * `synchronized` completes when the command's stream reaches live records.
 */
const runCliAttach = (
  fixture: Fixture,
  sessionId: string,
  viewer: {
    readonly stdout: (text: string) => void;
    readonly synchronized?: Deferred.Deferred<true>;
  },
) => {
  const { stdout, synchronized } = viewer;
  const errors: string[] = [];
  const io: CliIo = { stderr: (text) => errors.push(text), stdout };
  const dependencies: CliDependencies = {
    ...unusedDependencies,
    attachSession: (input) =>
      Effect.succeed({
        ok: true as const,
        value: sdkFrames(fixture, input).pipe(
          Stream.tap((frame) =>
            frame.kind === "synchronized" && synchronized !== undefined
              ? Deferred.succeed(synchronized, true)
              : Effect.void,
          ),
        ),
      }),
  };
  return makeCli(dependencies)(["session", "attach", sessionId], "0.0.0", io);
};

const percentile = (values: readonly number[], fraction: number): number => {
  const sorted = values.toSorted((left, right) => left - right);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ??
    Number.NaN
  );
};

/** The count of attachments the hub told to resync because their queue filled. */
const attachOverflows = Metric.snapshot.pipe(
  Effect.map((samples) => {
    const sample = samples.find(
      ({ id }) => id === "maia_node_session_stream_attach_overflows_total",
    );
    return sample?.type === "Counter" ? Number(sample.state.count) : 0;
  }),
);

type Emitted = Map<string, number>;

/** How a synthetic harness reports one streamed answer. */
type SyntheticHarness = {
  readonly complete: (key: string) => void;
  readonly delta: (key: string, text: string) => void;
  readonly start: (key: string) => void;
};

/** Reports straight to the Session's item sink, as an adapter does. */
const directHarness = (items: SessionItemSink): SyntheticHarness => ({
  complete: (key) => {
    items.itemCompleted({
      item: { kind: "message", role: "assistant", text: "done" },
      key,
      status: "completed",
    });
  },
  delta: (key, text) => {
    items.itemDelta({ key, text });
  },
  start: (key) => {
    items.itemStarted({
      item: { kind: "message", role: "assistant", text: "" },
      key,
    });
  },
});

const claudeEvent = (event: Record<string, unknown>): SDKMessage =>
  Object.fromEntries<unknown>([
    ["event", event],
    ["parent_tool_use_id", JSON.parse("null") as null],
    ["session_id", "11111111-1111-4111-8111-111111111111"],
    ["type", "stream_event"],
    ["uuid", "00000000-0000-4000-8000-000000000000"],
  ]) as unknown as SDKMessage;

/** Claude Agent SDK partial messages, one answer per message, through its adapter. */
const claudeHarness = (items: SessionItemSink): SyntheticHarness => {
  const stream = new ClaudeItemStream(items);
  return {
    complete: () => {
      stream.observe(claudeEvent({ index: 0, type: "content_block_stop" }));
      stream.observe(claudeEvent({ type: "message_stop" }));
    },
    delta: (_key, text) => {
      stream.observe(
        claudeEvent({
          delta: { text, type: "text_delta" },
          index: 0,
          type: "content_block_delta",
        }),
      );
    },
    start: (key) => {
      stream.observe(
        claudeEvent({ message: { id: key }, type: "message_start" }),
      );
      stream.observe(
        claudeEvent(
          Object.fromEntries<unknown>([
            ["content_block", { text: "", type: "text" }],
            ["index", 0],
            ["type", "content_block_start"],
          ]),
        ),
      );
    },
  };
};

const HARNESSES = { claude: claudeHarness, direct: directHarness };
type HarnessName = keyof typeof HARNESSES;

/**
 * A synthetic harness: every Session streams one answer, a delta every 20 ms,
 * and completes it every five deltas so the durable lane commits too.
 */
const streamSession = (
  fixture: Fixture,
  input: {
    readonly emitted: Emitted;
    readonly harness: HarnessName;
    readonly sessionId: string;
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const ingest = yield* fixture.hub.openIngest(input.sessionId);
      const harness = HARNESSES[input.harness](ingest.items);
      ingest.turnStarted("turn_bench");
      yield* Effect.forEach(
        Array.from({ length: STREAM_STEPS }, (_, index) => index),
        (index) =>
          Effect.gen(function* () {
            const key = `item_${String(Math.floor(index / 5))}`;
            if (index % 5 === 0) harness.start(key);
            const marker = `<${input.sessionId}:${String(index)}>`;
            input.emitted.set(marker, performance.now());
            harness.delta(key, marker);
            if (index % 5 === 4) harness.complete(key);
            yield* Effect.sleep("20 millis");
          }),
        { discard: true },
      );
      ingest.turnCompleted("completed");
    }),
  );

const MARKER = /<(session_bench_\d+:\d+)>/gu;

type LatencyRun = {
  readonly commitsPerSecond: number;
  readonly latencies: readonly number[];
};

/** One viewer of one Session, signalling once live and once its last delta renders. */
const watchSession = (
  fixture: Fixture,
  input: {
    readonly emitted: Emitted;
    readonly latencies: number[];
    readonly sessionId: string;
  },
) =>
  Effect.gen(function* () {
    const synchronized = yield* Deferred.make<true>();
    const rendered = yield* Deferred.make<true>();
    const last = `<${input.sessionId}:${String(STREAM_STEPS - 1)}>`;
    const fiber = yield* Effect.forkChild(
      runCliAttach(fixture, input.sessionId, {
        stdout: (text) => {
          const now = performance.now();
          [...text.matchAll(MARKER)].forEach((match) => {
            const marker = `<${match[1] ?? ""}>`;
            const sent = input.emitted.get(marker);
            if (sent !== undefined) input.latencies.push(now - sent);
            if (marker === last)
              Deferred.doneUnsafe(rendered, Effect.succeed(true));
          });
        },
        synchronized,
      }),
    );
    return { fiber, rendered, synchronized };
  });

const measureCliLatency = (
  fixture: Fixture,
  input: {
    readonly harness: HarnessName;
    readonly sessions: number;
    readonly viewers: number;
  },
) =>
  Effect.gen(function* () {
    const ids = sessionIds(input.sessions);
    const emitted: Emitted = new Map();
    const latencies: number[] = [];
    const viewers = yield* Effect.forEach(ids.slice(0, input.viewers), (id) =>
      watchSession(fixture, { emitted, latencies, sessionId: id }),
    );
    // Deltas never reach durable storage, so each viewer attaches before the first.
    yield* Effect.forEach(
      viewers,
      ({ synchronized }) => Deferred.await(synchronized),
      { discard: true },
    ).pipe(Effect.timeout("10 seconds"));
    const started = performance.now();
    yield* Effect.forEach(
      ids,
      (sessionId) =>
        streamSession(fixture, {
          emitted,
          harness: input.harness,
          sessionId,
        }),
      { concurrency: "unbounded", discard: true },
    );
    const seconds = (performance.now() - started) / 1000;
    // Lines keep their order, so the last one rendered means every delta has;
    // a viewer that lost it to a resync stops counting at the hang guard.
    yield* Effect.forEach(viewers, ({ rendered }) => Deferred.await(rendered), {
      discard: true,
    }).pipe(Effect.timeoutOption("10 seconds"));
    yield* Effect.forEach(viewers, ({ fiber }) => Fiber.interrupt(fiber), {
      discard: true,
    });
    const commitsPerSecond =
      Math.max(...ids.map((id) => fixture.commits.get(id) ?? 0)) / seconds;
    return { commitsPerSecond, latencies } satisfies LatencyRun;
  });

const summarize = (run: LatencyRun) => ({
  deltas: run.latencies.length,
  durableWritesPerSecond: run.commitsPerSecond,
  p50Ms: percentile(run.latencies, 0.5),
  p95Ms: percentile(run.latencies, 0.95),
});

const report = (label: string, run: LatencyRun) => {
  const summary = summarize(run);
  process.stdout.write(
    `[s12b] ${label}: ${String(summary.deltas)} deltas, p50 ${summary.p50Ms.toFixed(1)} ms, p95 ${summary.p95Ms.toFixed(1)} ms, max durable writes ${summary.durableWritesPerSecond.toFixed(2)}/s per Session\n`,
  );
};

/** Records the benchmark's evidence; `pnpm test` keeps none. */
const recordBenchmark = (name: string, evidence: Record<string, unknown>) =>
  benchmark
    ? Effect.runPromise(writeBenchmarkReport(name, evidence))
    : Promise.resolve();

const durableTurn = (sessionId: string, count: number): SessionStreamRecord[] =>
  Array.from({ length: count }, (_, index) => ({
    epoch: EPOCH,
    item: {
      kind: "message",
      role: "assistant",
      text: `answer ${String(index)}`,
    },
    itemId: `item_${String(index + 1)}`,
    recordedAt: sessionTestRecordedAt,
    schemaVersion: SESSION_STREAM_SCHEMA_VERSION,
    sequence: index + 1,
    sessionId,
    status: "completed",
    turnId: "turn_seed",
    type: "item.completed",
  }));

const untilSynchronized = (
  frames: Stream.Stream<SessionAttachFrame, unknown>,
) =>
  frames.pipe(
    Stream.takeUntil((frame) => frame.kind === "synchronized"),
    Stream.runFold(
      (): SessionAttachView => initialSessionAttachView,
      reduceSessionAttach,
    ),
  );

describe("session.attach over the real Node API", () => {
  it.each(["direct", "claude"] as const)(
    "renders %s harness deltas as CLI lines at 1 and 100 Sessions with bounded latency and durable writes",
    async (harness) => {
      const one = await withFixture(1, (fixture) =>
        measureCliLatency(fixture, { harness, sessions: 1, viewers: 1 }),
      );
      const hundred = await withFixture(100, (fixture) =>
        measureCliLatency(fixture, { harness, sessions: 100, viewers: 6 }),
      );
      report(`${harness}, 1 Session`, one);
      report(`${harness}, 100 Sessions`, hundred);
      await recordBenchmark(`observation-attach-lines-${harness}.json`, {
        harness,
        hundred: summarize(hundred),
        one: summarize(one),
      });
      expect(one.latencies.length).toBeGreaterThan(100);
      expect(hundred.latencies.length).toBeGreaterThan(600);
      expect(percentile(one.latencies, 0.95)).toBeLessThan(
        LATENCY_BUDGET_MS * BUDGET_FACTOR,
      );
      expect(percentile(hundred.latencies, 0.95)).toBeLessThan(
        LATENCY_BUDGET_MS * BUDGET_FACTOR,
      );
      expect(one.commitsPerSecond).toBeLessThanOrEqual(3);
      expect(hundred.commitsPerSecond).toBeLessThanOrEqual(3);
    },
    HANG_GUARD_MS,
  );

  it("catches up 1,000 durable records with bounded work and then resumes without repeats", async () => {
    const result = await withFixture(1, (fixture) =>
      Effect.gen(function* () {
        const [sessionId = ""] = sessionIds(1);
        yield* fixture.store.appendSessionStreamRecords(
          durableTurn(sessionId, 1000),
        );
        // The budget measures the work of a catch-up, not how long the OS made
        // it wait: this process runs both the client and the server, so its
        // CPU time is the whole cost and does not grow with machine load. The
        // median is the stable statistic; single attaches show GC bursts.
        // CPU time cannot see an added wait (a timer, a batching delay), so the
        // median wall time also gets a hang guard far above any loaded run.
        // The first attach pays one-time costs (module warm-up, JIT), so one
        // unmeasured attach precedes the ten measured ones.
        const timings: number[] = [];
        const walls: number[] = [];
        const views = yield* Effect.forEach(
          Array.from({ length: 11 }, (_, index) => index),
          (index) =>
            Effect.gen(function* () {
              const started = process.cpuUsage();
              const wallStarted = performance.now();
              const view = yield* untilSynchronized(
                sdkFrames(fixture, {
                  after: { epoch: EPOCH, sequence: 0 },
                  sessionId,
                }),
              );
              const { system, user } = process.cpuUsage(started);
              if (index > 0) {
                timings.push((system + user) / 1000);
                walls.push(performance.now() - wallStarted);
              }
              return view;
            }),
        );
        const resumed = yield* untilSynchronized(
          sdkFrames(fixture, {
            after: { epoch: EPOCH, sequence: 1000 },
            sessionId,
          }),
        );
        const otherEpoch = yield* untilSynchronized(
          sdkFrames(fixture, {
            after: { epoch: "instance_old", sequence: 1000 },
            sessionId,
          }),
        );
        return { otherEpoch, resumed, timings, view: views[0], walls };
      }),
    );
    process.stdout.write(
      `[s12b] catch-up of 1,000 records: CPU p50 ${percentile(result.timings, 0.5).toFixed(1)} ms, p95 ${percentile(result.timings, 0.95).toFixed(1)} ms\n`,
    );
    await recordBenchmark("observation-attach-catch-up.json", {
      catchUp: {
        attaches: result.timings.length,
        cpuMedianMs: percentile(result.timings, 0.5),
        cpuP95Ms: percentile(result.timings, 0.95),
        records: 1000,
        wallMedianMs: percentile(result.walls, 0.5),
      },
    });
    expect(percentile(result.timings, 0.5)).toBeLessThan(
      CATCH_UP_CPU_BUDGET_MS * BUDGET_FACTOR,
    );
    expect(percentile(result.walls, 0.5)).toBeLessThan(CATCH_UP_WALL_GUARD_MS);
    expect(result.view?.sequence).toBe(1000);
    expect(result.view?.turns[0]?.items).toHaveLength(256);
    expect(result.resumed.sequence).toBe(1000);
    expect(result.resumed.synchronized).toBe(true);
    expect(result.otherEpoch.epoch).toBe(EPOCH);
    expect(result.otherEpoch.sequence).toBe(1000);
  });

  it("answers an unknown Session or a bad credential without streaming", async () => {
    const outcome = await withFixture(1, (fixture) =>
      Effect.gen(function* () {
        const missing = yield* sdkFrames(fixture, {
          sessionId: "session_missing",
        }).pipe(Stream.runCollect);
        const forged = yield* Effect.exit(
          Stream.fromAsyncIterable(
            attachSession({
              credential: Buffer.alloc(32, 7).toString("base64url"),
              endpoint: fixture.endpoint,
              request: {
                kind: "subscribe",
                messageId: "attach_forged",
                operationId: "session.attach",
                parameters: { sessionId: sessionIds(1)[0] ?? "" },
                protocolVersion: MAIA_PROTOCOL_VERSION,
                schemaVersion: NODE_API_SCHEMA_VERSION,
              },
            }),
            (cause) => cause,
          ).pipe(Stream.runCollect),
        );
        return { forged, missing };
      }),
    );
    expect(outcome.missing).toMatchObject([
      {
        data: { error: { code: "resource_not_found" } },
        kind: "error",
        terminal: true,
      },
    ]);
    expect(Exit.isFailure(outcome.forged)).toBe(true);
  });

  it(
    "resyncs a stalled subscriber without holding back another viewer",
    async () => {
      const outcome = await withFixture(1, (fixture) =>
        Effect.gen(function* () {
          const [sessionId = ""] = sessionIds(1);
          const slow = yield* Effect.acquireRelease(
            Effect.callback<NodeWS.WebSocket>((resume) => {
              const socket = new NodeWS.WebSocket(
                `${fixture.endpoint.origin.replace("http:", "ws:")}${NODE_API_OBSERVATION_PATH}`,
                [NODE_API_WEBSOCKET_PROTOCOL],
              );
              socket.once("open", () => {
                socket.send(
                  JSON.stringify({
                    authentication: {
                      scheme: "maia.node.bearer/v1",
                      token: credential,
                    },
                    kind: "subscribe",
                    messageId: "attach_slow",
                    operationId: "session.attach",
                    parameters: { sessionId },
                    protocolVersion: MAIA_PROTOCOL_VERSION,
                    schemaVersion: NODE_API_SCHEMA_VERSION,
                  }),
                );
                resume(Effect.succeed(socket));
              });
            }),
            (socket) =>
              Effect.sync(() => {
                socket.terminate();
              }),
          );
          const slowKinds: string[] = [];
          const slowClosed = Effect.callback<number>((resume) => {
            slow.on("message", (data) => {
              const text = Buffer.isBuffer(data) ? data.toString("utf8") : "";
              const kind = /"kind":"([a-z]+)"/u.exec(text)?.[1];
              if (kind !== undefined) slowKinds.push(kind);
            });
            slow.once("close", (code) => {
              resume(Effect.succeed(code));
            });
          });
          const closing = yield* Effect.forkChild(slowClosed);
          yield* Effect.sleep("200 millis");
          slow.pause();
          const emitted: Emitted = new Map();
          const latencies: number[] = [];
          const fastAttached = yield* Deferred.make<true>();
          const fast = yield* Effect.forkChild(
            runCliAttach(fixture, sessionId, {
              stdout: (text) => {
                Deferred.doneUnsafe(fastAttached, Effect.succeed(true));
                const now = performance.now();
                [...text.matchAll(MARKER)].forEach((match) => {
                  const sent = emitted.get(`<${match[1] ?? ""}>`);
                  if (sent !== undefined) latencies.push(now - sent);
                });
              },
            }),
          );
          const ingest = yield* fixture.hub.openIngest(sessionId);
          ingest.turnStarted("turn_flood");
          ingest.items.itemStarted({
            item: { kind: "message", role: "assistant", text: "" },
            key: "probe",
          });
          yield* Effect.sync(() => {
            ingest.items.itemDelta({ key: "probe", text: "." });
          }).pipe(
            Effect.andThen(Effect.sleep("20 millis")),
            Effect.repeat({ until: () => Deferred.isDoneUnsafe(fastAttached) }),
            Effect.timeout("10 seconds"),
          );
          ingest.items.itemCompleted({
            item: { kind: "message", role: "assistant", text: "probe" },
            key: "probe",
            status: "completed",
          });
          const overflowsBefore = yield* attachOverflows;
          const overflowed = yield* Effect.gen(function* () {
            const index = emitted.size;
            const key = `flood_${String(index)}`;
            const marker = `<${sessionId}:${String(index)}>`;
            ingest.items.itemStarted({
              item: { kind: "message", role: "assistant", text: "" },
              key,
            });
            emitted.set(marker, performance.now());
            ingest.items.itemDelta({ key, text: `${marker}${FLOOD_PADDING}` });
            ingest.items.itemCompleted({
              item: { kind: "message", role: "assistant", text: "done" },
              key,
              status: "completed",
            });
            yield* Effect.sleep("10 millis");
            return (
              emitted.size >= MIN_FLOOD_DELTAS &&
              (yield* attachOverflows) > overflowsBefore
            );
          }).pipe(
            Effect.repeat({
              until: (done) => done || emitted.size >= MAX_FLOOD_DELTAS,
            }),
          );
          if (!overflowed)
            return yield* Effect.fail(
              new Error(
                `The paused subscriber did not fill its queue within ${String(MAX_FLOOD_DELTAS)} deltas.`,
              ),
            );
          yield* Effect.sleep("300 millis");
          slow.resume();
          const code = yield* Fiber.join(closing).pipe(
            Effect.timeout("10 seconds"),
          );
          yield* Fiber.interrupt(fast);
          return { code, deltas: emitted.size, latencies, slowKinds };
        }),
      );
      process.stdout.write(
        `[s12b] beside a stalled subscriber: ${String(outcome.latencies.length)} deltas, p95 ${percentile(outcome.latencies, 0.95).toFixed(1)} ms; stalled close ${String(outcome.code)}, last frame ${outcome.slowKinds.at(-1) ?? "none"}\n`,
      );
      await recordBenchmark("observation-attach-stalled.json", {
        stalled: {
          closeCode: outcome.code,
          deltas: outcome.deltas,
          lastFrame: outcome.slowKinds.at(-1) ?? "none",
          p95Ms: percentile(outcome.latencies, 0.95),
        },
      });
      expect(outcome.deltas).toBeGreaterThanOrEqual(MIN_FLOOD_DELTAS);
      expect(outcome.latencies.length).toBe(outcome.deltas);
      // Held back until the stalled subscriber resumed, the flood's deltas
      // would wait out the stall: at least 150 sleeps of 10 ms and 300 ms more.
      expect(percentile(outcome.latencies, 0.95)).toBeLessThan(
        LATENCY_BUDGET_MS * BUDGET_FACTOR,
      );
      expect(
        outcome.slowKinds.at(-1) === "resync" || outcome.code !== 1000,
      ).toBe(true);
      expect([4429, 1006]).toContain(outcome.code);
    },
    HANG_GUARD_MS,
  );
});
