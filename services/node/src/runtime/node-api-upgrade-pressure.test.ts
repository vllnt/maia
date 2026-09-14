import { createConnection, createServer, type Socket } from "node:net";

import { Deferred, Effect, Fiber, Metric, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { rejectNodeApiUpgrade } from "./node-api-upgrade-rejection.js";

const FILL_CHUNK_BYTES = 256 * 1024;
const MAX_FILL_BYTES = 32 * 1024 * 1024;
const reason = "Invalid Node API observation upgrade.";
const responseBytes = Buffer.from(
  `HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(reason))}\r\n\r\n${reason}`,
);

const acquireFixture = Effect.gen(function* () {
  const connected = yield* Deferred.make<Socket, Error>();
  const listening = yield* Deferred.make<number, Error>();
  const opened = yield* Deferred.make<true, Error>();
  const ended = yield* Deferred.make<true>();
  const sockets = new Set<Socket>();
  const listener = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const server = createServer({ allowHalfOpen: true }, (socket) => {
        sockets.add(socket);
        socket.on("error", () => {
          /* The fixture witnesses errors independently of rejection ownership. */
        });
        socket.once("close", () => {
          sockets.delete(socket);
        });
        Deferred.doneUnsafe(connected, Effect.succeed(socket));
      });
      server.maxConnections = 1;
      server.once("error", (error) => {
        Deferred.doneUnsafe(listening, Effect.fail(error));
      });
      server.listen({ host: "127.0.0.1", port: 0 }, () => {
        const address = server.address();
        Deferred.doneUnsafe(
          listening,
          typeof address === "string" || address === null
            ? Effect.fail(new Error("Missing raw-loopback fixture address."))
            : Effect.succeed(address.port),
        );
      });
      return server;
    }),
    (server) =>
      Effect.callback<true, Error>((resume) => {
        sockets.forEach((socket) => {
          socket.destroy();
        });
        server.close((error) => {
          resume(
            error === undefined ? Effect.succeed(true) : Effect.fail(error),
          );
        });
      }).pipe(Effect.timeout("2 seconds"), TestClock.withLive, Effect.orDie),
  );
  const port = yield* Deferred.await(listening);
  const received = { bytes: 0, tail: Buffer.alloc(0) };
  const peer = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = createConnection({
        allowHalfOpen: true,
        host: "127.0.0.1",
        port,
      });
      socket.on("error", (error) => {
        Deferred.doneUnsafe(opened, Effect.fail(error));
      });
      socket.on("data", (chunk: Buffer) => {
        received.bytes += chunk.byteLength;
        received.tail = Buffer.concat([received.tail, chunk]).subarray(
          -responseBytes.byteLength,
        );
      });
      socket.once("end", () => {
        Deferred.doneUnsafe(ended, Effect.succeed(true));
      });
      socket.pause();
      socket.once("connect", () => {
        Deferred.doneUnsafe(opened, Effect.succeed(true));
      });
      return socket;
    }),
    (socket) =>
      Effect.sync(() => {
        socket.destroy();
      }),
  );
  yield* Deferred.await(opened);
  const native = yield* Deferred.await(connected);
  return { ended, listener, native, peer, received, sockets };
});
type Fixture = Effect.Success<typeof acquireFixture>;

// One pending native callback and finite filler establish pressure without
// modifying native writes or treating filler as a valid HTTP response.
const fillUntilBlocked = (socket: Socket) =>
  Effect.gen(function* () {
    const payload = Buffer.alloc(FILL_CHUNK_BYTES, 97);
    let sentBytes = 0;
    return yield* Effect.gen(function* () {
      if (sentBytes >= MAX_FILL_BYTES)
        return yield* Effect.fail(
          new Error(
            "Raw-loopback peer did not establish pressure within the 32 MiB fixture cap.",
          ),
        );
      const complete = yield* Deferred.make<"completed" | "failed">();
      yield* Effect.sync(() => {
        socket.write(payload, (error) => {
          Deferred.doneUnsafe(
            complete,
            Effect.succeed(error instanceof Error ? "failed" : "completed"),
          );
        });
      });
      sentBytes += payload.byteLength;
      const result = yield* Deferred.await(complete).pipe(
        Effect.timeoutOrElse({
          duration: "200 millis",
          orElse: () => Effect.succeed("pending" as const),
        }),
        TestClock.withLive,
      );
      if (result === "pending") {
        expect(socket.writableLength).toBeGreaterThan(0);
        expect(socket.writableLength).toBeLessThanOrEqual(FILL_CHUNK_BYTES);
        expect(socket.writableNeedDrain).toBe(true);
      } else expect(result).toBe("completed");
      return { complete, pending: result === "pending", sentBytes };
    }).pipe(Effect.repeat({ until: ({ pending }) => pending }));
  });

