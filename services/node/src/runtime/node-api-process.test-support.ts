import assert from "node:assert/strict";

import * as NodeRuntime from "@effect/platform-node-shared/NodeRuntime";
import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
} from "@maiaos/protocol";
import {
  createNodeApiClient,
  subscribeNodeApiObservations,
} from "@maiaos/sdk/node";
import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Ref,
  Scope,
  Stream,
} from "effect";

import { quietObservationCommits } from "../storage/observation-commits.test-support.js";

import { NodeApiServer } from "./node-api-server.js";
import {
  makeLocalNodeRequestExecutor,
  type NodeRequestExecutorInput,
} from "./node-request-executor.js";

// Standalone source-bundle fixture: no Desktop, profile, workers, or real journal.
const credential = Buffer.alloc(32, 39).toString("base64url");
const instanceId = "instance_process_fixture";
type Mode = "forced" | "idle";

const call = <TValue>(run: (signal: AbortSignal) => Promise<TValue>) =>
  Effect.tryPromise({
    catch: (cause) => new Error("Process fixture SDK call failed.", { cause }),
    try: run,
  });

const makeSignals = Effect.gen(function* () {
  return {
    closed: yield* Deferred.make<{
      readonly code: number;
      readonly reason: string;
    }>(),
    forces: yield* Ref.make(0),
    handlerEntered: yield* Deferred.make<true>(),
    handlerInterrupted: yield* Deferred.make<true>(),
    pageEntered: yield* Deferred.make<true>(),
    pageInterrupted: yield* Deferred.make<true>(),
    snapshot: yield* Deferred.make<true>(),
    stopped: yield* Deferred.make<true>(),
    stops: yield* Ref.make(0),
  };
});
type Signals = Effect.Success<typeof makeSignals>;

const executeControl =
  (
    signals: Signals,
    mode: Mode,
  ): NodeRequestExecutorInput["executeControlRequest"] =>
  (request) =>
    Effect.gen(function* () {
      assert.equal(request.method, "project.list");
      if (mode === "forced") {
        yield* Deferred.succeed(signals.handlerEntered, true);
        yield* Effect.never.pipe(
          Effect.onInterrupt(() =>
            Deferred.succeed(signals.handlerInterrupted, true),
          ),
        );
      }
      return { items: [], method: "project.list" as const };
    });

const makeExecutorInput = (
  signals: Signals,
  mode: Mode,
): NodeRequestExecutorInput => ({
  executeControlRequest: executeControl(signals, mode),
  localCredential: credential,
  status: () =>
    Effect.die(new Error("Process fixture must not fabricate Node health.")),
});

const makeJournal = (signals: Signals) => ({
  listObservationRecords: () =>
    Deferred.succeed(signals.pageEntered, true).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Deferred.succeed(signals.pageInterrupted, true)),
    ),
  observationCommits: quietObservationCommits,
  readEventJournalSnapshot: () =>
    Effect.succeed({
      aggregates: [],
      eventCursor: "0",
      oldestAvailableEventCursor: "0",
    }),
});

const endpointFor = (origin: string) =>
  ({
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin,
    transport: "http-websocket",
  }) as const;

const requestStop = (signals: Signals) =>
  Ref.update(signals.stops, (count) => count + 1).pipe(
    Effect.andThen(Deferred.succeed(signals.stopped, true)),
    Effect.asVoid,
  );

const acquireFixture = (mode: Mode, signals: Signals) =>
  Effect.gen(function* () {
    const scope = yield* Effect.acquireRelease(Scope.make(), (value) =>
      Scope.close(value, Exit.void),
    );
    const server = yield* (yield* NodeApiServer)
      .acquire({
        cursorSigningKey: Buffer.alloc(32, 40),
        database: makeJournal(signals),
        executeRequest: makeLocalNodeRequestExecutor(
          makeExecutorInput(signals, mode),
        ),
        instanceId,
        localCredential: credential,
        requestForce: Ref.update(signals.forces, (count) => count + 1),
        requestStop: requestStop(signals),
      })
      .pipe(Effect.provideService(Scope.Scope, scope));
    const owner = yield* Deferred.await(signals.stopped).pipe(
      Effect.andThen(Scope.close(scope, Exit.void)),
      Effect.forkChild,
    );
    const endpoint = endpointFor(server.origin);
    return {
      client: createNodeApiClient({ credential, endpoint, fetch }),
      endpoint,
      owner,
      signals,
    };
  });
type Fixture = Effect.Success<ReturnType<typeof acquireFixture>>;

const socketFactory =
  (signals: Signals) => (url: string, protocols: readonly string[]) => {
    const socket = new WebSocket(url, [...protocols]);
    socket.addEventListener(
      "close",
      (event) => {
        Deferred.doneUnsafe(
          signals.closed,
          Effect.succeed({ code: event.code, reason: event.reason }),
        );
      },
      { once: true },
    );
    return socket;
  };

const subscribe = {
  kind: "subscribe",
  messageId: "process_fixture_observe",
  operationId: "observe.events",
  parameters: {
    maxBatchRecords: 1,
    scopes: [{ instanceId, kind: "node" }],
  },
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
} as const;

const observe = (fixture: Fixture) =>
  Stream.fromAsyncIterable(
    subscribeNodeApiObservations({
      credential,
      endpoint: fixture.endpoint,
      subscribe,
      webSocketFactory: socketFactory(fixture.signals),
    }),
    (cause) => new Error("Process fixture observation failed.", { cause }),
  ).pipe(
    Stream.tap((frame) =>
      Effect.gen(function* () {
        assert.equal(frame.kind, "snapshot");
        assert.equal(frame.correlationId, "process_fixture_observe");
        assert.equal(frame.sequence, "0");
        yield* Deferred.succeed(fixture.signals.snapshot, true);
      }),
    ),
    Stream.runDrain,
    Effect.exit,
  );

