import { createConnection, createServer, type Socket } from "node:net";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  COMMAND_RECEIPT_SCHEMA_VERSION,
  localNodeResponseEnvelopeSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_NODE_API_BODY_BYTES,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_SCHEMA_VERSION,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  type NodeApiObservationFrame,
  nodeApiObservationFrameSchema,
  type NodeApiObservationRecord,
  nodeApiObservationRecordSchema,
  nodeApiObservationSubscribeSchema,
} from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Metric,
  Option,
  Queue,
  Ref,
  Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { quietObservationCommits } from "../../testing/observation-commits.js";

import type { NodeApiServerInput } from "./http-routes/index.js";
import { NodeApiServer } from "./server.js";

const token = Buffer.alloc(32, 9).toString("base64url");
const instanceId = "instance_write_pressure";
const BATCH_SIZE = 64;
const MAX_PAGES = 1024;
const MAX_CUMULATIVE_BYTES = 32 * 1024 * 1024;
/** Longer than the 200 ms wait after which a pending write may mean a stall. */
const LATE_READ_DELAY = "450 millis";
type Page = {
  readonly afterCursor: string;
  readonly release: Deferred.Deferred<true>;
  readonly rows: readonly NodeApiObservationRecord[];
};

// `lateRead` numbers one read-ahead to hold back, as a loaded runner would.
const makeJournal = (lateRead?: number) =>
  Effect.gen(function* () {
    const pages = yield* Effect.acquireRelease(
      Queue.make<Page>({ capacity: 1, strategy: "dropping" }),
      Queue.shutdown,
    );
    const head = yield* Ref.make(0n);
    const reads = yield* Ref.make(0);
    const snapshots = yield* Ref.make(0);
    const database: NodeApiServerInput["database"] = {
      listObservationRecords: ({ afterCursor, limit }) =>
        limit === BATCH_SIZE
          ? Effect.gen(function* () {
              const read = yield* Ref.updateAndGet(reads, (count) => count + 1);
              if (read === lateRead)
                yield* TestClock.withLive(Effect.sleep(LATE_READ_DELAY));
              const rows = Array.from({ length: BATCH_SIZE }, (_, index) =>
                nodeApiObservationRecordSchema.parse({
                  aggregateId: "a".repeat(128),
                  aggregateRevision: "1",
                  aggregateType: "session",
                  eventCursor: String(BigInt(afterCursor) + BigInt(index + 1)),
                  eventType: "e".repeat(128),
                  recordedAt: "2026-09-04T00:00:00.000Z",
                  schemaVersion: "maia.node-observation/v1",
                }),
              );
              yield* Ref.set(head, BigInt(afterCursor) + BigInt(BATCH_SIZE));
              const release = yield* Deferred.make<true>();
              const accepted = yield* Queue.offer(pages, {
                afterCursor,
                release,
                rows,
              });
              if (!accepted)
                return yield* Effect.die(
                  new Error("Unexpected read-ahead in pressure fixture."),
                );
              yield* Deferred.await(release);
              return rows;
            })
          : Effect.succeed([]),
      observationCommits: quietObservationCommits,
      readEventJournalSnapshot: () =>
        Ref.update(snapshots, (count) => count + 1).pipe(
          Effect.andThen(Ref.get(head)),
          Effect.map((cursor) => ({
            aggregates: [],
            eventCursor: String(cursor),
            oldestAvailableEventCursor: "1",
          })),
        ),
    };
    return { database, head, pages, reads, snapshots };
  });
type Journal = Effect.Success<ReturnType<typeof makeJournal>>;

const dropRelayBytes = (): void => {
  /* The peer stays paused, so it never reads the dropped bytes. */
};

/**
 * A loopback relay in front of one peer. `drainUntil` reads and drops the
 * server's bytes until a condition holds, then stops reading again: a late
 * TCP window update that completes a write the test already saw as stalled.
 */
