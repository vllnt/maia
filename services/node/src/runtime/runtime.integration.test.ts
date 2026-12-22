import { createConnection } from "node:net";

import {
  type LocalNodeStatusResult,
  MAIA_PROTOCOL_VERSION,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { createNodeApiClient } from "@maiaos/sdk/node";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Metric,
  Queue,
  Ref,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";
import { createActor } from "xstate";

import {
  describeNodeLifecycle,
  nodeLifecycleMachine,
} from "../lifecycle/index.js";
import { quietObservationCommits } from "../testing/observation-commits.js";

import { NODE_API_MAX_CONNECTIONS, NodeApiServer } from "./node-api/index.js";
import {
  makeLocalNodeRequestExecutor,
  type NodeRequestExecutorInput,
} from "./node-api/request/index.js";
import { unavailableProcessResourceManagerHealth } from "./process/resource/index.js";

const token = Buffer.alloc(32, 19).toString("base64url");
const instanceId = "instance_http_lifecycle";
const ordinaryCapacity = 6;

// Effect owns cancellation at the public SDK's Promise boundary.
const call = <TValue>(run: (signal: AbortSignal) => Promise<TValue>) =>
  Effect.tryPromise({
    catch: (cause) =>
      cause instanceof Error
        ? cause
        : new Error("SDK lifecycle call failed.", { cause }),
    try: run,
  });

const acquireFixture = Effect.gen(function* () {
  const actor = yield* Effect.acquireRelease(
    Effect.sync(() => createActor(nodeLifecycleMachine).start()),
    (value) =>
      Effect.sync(() => {
        value.stop();
      }),
  );
  yield* Effect.sync(() => {
    actor.send({ type: "start" });
  });
  const stopped = yield* Deferred.make<true>();
  const release = yield* Deferred.make<true>();
  const started = yield* Effect.acquireRelease(
    Queue.make<string>({ capacity: ordinaryCapacity, strategy: "dropping" }),
    Queue.shutdown,
  );
  const batchCompleted = yield* Deferred.make<true>();
  const completed = yield* Ref.make<readonly string[]>([]);
  const interrupted = yield* Ref.make<readonly string[]>([]);
  const stopCalls = yield* Ref.make(0);
  const forceCalls = yield* Ref.make(0);
  const scope = yield* Effect.acquireRelease(Scope.make(), (value) =>
    Deferred.succeed(release, true).pipe(
      Effect.andThen(Scope.close(value, Exit.void)),
    ),
  );
  const requestStop = Ref.update(stopCalls, (count) => count + 1).pipe(
    Effect.andThen(Deferred.succeed(stopped, true)),
    Effect.flatMap((accepted) =>
      accepted
        ? Effect.sync(() => {
            actor.send({ type: "stop" });
          })
        : Effect.void,
    ),
  );
  const requestForce = Ref.update(forceCalls, (count) => count + 1).pipe(
    Effect.andThen(
      Effect.sync(() => {
        actor.send({ type: "force" });
        expect(actor.getSnapshot().matches({ draining: "forced" })).toBe(true);
      }),
    ),
  );
  const status = (): Effect.Effect<LocalNodeStatusResult> =>
    Effect.sync(() => ({
      instanceId,
      lifecycle: describeNodeLifecycle(actor.getSnapshot().value),
      method: "node.status",
      pid: 1,
      processResources: unavailableProcessResourceManagerHealth,
      profile: "default",
      startedAt: "2026-09-04T00:00:00.000Z",
      storage: {
        integrity: "ok",
        journalMode: "wal",
        schemaTag: "maia.node-storage/v5",
        schemaVersion: 5,
      },
    }));
  const input: NodeRequestExecutorInput = {
    executeControlRequest: (request, commandId) =>
      Effect.gen(function* () {
        expect(request.method).toBe("project.list");
        expect(yield* Queue.offer(started, commandId)).toBe(true);
        yield* Deferred.await(release).pipe(
          Effect.onInterrupt(() =>
            Ref.update(interrupted, (ids) => [...ids, commandId]),
          ),
        );
        const ids = yield* Ref.updateAndGet(completed, (ids) => [
          ...ids,
          commandId,
        ]);
        if (ids.length === ordinaryCapacity)
          yield* Deferred.succeed(batchCompleted, true);
        return { items: [], method: "project.list" as const };
      }),
    localCredential: token,
    status,
  };
  const server = yield* (yield* NodeApiServer)
    .acquire({
      cursorSigningKey: Buffer.alloc(32, 20),
      database: {
        listObservationRecords: () =>
          Effect.die(new Error("Unexpected journal read.")),
        observationCommits: quietObservationCommits,
        readEventJournalSnapshot: () =>
          Effect.die(new Error("Unexpected journal snapshot.")),
      },
      executeRequest: makeLocalNodeRequestExecutor(input),
      instanceId,
      localCredential: token,
      requestForce,
      requestStop,
    })
    .pipe(Effect.provideService(Scope.Scope, scope));
  yield* Effect.sync(() => {
    actor.send({ type: "ready" });
  });
  // Test-owned supervision composes the production executor, listener and machine.
  // It does not run the Desktop entrypoint or claim process-exit qualification.
  const owner = yield* Deferred.await(stopped).pipe(
    Effect.andThen(Scope.close(scope, Exit.void)),
    Effect.andThen(
      Effect.sync(() => {
        actor.send({ type: "stopped" });
      }),
    ),
    Effect.forkChild,
  );
  // Release gated work before waiting for child finalizers if an assertion fails.
  yield* Effect.addFinalizer(() => Deferred.succeed(release, true));
  const endpoint = {
    observationPath: NODE_API_OBSERVATION_PATH,
    operationPath: NODE_API_OPERATION_PATH,
    origin: server.origin,
    transport: "http-websocket",
  } as const;
  const client = createNodeApiClient({ credential: token, endpoint, fetch });
  return {
    actor,
    batchCompleted,
    client,
    completed,
    endpoint,
    forceCalls,
    interrupted,
    owner,
    release,
    started,
    stopCalls,
    stopped,
  };
});
type Fixture = Effect.Success<typeof acquireFixture>;

const expectRefused = (fixture: Fixture, messageId: string) =>
  Effect.gen(function* () {
    const failure = yield* call((signal) =>
      fixture.client.status({ messageId, signal }),
    ).pipe(Effect.flip);
    expect(failure).toMatchObject({ code: "outcome_unknown" });
  });

const withFixture = <TError>(
  use: (fixture: Fixture) => Effect.Effect<void, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    acquireFixture.pipe(
      Effect.flatMap(use),
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep("8 seconds")).pipe(
          Effect.andThen(
            Effect.fail(
              new Error("Real-executor lifecycle fixture timed out."),
            ),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const exchangeStatusHeaders = (
  fixture: Fixture,
  headers: readonly string[],
  withholdBody = false,
) =>
  Effect.gen(function* () {
    const ended = yield* Deferred.make<string, Error>();
    const body = JSON.stringify({
      kind: "request",
      messageId: "status_attachment_headers",
      payload: { method: "node.status", parameters: {} },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const origin = new URL(fixture.endpoint.origin);
        const peer = createConnection({
          allowHalfOpen: true,
          host: origin.hostname,
          port: Number(origin.port),
        });
        let wire = "";
        peer.once("connect", () => {
          peer.write(
            [
              `POST ${NODE_API_OPERATION_PATH} HTTP/1.1`,
              `Host: ${origin.host}`,
              `Authorization: Bearer ${token}`,
              "Content-Type: application/json",
              `Content-Length: ${String(Buffer.byteLength(body))}`,
              ...headers,
              "",
              withholdBody ? "" : body,
            ].join("\r\n"),
          );
        });
        peer.on("data", (data: Buffer) => {
          if (Buffer.byteLength(wire) + data.byteLength > 8192) {
            Deferred.doneUnsafe(
              ended,
              Effect.fail(new Error("Attachment response exceeded its cap.")),
            );
            peer.destroy();
            return;
          }
          wire += data.toString("utf8");
        });
        peer.once("error", (error) => {
          Deferred.doneUnsafe(ended, Effect.fail(error));
        });
        peer.once("end", () => {
          Deferred.doneUnsafe(ended, Effect.succeed(wire));
        });
        return peer;
      }),
      (peer) =>
        Effect.sync(() => {
          peer.destroy();
        }),
    );
    const wire = yield* Deferred.await(ended);
    expect(socket.writableEnded).toBe(false);
    return wire;
  });

const expectReady = (fixture: Fixture) =>
  Effect.gen(function* () {
    expect(
      yield* call((signal) =>
        fixture.client.status({ messageId: "status_before_shutdown", signal }),
      ),
    ).toMatchObject({ instanceId, lifecycle: "ready", method: "node.status" });
  });

const shutdown = (fixture: Fixture) =>
  Effect.gen(function* () {
    expect(
      yield* call((signal) =>
        fixture.client.shutdown({
          messageId: "shutdown_real_executor",
          signal,
        }),
      ),
    ).toEqual({ accepted: true, method: "node.shutdown" });
    yield* Deferred.await(fixture.stopped);
    expect(yield* Ref.get(fixture.stopCalls)).toBe(1);
  });

const holdOrdinaryRequests = (fixture: Fixture) =>
  Effect.forEach(
    Array.from(
      { length: ordinaryCapacity },
      (_, index) => `ordinary_${String(index)}`,
    ),
    (messageId) =>
      Effect.gen(function* () {
        const fiber = yield* call((signal) =>
          fixture.client.listProjects(
            { afterCursor: "0", limit: 1 },
            { messageId, signal },
          ),
        ).pipe(Effect.exit, Effect.forkChild);
        expect(yield* Queue.take(fixture.started)).toBe(messageId);
        return fiber;
      }),
  );

/**
 * The limit refuses a long poll at once. Every other operation past the limit
 * waits for its turn first (`request/answer-status/executor.test.ts` covers that).
 */
const expectRefusedAtOnce = (fixture: Fixture, messageId: string) =>
  Effect.gen(function* () {
    const saturated = yield* call((signal) =>
      fixture.client.waitSession(
        {
          sessionId: "session_over_limit",
          states: ["stopped"],
          waitMilliseconds: 0,
        },
        { messageId, signal },
      ),
    ).pipe(Effect.flip);
    expect(saturated).toMatchObject({ code: "saturated" });
  });

const expectDeniedShutdowns = (fixture: Fixture) =>
  Effect.gen(function* () {
    const clients = [
      createNodeApiClient({
        credential: Buffer.alloc(32, 21).toString("base64url"),
        endpoint: fixture.endpoint,
        fetch,
      }),
      createNodeApiClient({
        credential: token,
        endpoint: fixture.endpoint,
        fetch,
        invocationAuthentication: {
          credential: Buffer.alloc(32, 22).toString("base64url"),
          scheme: "maia.invocation-attachment/v1",
        },
      }),
    ];
    yield* Effect.forEach((client: (typeof clients)[number], index) =>
      Effect.gen(function* () {
        const failure = yield* call((signal) =>
          client.shutdown({
            messageId: `denied_shutdown_${String(index)}`,
            signal,
          }),
        ).pipe(Effect.flip);
        // Both pre-body HTTP rejection and correlated executor denial expose the error.
        expect(failure).toMatchObject({
          code: "remote_error",
          remoteError: { code: "authentication_failed" },
        });
        expect(yield* Ref.get(fixture.stopCalls)).toBe(0);
        expect(yield* Deferred.isDone(fixture.stopped)).toBe(false);
        expect(fixture.actor.getSnapshot().matches("ready")).toBe(true);
      }),
    )(clients);
  });

describe("Node API lifecycle with the production request executor", () => {
  it.each([
    "identical",
    "different",
    "mixedCase",
    "empty",
    "commaList",
    "padded",
  ] as const)("rejects %s Invocation headers before dispatch", (mode) =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const attachment = Buffer.alloc(32, 22).toString("base64url");
        const other = Buffer.alloc(32, 23).toString("base64url");
        const name = NODE_API_INVOCATION_CREDENTIAL_HEADER;
        const headers = {
          commaList: [`${name}: ${attachment}, ${other}`],
          different: [`${name}: ${attachment}`, `${name}: ${other}`],
          empty: [`${name}:`],
          identical: [`${name}: ${attachment}`, `${name}: ${attachment}`],
          mixedCase: [
            `${name}: ${attachment}`,
            `${name.toUpperCase()}: ${attachment}`,
          ],
          padded: [`${name}: ${attachment}=`],
        }[mode];
        // The executor rejects a singleton attachment on node.status.
        const single = yield* exchangeStatusHeaders(fixture, [
          `${NODE_API_INVOCATION_CREDENTIAL_HEADER}: ${attachment}`,
        ]);
        expect(single).toMatch(/^HTTP\/1\.1 401 /u);
        expect(
          JSON.parse(single.slice(single.indexOf("\r\n\r\n") + 4)) as unknown,
        ).toMatchObject({
          correlationId: "status_attachment_headers",
          payload: { error: { code: "authentication_failed" }, ok: false },
        });
        // Half-open peers outnumber the physical cap; odd attempts withhold the body.
        yield* Effect.forEach(
          Array.from({ length: NODE_API_MAX_CONNECTIONS * 2 }),
          (_, index) =>
            Effect.gen(function* () {
              const wire = yield* exchangeStatusHeaders(
                fixture,
                headers,
                index % 2 === 1,
              );
              expect(wire).toMatch(/^HTTP\/1\.1 401 /u);
              const denied: unknown = JSON.parse(
                wire.slice(wire.indexOf("\r\n\r\n") + 4),
              );
              expect(denied).toMatchObject({
                payload: {
                  error: { code: "authentication_failed" },
                  ok: false,
                },
              });
              expect(denied).not.toHaveProperty("correlationId");
              expect(wire).not.toContain(attachment);
              expect(wire).not.toContain(other);
              expect(wire).not.toContain(token);
            }),
        );
        expect(yield* Ref.get(fixture.stopCalls)).toBe(0);
        expect(yield* Ref.get(fixture.forceCalls)).toBe(0);
        expect(yield* Queue.size(fixture.started)).toBe(0);
        yield* expectReady(fixture);
      }),
    ),
  );

  it("delivers the SDK shutdown acknowledgement and completes idle listener cleanup", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        yield* expectReady(fixture);
        yield* shutdown(fixture);
        yield* Fiber.join(fixture.owner);
        expect(fixture.actor.getSnapshot().matches("stopped")).toBe(true);
        expect(yield* Ref.get(fixture.forceCalls)).toBe(0);
        expect(yield* Ref.get(fixture.completed)).toEqual([]);
        yield* expectRefused(fixture, "status_after_idle_shutdown");
      }),
    ));

  it("retains executor ownership after SDK callers cancel and reuses permits after completion", () =>
    withFixture((fixture) =>
      Effect.gen(function* () {
        const pending = yield* holdOrdinaryRequests(fixture);
        yield* Effect.forEach((fiber: (typeof pending)[number]) =>
          Fiber.interrupt(fiber),
        )(pending);
        expect(pending.every((fiber) => fiber.pollUnsafe() !== undefined)).toBe(
          true,
        );
        yield* TestClock.adjust("6 seconds");
        yield* expectReady(fixture);
        yield* expectRefusedAtOnce(fixture, "ordinary_after_local_cancel");
        expect(yield* Queue.size(fixture.started)).toBe(0);
        expect(yield* Ref.get(fixture.completed)).toEqual([]);
        expect(yield* Ref.get(fixture.interrupted)).toEqual([]);
        expect(yield* Ref.get(fixture.stopCalls)).toBe(0);
        yield* Deferred.succeed(fixture.release, true);
        yield* Deferred.await(fixture.batchCompleted);
        const ids = Array.from(
          { length: ordinaryCapacity },
          (_, index) => `ordinary_${String(index)}`,
        );
        expect([...(yield* Ref.get(fixture.completed))].sort()).toEqual(ids);
        expect(
          yield* call((signal) =>
            fixture.client.listProjects(
              { afterCursor: "0", limit: 1 },
              { messageId: "ordinary_after_remote_completion", signal },
            ),
          ),
        ).toEqual({ items: [], method: "project.list" });
        expect(yield* Queue.take(fixture.started)).toBe(
          "ordinary_after_remote_completion",
        );
        expect([...(yield* Ref.get(fixture.completed))].sort()).toEqual([
          ...ids,
          "ordinary_after_remote_completion",
        ]);
        expect(yield* Ref.get(fixture.interrupted)).toEqual([]);
        yield* shutdown(fixture);
        yield* Fiber.join(fixture.owner);
        expect(fixture.actor.getSnapshot().matches("stopped")).toBe(true);
        expect(yield* Ref.get(fixture.forceCalls)).toBe(0);
        yield* expectRefused(
          fixture,
          "status_after_cancelled_callers_shutdown",
        );
      }),
    ));

  it.each([
    { caller: "connected", mode: "complete" },
    { caller: "connected", mode: "force" },
    { caller: "cancelled", mode: "complete" },
    { caller: "cancelled", mode: "force" },
  ] as const)(
    "keeps lifecycle control at the ordinary limit with $caller callers and drains via $mode",
    ({ caller, mode }) =>
      withFixture((fixture) =>
        Effect.gen(function* () {
          const pending = yield* holdOrdinaryRequests(fixture);
          if (caller === "cancelled")
            yield* Effect.forEach((fiber: (typeof pending)[number]) =>
              Fiber.interrupt(fiber),
            )(pending);
          yield* expectRefusedAtOnce(fixture, "ordinary_over_limit");
          expect(yield* Queue.size(fixture.started)).toBe(0);
          yield* expectDeniedShutdowns(fixture);
          yield* expectReady(fixture);
          yield* shutdown(fixture);
          yield* expectRefused(fixture, "status_after_drain_started");
          expect(
            fixture.actor.getSnapshot().matches({ draining: "graceful" }),
          ).toBe(true);
          yield* TestClock.adjust("6999 millis");
          expect(
            fixture.actor.getSnapshot().matches({ draining: "graceful" }),
          ).toBe(true);
          expect(yield* Ref.get(fixture.forceCalls)).toBe(0);
          expect(yield* Ref.get(fixture.interrupted)).toEqual([]);
          expect(yield* Ref.get(fixture.completed)).toEqual([]);
          yield* mode === "complete"
            ? Deferred.succeed(fixture.release, true)
            : TestClock.adjust("1 millis");
          const results =
            caller === "connected"
              ? yield* Effect.forEach((fiber: (typeof pending)[number]) =>
                  Fiber.join(fiber),
                )(pending)
              : [];
          yield* Fiber.join(fixture.owner);
          const ids = Array.from(
            { length: ordinaryCapacity },
            (_, index) => `ordinary_${String(index)}`,
          );
          expect([...(yield* Ref.get(fixture.completed))].sort()).toEqual(
            mode === "complete" ? ids : [],
          );
          expect([...(yield* Ref.get(fixture.interrupted))].sort()).toEqual(
            mode === "force" ? ids : [],
          );
          results.forEach((result) => {
            if (mode === "complete") {
              expect(Exit.isSuccess(result)).toBe(true);
              if (Exit.isSuccess(result))
                expect(result.value).toEqual({
                  items: [],
                  method: "project.list",
                });
            } else expect(Exit.isFailure(result)).toBe(true);
          });
          expect(yield* Ref.get(fixture.forceCalls)).toBe(
            mode === "force" ? 1 : 0,
          );
          expect(yield* Ref.get(fixture.stopCalls)).toBe(1);
          expect(fixture.actor.getSnapshot().matches("stopped")).toBe(true);
          yield* expectRefused(fixture, "status_after_busy_shutdown");
        }),
      ),
    12_000,
  );
});