const exerciseOrdinary = (fixture: Fixture, mode: Mode) =>
  Effect.gen(function* () {
    const request = call((signal) =>
      fixture.client.listProjects(
        { afterCursor: "0", limit: 1 },
        { messageId: "process_fixture_read", signal },
      ),
    );
    if (mode === "idle") {
      assert.deepEqual(yield* request, { items: [], method: "project.list" });
      return;
    }
    const caller = yield* request.pipe(Effect.forkChild);
    yield* Deferred.await(fixture.signals.handlerEntered);
    yield* Fiber.interrupt(caller);
    assert.equal(
      yield* Deferred.isDone(fixture.signals.handlerInterrupted),
      false,
    );
  });

const verifyClosed = (fixture: Fixture, mode: Mode) =>
  Effect.gen(function* () {
    yield* Fiber.join(fixture.owner);
    yield* Deferred.await(fixture.signals.pageInterrupted);
    assert.deepEqual(yield* Deferred.await(fixture.signals.closed), {
      code: NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
      reason: "server_shutdown",
    });
    assert.equal(yield* Ref.get(fixture.signals.stops), 1);
    assert.equal(
      yield* Ref.get(fixture.signals.forces),
      mode === "forced" ? 1 : 0,
    );
    assert.equal(
      yield* Deferred.isDone(fixture.signals.handlerInterrupted),
      mode === "forced",
    );
    const failed = yield* call((signal) =>
      fixture.client.shutdown({
        messageId: "process_fixture_closed_probe",
        signal,
      }),
    ).pipe(Effect.exit);
    assert.equal(Exit.isFailure(failed), true);
  });

const qualify = (mode: Mode) =>
  Effect.gen(function* () {
    const fixture = yield* acquireFixture(mode, yield* makeSignals);
    const observer = yield* observe(fixture).pipe(Effect.forkChild);
    yield* Deferred.await(fixture.signals.snapshot);
    yield* Deferred.await(fixture.signals.pageEntered);
    yield* exerciseOrdinary(fixture, mode);
    const start = yield* Clock.monotonicTimeNanos;
    assert.deepEqual(
      yield* call((signal) =>
        fixture.client.shutdown({
          messageId: "process_fixture_shutdown",
          signal,
        }),
      ),
      { accepted: true, method: "node.shutdown" },
    );
    yield* verifyClosed(fixture, mode);
    yield* Fiber.join(observer);
    return {
      elapsedMs: Number((yield* Clock.monotonicTimeNanos) - start) / 1_000_000,
      mode,
    };
  }).pipe(Effect.scoped, Effect.provide(NodeApiServer.layer));

const runSigterm = (signals: Signals) =>
  Effect.gen(function* () {
    const fixture = yield* acquireFixture("forced", signals);
    yield* observe(fixture).pipe(Effect.forkChild);
    yield* Deferred.await(signals.snapshot);
    yield* Deferred.await(signals.pageEntered);
    yield* exerciseOrdinary(fixture, "forced");
    yield* Effect.sync(() => {
      process.stdout.write(
        `${JSON.stringify({ kind: "node-api-signal-fixture-start", signal: "SIGTERM" })}\n`,
      );
      // Self-targeted fixture signal, not a product process-manager or PID fallback.
      process.kill(process.pid, "SIGTERM");
    });
    yield* Effect.never;
  });

const verifySigtermExit = (
  signals: Signals,
  exit: Exit.Exit<unknown, unknown>,
) =>
  Effect.gen(function* () {
    if (Exit.isSuccess(exit))
      throw new Error("SIGTERM did not interrupt the fixture main.");
    assert.equal(Cause.hasInterruptsOnly(exit.cause), true);
    assert.equal(yield* Ref.get(signals.stops), 0);
    assert.equal(yield* Ref.get(signals.forces), 1);
    assert.equal(yield* Deferred.isDone(signals.handlerInterrupted), true);
    assert.equal(yield* Deferred.isDone(signals.pageInterrupted), true);
    const close = yield* Deferred.await(signals.closed);
    yield* Effect.sync(() => {
      process.stdout.write(
        `${JSON.stringify({ close, kind: "node-api-signal-fixture-cleanup", signal: "SIGTERM" })}\n`,
      );
    });
  });

const qualifySigterm = Effect.gen(function* () {
  const signals = yield* makeSignals;
  yield* runSigterm(signals).pipe(
    Effect.scoped,
    Effect.provide(NodeApiServer.layer),
    Effect.onExit((exit) => verifySigtermExit(signals, exit)),
  );
});

const main = Effect.suspend(() => {
  const mode = process.argv[2];
  if (mode === "sigterm")
    return process.platform === "win32"
      ? Effect.die(new Error("The sigterm fixture requires POSIX signals."))
      : qualifySigterm.pipe(Effect.timeout("15 seconds"));
  if (mode !== "forced" && mode !== "idle")
    return Effect.die(
      new Error("Expected idle, forced, or sigterm fixture mode."),
    );
  return qualify(mode).pipe(
    Effect.timeout("15 seconds"),
    Effect.flatMap((result) =>
      Effect.sync(() => {
        process.stdout.write(
          `${JSON.stringify({ ...result, kind: "node-api-process-fixture-complete" })}\n`,
        );
      }),
    ),
  );
});

// Normal success exits naturally; after SIGTERM the official runner exits with interrupt code 130.
NodeRuntime.runMain(main);