const beginRejection = (socket: Socket) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<number>();
    const closed = yield* Deferred.make<true>();
    const done = yield* Deferred.make<true>();
    const rejecting = yield* rejectNodeApiUpgrade(
      {
        destroy: () => {
          socket.destroy();
        },
        get destroyed() {
          return socket.destroyed;
        },
        // Observe enqueue and close ordering through a delegating adapter, not a mocked write.
        end: (body, complete) => {
          expect(Buffer.from(body)).toEqual(responseBytes);
          socket.once("close", () => {
            Deferred.doneUnsafe(closed, Effect.succeed(true));
          });
          socket.end(body, complete);
          Deferred.doneUnsafe(started, Effect.succeed(socket.writableLength));
        },
        off: (event, callback) => socket.off(event, callback),
        once: (event, callback) => socket.once(event, callback),
      },
      400,
      reason,
    ).pipe(Effect.andThen(Deferred.succeed(done, true)), Effect.forkChild);
    const buffered = yield* Deferred.await(started).pipe(
      Effect.raceFirst(
        Fiber.join(rejecting).pipe(Effect.andThen(Effect.never)),
      ),
    );
    return { buffered, closed, done, rejecting };
  });

const expectOutcome = (outcome: string, elapsed: number) =>
  Effect.gen(function* () {
    const metrics = yield* Metric.snapshot;
    const result = metrics.find(
      ({ id }) => id === "maia_node_upgrade_rejection_outcomes_total",
    );
    if (result?.type !== "Frequency")
      throw new Error("Missing rejection outcomes.");
    expect(result.state.occurrences.get(outcome)).toBe(1);
    expect(
      [...result.state.occurrences.values()].reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(1);
    expect(
      metrics.find(({ id }) => id === "maia_node_upgrade_rejection_duration_ms")
        ?.state,
    ).toMatchObject({ count: 1, sum: elapsed });
    expect(JSON.stringify(metrics)).not.toContain(reason);
  });

const runTest = <TError>(effect: Effect.Effect<void, TError, Scope.Scope>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.raceFirst(
        TestClock.withLive(Effect.sleep("6 seconds")).pipe(
          Effect.andThen(
            Effect.fail(new Error("Raw rejection pressure fixture timed out.")),
          ),
        ),
      ),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const expectStillBlocked = (
  fixture: Fixture,
  write: Effect.Success<ReturnType<typeof fillUntilBlocked>>,
  rejection: Effect.Success<ReturnType<typeof beginRejection>>,
) =>
  Effect.gen(function* () {
    expect(yield* Deferred.isDone(write.complete)).toBe(false);
    expect(yield* Deferred.isDone(rejection.done)).toBe(false);
    expect(yield* Deferred.isDone(rejection.closed)).toBe(false);
    expect(fixture.native.writableLength).toBe(rejection.buffered);
    expect(fixture.native.destroyed).toBe(false);
    expect(fixture.native.listenerCount("error")).toBe(2);
    expect(fixture.received.bytes).toBe(0);
  });

describe("upgrade rejection behind native TCP write pressure", () => {
  it.each(["resume", "deadline", "interrupt"] as const)(
    "owns pending rejection bytes and cleanup on %s",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const fixture = yield* acquireFixture;
          const write = yield* fillUntilBlocked(fixture.native);
          const before = fixture.native.writableLength;
          const rejection = yield* beginRejection(fixture.native);
          expect(rejection.buffered).toBe(before + responseBytes.byteLength);
          expect(rejection.buffered).toBeLessThanOrEqual(
            FILL_CHUNK_BYTES + responseBytes.byteLength,
          );
          yield* TestClock.withLive(Effect.sleep("100 millis"));
          yield* expectStillBlocked(fixture, write, rejection);
          yield* TestClock.adjust("4999 millis");
          yield* expectStillBlocked(fixture, write, rejection);
          if (mode === "resume") {
            yield* Effect.sync(() => {
              fixture.peer.resume();
            });
            yield* Deferred.await(fixture.ended);
            expect(fixture.received.bytes).toBe(
              write.sentBytes + responseBytes.byteLength,
            );
            expect(fixture.received.tail).toEqual(responseBytes);
            expect(yield* Deferred.await(write.complete)).toBe("completed");
            expect(fixture.peer.writableEnded).toBe(false);
            yield* Fiber.join(rejection.rejecting);
          } else {
            if (mode === "deadline") {
              yield* TestClock.adjust("1 millis");
              yield* Fiber.join(rejection.rejecting);
            } else yield* Fiber.interrupt(rejection.rejecting);
            expect(yield* Deferred.await(write.complete)).toBe("failed");
            expect(fixture.received.bytes).toBe(0);
          }
          yield* Deferred.await(rejection.closed);
          expect(fixture.native.destroyed).toBe(true);
          expect(fixture.native.writableLength).toBe(0);
          expect(fixture.native.listenerCount("error")).toBe(1);
          expect(fixture.native.listenerCount("close")).toBe(0);
          expect(fixture.sockets.size).toBe(0);
          yield* expectOutcome(
            {
              deadline: "deadline_exceeded",
              interrupt: "interrupted",
              resume: "completed",
            }[mode],
            mode === "deadline" ? 5000 : 4999,
          );
        }),
      ),
    9000,
  );
});