const acquireRelay = (origin: string) =>
  Effect.gen(function* () {
    const target = new URL(origin);
    const upstreams: Socket[] = [];
    const relay = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>((resume) => {
        const server = createServer((client) => {
          const upstream = createConnection({
            host: target.hostname,
            port: Number(target.port),
          });
          upstreams.push(upstream);
          client.pipe(upstream);
          upstream.pipe(client);
          (
            [
              [client, upstream],
              [upstream, client],
            ] as const
          ).forEach(([from, to]) => {
            from.on("error", () => to.destroy());
            from.on("close", () => to.destroy());
          });
        });
        server.once("error", (error) => {
          resume(Effect.die(error));
        });
        server.listen(0, "127.0.0.1", () => {
          resume(Effect.succeed(server));
        });
      }),
      (server) =>
        Effect.callback<true>((resume) => {
          upstreams.forEach((upstream) => upstream.destroy());
          server.close(() => {
            resume(Effect.succeed(true));
          });
        }),
    );
    const address = relay.address();
    if (address === null || typeof address === "string")
      throw new Error("Missing relay address.");
    const drains = yield* Ref.make(0);
    const drainUntil = (done: Effect.Effect<boolean>) =>
      Effect.gen(function* () {
        const [upstream] = upstreams;
        if (upstream === undefined) throw new Error("Missing relay upstream.");
        yield* Ref.update(drains, (count) => count + 1);
        yield* Effect.sync(() => {
          upstream.unpipe();
          upstream.on("data", dropRelayBytes);
          upstream.resume();
        });
        yield* done.pipe(
          Effect.delay("1 millis"),
          TestClock.withLive,
          Effect.repeat({ until: (value) => value }),
        );
        yield* Effect.sync(() => {
          upstream.pause();
          upstream.off("data", dropRelayBytes);
        });
      });
    return {
      connect: () =>
        createConnection({ host: "127.0.0.1", port: address.port }),
      drains,
      drainUntil,
    };
  });

const acquirePeer = (
  origin: string,
  name: string,
  {
    connect,
    pause = false,
  }: {
    readonly connect?: (() => Socket) | undefined;
    readonly pause?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const first = yield* Deferred.make<NodeApiObservationFrame, Error>();
    const closed = yield* Deferred.make<{
      readonly code: number;
      readonly reason: string;
    }>();
    const failed = yield* Deferred.make<never, Error>();
    const received = {
      events: 0,
      lastCursor: "0",
      lastSequence: 0n,
      streamId: "",
    };
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const peer = new NodeWS.WebSocket(
          `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
          NODE_API_WEBSOCKET_PROTOCOL,
          connect === undefined ? {} : { createConnection: connect },
        );
        peer.on("error", (error) => {
          Deferred.doneUnsafe(first, Effect.fail(error));
          Deferred.doneUnsafe(failed, Effect.fail(error));
        });
        peer.once("close", (code, reason) => {
          Deferred.doneUnsafe(
            first,
            Effect.fail(new Error("Peer closed before its snapshot.")),
          );
          Deferred.doneUnsafe(
            closed,
            Effect.succeed({ code, reason: reason.toString() }),
          );
        });
        peer.once("open", () => {
          peer.send(
            JSON.stringify(
              nodeApiObservationSubscribeSchema.parse({
                authentication: { scheme: "maia.node.bearer/v1", token },
                kind: "subscribe",
                messageId: name,
                operationId: "observe.events",
                parameters: {
                  maxBatchRecords: pause ? BATCH_SIZE : 1,
                  scopes: [{ instanceId, kind: "node" }],
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
                schemaVersion: NODE_API_SCHEMA_VERSION,
              }),
            ),
          );
        });
        peer.on("message", (data) => {
          try {
            const frame = nodeApiObservationFrameSchema.parse(
              JSON.parse(data.toString()),
            );
            expect(frame.correlationId).toBe(name);
            if (frame.kind === "snapshot") {
              if (pause) peer.pause();
              received.streamId = frame.streamId;
              received.lastCursor = frame.checkpoint.eventCursor;
              Deferred.doneUnsafe(first, Effect.succeed(frame));
            } else {
              expect(frame.streamId).toBe(received.streamId);
              expect(BigInt(frame.sequence)).toBe(received.lastSequence + 1n);
              received.lastSequence = BigInt(frame.sequence);
              if (frame.kind === "event") {
                frame.data.records.forEach((row) => {
                  expect(BigInt(row.eventCursor)).toBe(
                    BigInt(received.lastCursor) + 1n,
                  );
                  received.lastCursor = row.eventCursor;
                });
                received.events += 1;
              }
            }
          } catch (error) {
            const failure = Effect.fail(
              error instanceof Error
                ? error
                : new Error("Invalid observation frame."),
            );
            Deferred.doneUnsafe(first, failure);
            Deferred.doneUnsafe(failed, failure);
            peer.terminate();
          }
        });
        return peer;
      }),
      (peer) =>
        Effect.sync(() => {
          peer.terminate();
        }),
    );
    const snapshot = yield* Deferred.await(first);
    expect(snapshot.kind).toBe("snapshot");
    return { closed, failed, received, snapshot, socket };
  });

const expectRejectedUpgrade = (origin: string) =>
  Effect.callback<true, Error>((resume) => {
    const peer = new NodeWS.WebSocket(
      `${origin.replace(/^http:/u, "ws:")}/api/v1/observations`,
      NODE_API_WEBSOCKET_PROTOCOL,
    );
    peer.once("open", () => {
      resume(Effect.fail(new Error("Exceeded observation admission.")));
    });
    peer.on("error", () => {
      /* A rejected upgrade also ends the native client. */
    });
    peer.once("unexpected-response", (_request, response) => {
      response.resume();
      if (response.statusCode === 400) resume(Effect.succeed(true));
      else
        resume(Effect.fail(new Error("Unexpected upgrade rejection status.")));
    });
    return Effect.sync(() => {
      peer.terminate();
    });
  });

const expectLifecycle = (origin: string, messageId: string) =>
  Effect.gen(function* () {
    const result = yield* Effect.tryPromise({
      catch: (cause) => new Error("Lifecycle request failed.", { cause }),
      try: (signal) =>
        fetch(`${origin}/api/v1/operations`, {
          body: JSON.stringify({
            kind: "request",
            messageId,
            payload: { method: "node.shutdown", parameters: {} },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          headers: [
            ["authorization", `Bearer ${token}`],
            ["content-type", "application/json"],
          ],
          method: "POST",
          signal,
        }),
    });
    expect(result.status).toBe(200);
    const body = yield* Effect.tryPromise({
      catch: (cause) => new Error("Invalid lifecycle response.", { cause }),
      try: () => result.json(),
    });
    expect(localNodeResponseEnvelopeSchema.parse(body)).toMatchObject({
      correlationId: messageId,
      payload: { ok: true, result: { method: "node.shutdown" } },
    });
  });

const completedWrites = (): Effect.Effect<number> =>
  writeOutcomes.pipe(Effect.map((outcomes) => outcomes.get("completed") ?? 0));

/** Silence after a release that may mean a stalled peer. */
const STALL_WAIT = "200 millis";
/**
 * A further wait that confirms a stall before the test asserts on it. A
 * zero-window probe can complete a pending write well after the first wait
 * on a loaded runner, so the settle lasts twice that wait.
 */
const STALL_SETTLE = "400 millis";

/**
 * The next page, or none once the stream has stalled. The server records a
 * completed write before it reads ahead, so a finished write with no page yet
 * is a late read. A pending write is a stall once no write completes and no
 * page arrives during the settle: a loaded host can complete a boundary
 * write after the wait, and the server then reads ahead once.
 */
const nextPageOrStall = (
  journal: Journal,
  releasedWrites: number,
  onStall: Effect.Effect<void>,
): Effect.Effect<Option.Option<Page>> =>
  Queue.take(journal.pages).pipe(
    Effect.timeoutOption(STALL_WAIT),
    TestClock.withLive,
    Effect.flatMap((next) =>
      Option.isSome(next)
        ? Effect.succeed(next)
        : Effect.gen(function* () {
            const completed = yield* completedWrites();
            if (completed < releasedWrites) {
              yield* onStall;
              yield* TestClock.withLive(Effect.sleep(STALL_SETTLE));
              if (
                (yield* completedWrites()) === completed &&
                (yield* Queue.size(journal.pages)) === 0
              )
                return next;
            }
            return yield* nextPageOrStall(journal, releasedWrites, onStall);
          }),
    ),
  );

const fillUntilBlocked = (
  journal: Journal,
  // Runs at most once, after the first stall decision.
  afterStall: Effect.Effect<void> = Effect.void,
) =>
  Effect.gen(function* () {
    const onStall = yield* Effect.cached(afterStall);
    let page = yield* Queue.take(journal.pages);
    // Every snapshot write finished before the first read, so later writes count from here.
    const completedBefore = yield* completedWrites();
    let released = 0;
    let cumulativeBytes = 0;
    return yield* Effect.gen(function* () {
      const current = page;
      // Reserve more than the bounded checkpoint/envelope overhead for every page.
      const bytes = Buffer.byteLength(JSON.stringify(current.rows)) + 4096;
      expect(bytes).toBeLessThan(MAX_NODE_API_OBSERVATION_FRAME_BYTES);
      cumulativeBytes += bytes;
      if (++released > MAX_PAGES || cumulativeBytes > MAX_CUMULATIVE_BYTES)
        return yield* Effect.fail(
          new Error(
            "Production stream did not stall within the bounded fixture budget.",
          ),
        );
      yield* Deferred.succeed(current.release, true);
      const next = yield* nextPageOrStall(
        journal,
        completedBefore + released,
        onStall,
      );
      if (Option.isSome(next)) {
        expect(next.value.afterCursor).toBe(current.rows.at(-1)?.eventCursor);
        page = next.value;
      }
      return { current, pending: Option.isNone(next), released };
    }).pipe(Effect.repeat({ until: ({ pending }) => pending }));
  });

const writeOutcomes = Metric.snapshot.pipe(
  Effect.map((samples) => {
    const sample = samples.find(
      ({ id }) => id === "maia_node_observation_write_outcomes_total",
    );
    if (sample?.type !== "Frequency")
      throw new Error("Missing native write outcomes.");
    return sample.state.occurrences;
  }),
);

const shutdownResponse = (correlationId: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId,
    kind: "response",
    messageId: `response_${correlationId}`,
    payload: { ok: true, result: { accepted: true, method: "node.shutdown" } },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

const runPressureTest = (mode: "deadline" | "resume") =>
  Effect.gen(function* () {
    const journal = yield* makeJournal();
    const controls = yield* Ref.make<readonly string[]>([]);
    const server = yield* (yield* NodeApiServer).acquire({
      cursorSigningKey: Buffer.alloc(32, 4),
      database: journal.database,
      executeRequest: (request, credential) =>
        Effect.gen(function* () {
          expect(credential).toBe(token);
          expect(request.payload.method).toBe("node.shutdown");
          yield* Ref.update(controls, (ids) => [...ids, request.messageId]);
          return {
            response: shutdownResponse(request.messageId),
            stop: false,
          };
        }),
      instanceId,
      localCredential: token,
      requestForce: Effect.die(
        new Error("Unexpected force shutdown in write recovery test."),
      ),
      requestStop: Effect.die(
        new Error("Fixture lifecycle handler must not stop the server."),
      ),
    });
    const healthy = yield* Effect.forEach(
      Array.from({ length: 7 }, (_, index) => index),
      (index) =>
        acquirePeer(server.origin, `observation_healthy_${String(index)}`),
    );
    const peer = yield* acquirePeer(server.origin, "observation_pressure", {
      pause: true,
    });
    const { current, released } = yield* fillUntilBlocked(journal);
    expect(yield* Ref.get(journal.reads)).toBe(released);
    expect(yield* Queue.size(journal.pages)).toBe(0);
    expect(peer.received.events).toBe(0);
    expect(peer.socket.readyState).toBe(NodeWS.WebSocket.OPEN);
    expect((yield* writeOutcomes).get("completed")).toBe(8 + released - 1);
    expect((yield* writeOutcomes).get("saturated")).toBe(0);
    yield* expectRejectedUpgrade(server.origin);
    yield* expectLifecycle(server.origin, "request_while_stalled");
    if (mode === "resume") {
      yield* Effect.sync(() => {
        peer.socket.resume();
      });
      const next = yield* Queue.take(journal.pages);
      expect(next.afterCursor).toBe(current.rows.at(-1)?.eventCursor);
      expect((yield* writeOutcomes).get("completed")).toBe(8 + released);
      // Wait for the peer's actual event delivery independently of server completion.
      yield* Effect.callback<true>((resume) => {
        const check = (): void => {
          if (peer.received.events === released) resume(Effect.succeed(true));
        };
        peer.socket.on("message", check);
        check();
        return Effect.sync(() => {
          peer.socket.off("message", check);
        });
      }).pipe(Effect.raceFirst(Deferred.await(peer.failed)));
      expect(peer.received.lastCursor).toBe(next.afterCursor);
      yield* Effect.sync(() => {
        peer.socket.terminate();
      });
      yield* Deferred.await(peer.closed);
    } else {
      yield* TestClock.adjust("4999 millis");
      expect(yield* Ref.get(journal.reads)).toBe(released);
      expect((yield* writeOutcomes).get("saturated")).toBe(0);
      yield* expectRejectedUpgrade(server.origin);
      yield* TestClock.adjust("1 millis");
      expect((yield* writeOutcomes).get("saturated")).toBe(1);
      expect(yield* Ref.get(journal.reads)).toBe(released);
    }
    yield* expectLifecycle(server.origin, "request_after_recovery");
    const replacement = yield* acquirePeer(
      server.origin,
      "observation_replacement",
    );
    expect(replacement.snapshot).toMatchObject({
      checkpoint: { eventCursor: String(yield* Ref.get(journal.head)) },
    });
    expect(yield* Ref.get(journal.snapshots)).toBe(9);
    yield* expectRejectedUpgrade(server.origin);
    expect(yield* Ref.get(controls)).toEqual([
      "request_while_stalled",
      "request_after_recovery",
    ]);
    expect(
      healthy.every(
        (value) => value.socket.readyState === NodeWS.WebSocket.OPEN,
      ),
    ).toBe(true);
    yield* Effect.forEach([...healthy, peer, replacement], (value) =>
      Effect.gen(function* () {
        if (yield* Deferred.isDone(value.failed))
          yield* Deferred.await(value.failed);
      }),
    );
  });

const runShutdownTest = (
  mode: "deadline" | "held_request" | "resume",
  late: { readonly completion?: true; readonly read?: number } = {},
) =>
  Effect.gen(function* () {
    const journal = yield* makeJournal(late.read);
    const forced = yield* Ref.make(0);
    const interrupted = yield* Ref.make(0);
    const started = yield* Deferred.make<true>();
    const release = yield* Deferred.make<true>();
    const closing = yield* Deferred.make<true>();
    const closed = yield* Deferred.make<true>();
    const scope = yield* Effect.acquireRelease(Scope.make(), (value) =>
      Scope.close(value, Exit.void),
    );
    const server = yield* (yield* NodeApiServer)
      .acquire({
        cursorSigningKey: Buffer.alloc(32, 4),
        database: journal.database,
        executeRequest: (request, credential) =>
          Effect.gen(function* () {
            expect(credential).toBe(token);
            expect(request.payload.method).toBe("node.shutdown");
            yield* Deferred.succeed(started, true);
            yield* Deferred.await(release).pipe(
              Effect.onInterrupt(() =>
                Ref.update(interrupted, (count) => count + 1),
              ),
            );
            return {
              response: shutdownResponse(request.messageId),
              stop: false,
            };
          }),
        instanceId,
        localCredential: token,
        requestForce: Ref.update(forced, (count) => count + 1),
        requestStop: Effect.die(
          new Error("Fixture request must not initiate a second shutdown."),
        ),
      })
      .pipe(Effect.provideService(Scope.Scope, scope));
    yield* Scope.addFinalizer(scope, Deferred.succeed(closing, true));
    const relay =
      late.completion === true ? yield* acquireRelay(server.origin) : undefined;
    const peer = yield* acquirePeer(
      server.origin,
      "observation_shutdown_pressure",
      { connect: relay?.connect, pause: true },
    );
    yield* Effect.gen(function* () {
      const { current, released } = yield* fillUntilBlocked(
        journal,
        relay?.drainUntil(
          Queue.size(journal.pages).pipe(Effect.map((size) => size > 0)),
        ),
      );
      // One drain means the relay case took the late-completion path.
      if (relay !== undefined) expect(yield* Ref.get(relay.drains)).toBe(1);
      expect(yield* Ref.get(journal.reads)).toBe(released);
      expect((yield* writeOutcomes).get("completed")).toBe(released);
      expect((yield* writeOutcomes).get("saturated")).toBe(0);
      // Age the pending write before drain so resetting its deadline would fail.
      yield* TestClock.adjust("2 seconds");
      const request =
        mode === "held_request"
          ? yield* expectLifecycle(
              server.origin,
              "request_held_during_drain",
            ).pipe(Effect.exit, Effect.forkChild)
          : undefined;
      if (request !== undefined) yield* Deferred.await(started);
      const closingFiber = yield* Scope.close(scope, Exit.void).pipe(
        Effect.andThen(Deferred.succeed(closed, true)),
        Effect.forkChild,
      );
      yield* Deferred.await(closing);
      // A real failed connection establishes that listener shutdown has begun.
      expect(
        Exit.isFailure(
          yield* expectLifecycle(server.origin, "request_after_drain").pipe(
            Effect.exit,
          ),
        ),
      ).toBe(true);
      const admission = (yield* Metric.snapshot).find(
        ({ id }) => id === "maia_node_observation_close_admission_total",
      );
      if (admission?.type !== "Frequency")
        throw new Error("Missing shutdown close admission.");
      expect(admission.state.occurrences.get("admitted")).toBe(1);
      expect(yield* Ref.get(forced)).toBe(0);
      expect(yield* Deferred.isDone(closed)).toBe(false);
      expect(yield* Deferred.isDone(peer.closed)).toBe(false);
      if (mode === "resume") {
        yield* TestClock.adjust("2999 millis");
        expect(yield* Deferred.isDone(closed)).toBe(false);
        expect((yield* writeOutcomes).get("saturated")).toBe(0);
        yield* Effect.sync(() => {
          peer.socket.resume();
        });
        expect(yield* Deferred.await(peer.closed)).toEqual({
          code: NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
          reason: "server_shutdown",
        });
        yield* Fiber.join(closingFiber);
        expect(peer.received.events).toBe(released);
        expect(peer.received.lastCursor).toBe(current.rows.at(-1)?.eventCursor);
        expect((yield* writeOutcomes).get("completed")).toBe(released + 1);
        expect((yield* writeOutcomes).get("saturated")).toBe(0);
      } else {
        yield* TestClock.adjust("2999 millis");
        expect(yield* Deferred.isDone(closed)).toBe(false);
        expect(yield* Ref.get(journal.reads)).toBe(released);
        expect((yield* writeOutcomes).get("saturated")).toBe(0);
        yield* TestClock.adjust("1 millis");
        expect((yield* writeOutcomes).get("saturated")).toBe(1);
        expect(yield* Ref.get(journal.reads)).toBe(released);
        expect(yield* Ref.get(forced)).toBe(0);
        expect(yield* Ref.get(interrupted)).toBe(0);
        if (request === undefined) yield* Fiber.join(closingFiber);
        else {
          yield* TestClock.adjust("3999 millis");
          expect(yield* Deferred.isDone(closed)).toBe(false);
          expect(yield* Ref.get(interrupted)).toBe(0);
          expect(yield* Ref.get(forced)).toBe(0);
          yield* TestClock.adjust("1 millis");
          yield* Fiber.join(closingFiber);
          expect(yield* Ref.get(interrupted)).toBe(1);
          expect(Exit.isFailure(yield* Fiber.join(request))).toBe(true);
        }
        expect(peer.received.events).toBe(0);
      }
      expect(yield* Deferred.isDone(closed)).toBe(true);
      expect(yield* Ref.get(forced)).toBe(mode === "held_request" ? 1 : 0);
      expect(yield* Ref.get(journal.snapshots)).toBe(1);
      if (yield* Deferred.isDone(peer.failed))
        yield* Deferred.await(peer.failed);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          peer.socket.terminate();
        }).pipe(Effect.andThen(Deferred.succeed(release, true))),
      ),
    );
  });

const runTest = <TError>(
  effect: Effect.Effect<void, TError, NodeApiServer | Scope.Scope>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep("8 seconds")).pipe(
          Effect.andThen(
            Effect.fail(new Error("Full-listener pressure fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

describe("full Node API listener write pressure", () => {
  it.each(["resume", "deadline"] as const)(
    "recovers observation admission after %s without blocking lifecycle requests",
    (mode) => runTest(runPressureTest(mode)),
    12_000,
  );
  it.each(["resume", "deadline", "held_request"] as const)(
    "preserves write and shutdown ownership during %s",
    (mode) => runTest(runShutdownTest(mode)),
    12_000,
  );
  it(
    "keeps filling when a read-ahead arrives after the stall wait",
    () => runTest(runShutdownTest("deadline", { read: 3 })),
    12_000,
  );
  it(
    "keeps filling when a stalled write completes after the stall wait",
    () => runTest(runShutdownTest("held_request", { completion: true })),
    12_000,
  );
});

const slowReaderToken = Buffer.alloc(32, 23).toString("base64url");
/**
 * Hang guards: the resume case waits about 5 s of live time (4.9–5.4 s idle,
 * against 0.24 s for a disconnect), so a fixture guard of 8 s fired at load.
 */
const SLOW_READER_HANG_GUARD = "50 seconds";
const SLOW_READER_TEST_TIMEOUT_MS = 60_000;
const messageId = "request_slow_http";
const recordedAt = "2026-09-04T00:00:00.000Z";
// A schema-valid fixture, not a persisted receipt or execution qualification.
// receipt.get permits an opaque result; its transport envelope still has a byte cap.
const makeResponse = (text: string) =>
  localNodeResponseEnvelopeSchema.parse({
    correlationId: messageId,
    kind: "response",
    messageId: "response_slow_http",
    payload: {
      ok: true,
      result: {
        method: "receipt.get",
        receipt: {
          actorId: "actor_fixture",
          aggregateRevision: "1",
          commandId: "command_fixture",
          createdAt: recordedAt,
          eventCursor: "1",
          method: "fixture.read",
          receiptId: "receipt_fixture",
          schemaVersion: COMMAND_RECEIPT_SCHEMA_VERSION,
          state: "succeeded",
          target: { id: "fixture_one", type: "fixture" },
          updatedAt: recordedAt,
        },
        result: { fixtureText: text },
      },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });

const acquireFixture = Effect.gen(function* () {
  const base = makeResponse("");
  const response = makeResponse(
    "x".repeat(
      MAX_NODE_API_BODY_BYTES - Buffer.byteLength(JSON.stringify(base)),
    ),
  );
  const expected = Buffer.from(JSON.stringify(response));
  expect(expected.byteLength).toBe(MAX_NODE_API_BODY_BYTES);
  const dispatched = yield* Deferred.make<true>();
  const calls = yield* Ref.make(0);
  const controls = yield* Ref.make(0);
  const server = yield* (yield* NodeApiServer).acquire({
    cursorSigningKey: Buffer.alloc(32, 24),
    database: {
      listObservationRecords: () =>
        Effect.die(new Error("Unexpected observation read.")),
      observationCommits: quietObservationCommits,
      readEventJournalSnapshot: () =>
        Effect.die(new Error("Unexpected snapshot read.")),
    },
    executeRequest: (request) =>
      request.payload.method === "node.shutdown"
        ? Ref.update(controls, (count) => count + 1).pipe(
            Effect.as({
              response: localNodeResponseEnvelopeSchema.parse({
                correlationId: request.messageId,
                kind: "response",
                messageId: `response_${request.messageId}`,
                payload: {
                  ok: true,
                  result: { accepted: true, method: "node.shutdown" },
                },
                protocolVersion: MAIA_PROTOCOL_VERSION,
              }),
              stop: false,
            }),
          )
        : Effect.gen(function* () {
            expect(request.payload.method).toBe("receipt.get");
            expect(request.messageId).toBe(messageId);
            yield* Ref.update(calls, (count) => count + 1);
            yield* Deferred.succeed(dispatched, true);
            return { response, stop: false };
          }),
    instanceId: "instance_http_pressure",
    localCredential: slowReaderToken,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  const connected = yield* Deferred.make<true, Error>();
  const ended = yield* Deferred.make<true, Error>();
  const closed = yield* Deferred.make<true>();
  const chunks: Buffer[] = [];
  const received = { bytes: 0 };
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const url = new URL(server.origin);
      const peer = createConnection({
        host: url.hostname,
        port: Number(url.port),
      });
      peer.on("error", (error) => {
        Deferred.doneUnsafe(connected, Effect.fail(error));
        Deferred.doneUnsafe(ended, Effect.fail(error));
      });
      peer.once("connect", () => {
        Deferred.doneUnsafe(connected, Effect.succeed(true));
      });
      peer.once("end", () => {
        Deferred.doneUnsafe(ended, Effect.succeed(true));
      });
      peer.once("close", () => {
        Deferred.doneUnsafe(closed, Effect.succeed(true));
      });
      peer.on("data", (data: Buffer) => {
        received.bytes += data.byteLength;
        if (received.bytes > MAX_NODE_API_BODY_BYTES + 8192) {
          Deferred.doneUnsafe(
            ended,
            Effect.fail(new Error("HTTP fixture response exceeded its cap.")),
          );
          peer.destroy();
        } else chunks.push(data);
      });
      peer.pause();
      return peer;
    }),
    (peer) =>
      Effect.sync(() => {
        peer.destroy();
      }),
  );
  yield* Deferred.await(connected);
  const request = JSON.stringify({
    kind: "request",
    messageId,
    payload: {
      method: "receipt.get",
      parameters: { commandId: "command_fixture" },
    },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  });
  yield* Effect.sync(() => {
    socket.write(
      `POST /api/v1/operations HTTP/1.1\r\nHost: ${new URL(server.origin).host}\r\nAuthorization: Bearer ${slowReaderToken}\r\nContent-Type: application/json\r\nContent-Length: ${String(Buffer.byteLength(request))}\r\n\r\n${request}`,
    );
  });
  yield* Deferred.await(dispatched);
  return {
    calls,
    chunks,
    closed,
    controls,
    ended,
    expected,
    received,
    server,
    socket,
  };
});

const slowReaderWriteOutcomes = Metric.snapshot.pipe(
  Effect.map((samples) => {
    const sample = samples.find(
      ({ id }) => id === "maia_node_http_write_outcomes_total",
    );
    if (sample?.type !== "Frequency")
      throw new Error("Missing HTTP write outcomes.");
    return [...sample.state.occurrences].filter(([, count]) => count > 0);
  }),
);

const runSlowReaderTest = <TError>(
  program: Effect.Effect<void, TError, NodeApiServer | Scope.Scope>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep(SLOW_READER_HANG_GUARD)).pipe(
          Effect.andThen(
            Effect.fail(new Error("HTTP slow-reader fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(NodeApiServer.layer),
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const expectControl = (origin: string, id: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      catch: (cause) => new Error("Control fixture request failed.", { cause }),
      try: (signal) =>
        fetch(`${origin}/api/v1/operations`, {
          body: JSON.stringify({
            kind: "request",
            messageId: id,
            payload: { method: "node.shutdown", parameters: {} },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          }),
          headers: [
            ["authorization", `Bearer ${slowReaderToken}`],
            ["content-type", "application/json"],
          ],
          method: "POST",
          signal,
        }),
    });
    expect(response.status).toBe(200);
    const value = yield* Effect.tryPromise({
      catch: (cause) =>
        new Error("Control fixture response failed.", { cause }),
      try: () => response.json(),
    });
    expect(localNodeResponseEnvelopeSchema.parse(value)).toMatchObject({
      correlationId: id,
      payload: { ok: true, result: { method: "node.shutdown" } },
    });
  });

const expectDelivered = (fixture: Effect.Success<typeof acquireFixture>) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      fixture.socket.resume();
    });
    yield* Deferred.await(fixture.ended);
    const received = Buffer.concat(fixture.chunks);
    const split = received.indexOf("\r\n\r\n");
    expect(split).toBeGreaterThan(0);
    const headers = received.subarray(0, split).toString();
    expect(headers).toMatch(/^HTTP\/1\.1 200 /u);
    expect(headers).toMatch(/connection: close/iu);
    expect(headers).toContain(
      `content-length: ${String(MAX_NODE_API_BODY_BYTES)}`,
    );
    expect(received.subarray(split + 4)).toEqual(fixture.expected);
    expect(
      localNodeResponseEnvelopeSchema.parse(
        JSON.parse(received.subarray(split + 4).toString()),
      ),
    ).toEqual(JSON.parse(fixture.expected.toString()));
  });

describe("full-listener unary slow reader", () => {
  it.each(["resume", "disconnect"] as const)(
    "preserves independent control and bounded response ownership on %s",
    (mode) =>
      runSlowReaderTest(
        Effect.gen(function* () {
          const fixture = yield* acquireFixture;
          yield* TestClock.withLive(Effect.sleep("200 millis"));
          expect(fixture.socket.isPaused()).toBe(true);
          expect(fixture.received.bytes).toBe(0);
          expect(yield* Ref.get(fixture.calls)).toBe(1);
          const before = yield* slowReaderWriteOutcomes;
          // Native buffering varies by host; paused application reads do not prove a blocked write.
          expect([[], [["completed", 1]]]).toContainEqual(before);
          yield* expectControl(fixture.server.origin, "control_while_paused");
          expect(fixture.received.bytes).toBe(0);
          yield* mode === "resume"
            ? expectDelivered(fixture)
            : Effect.sync(() => {
                fixture.socket.destroy();
              });
          yield* Deferred.await(fixture.closed);
          yield* TestClock.adjust("6 seconds");
          yield* expectControl(fixture.server.origin, "control_after_peer");
          expect(yield* Ref.get(fixture.calls)).toBe(1);
          expect(yield* Ref.get(fixture.controls)).toBe(2);
          const outcomes = yield* slowReaderWriteOutcomes;
          if (mode === "resume" || before.length > 0)
            expect(outcomes).toEqual([["completed", 3]]);
          else {
            expect(outcomes.reduce((sum, [, count]) => sum + count, 0)).toBe(3);
            expect([2, 3]).toContain(
              outcomes.find(([outcome]) => outcome === "completed")?.[1],
            );
          }
          if (mode === "disconnect") expect(fixture.received.bytes).toBe(0);
          expect(JSON.stringify(yield* Metric.snapshot)).not.toContain(
            "fixtureText",
          );
        }),
      ),
    SLOW_READER_TEST_TIMEOUT_MS,
  );
});
