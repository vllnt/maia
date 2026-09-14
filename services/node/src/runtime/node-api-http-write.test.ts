import { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";

import { Deferred, Effect, Fiber, Metric, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { writeNodeApiHttpBody } from "./node-api-http-write.js";

const body = '{"ok":true}';
const acquireFixture = Effect.gen(function* () {
  const pending = yield* Deferred.make<(error?: Error | null) => void>();
  const closed = yield* Deferred.make<true>();
  const chunks: Buffer[] = [];
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const stream = new Duplex({
        read() {
          /* Writable completion needs no inbound data. */
        },
        write(chunk: Buffer, _encoding, complete) {
          chunks.push(Buffer.from(chunk));
          if (chunks.length === 1)
            Deferred.doneUnsafe(pending, Effect.succeed(complete));
          else complete();
        },
      });
      stream.on("error", () => {
        /* The HTTP server owns socket errors; this fixture observes response ownership. */
      });
      return stream;
    }),
    (stream) =>
      Effect.sync(() => {
        stream.destroy();
      }),
  );
  // ServerResponse uses the Duplex writable/socket-assignment boundary here.
  // This is native HTTP buffering evidence, not a real TCP receive-window test.
  const response = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const value = new ServerResponse(new IncomingMessage(socket as Socket));
      value.sendDate = false;
      value.shouldKeepAlive = false;
      value.setHeader("content-length", Buffer.byteLength(body));
      value.assignSocket(socket as Socket);
      value.once("close", () => {
        // Yield before assertions so the remaining native close listeners can run.
        Deferred.doneUnsafe(
          closed,
          Effect.yieldNow.pipe(Effect.as(true as const)),
        );
      });
      return value;
    }),
    (value) =>
      Effect.sync(() => {
        value.destroy();
      }),
  );
  return { chunks, closed, pending, response, socket };
});

const runTest = <TError>(program: Effect.Effect<void, TError, Scope.Scope>) =>
  Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const expectOutcome = (outcome: string, elapsed: number) =>
  Effect.gen(function* () {
    const values = yield* Metric.snapshot;
    const outcomes = values.find(
      ({ id }) => id === "maia_node_http_write_outcomes_total",
    );
    if (outcomes?.type !== "Frequency")
      throw new Error("Missing HTTP write outcome metric.");
    expect(
      [...outcomes.state.occurrences].filter(([, count]) => count > 0),
    ).toEqual([[outcome, 1]]);
    expect(
      values.find(({ id }) => id === "maia_node_http_write_duration_ms")?.state,
    ).toMatchObject({ count: 1, sum: elapsed });
    expect(JSON.stringify(values)).not.toContain("private_write_error");
  });

const expectCleanup = (fixture: Effect.Success<typeof acquireFixture>) => {
  expect(fixture.response.listenerCount("finish")).toBe(0);
  expect(fixture.response.listenerCount("error")).toBe(0);
  expect(fixture.response.listenerCount("close")).toBe(0);
};

describe("unary HTTP response write ownership", () => {
  it.each([
    "deadline",
    "interrupt",
    "peerClose",
    "nativeError",
    "responseError",
  ] as const)(
    "cleans up a pending native write on %s without a second response",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const fixture = yield* acquireFixture;
          const finished = yield* Deferred.make<true>();
          const writing = yield* writeNodeApiHttpBody(
            fixture.response,
            body,
          ).pipe(
            Effect.onExit(() => Deferred.succeed(finished, true)),
            Effect.forkChild,
          );
          const complete = yield* Deferred.await(fixture.pending);
          yield* TestClock.adjust("4999 millis");
          expect(yield* Deferred.isDone(finished)).toBe(false);
          expect(fixture.response.destroyed).toBe(false);
          if (mode === "deadline") yield* TestClock.adjust("1 millis");
          else if (mode === "interrupt") yield* Fiber.interrupt(writing);
          else
            yield* Effect.sync(() => {
              if (mode === "peerClose") fixture.socket.destroy();
              else if (mode === "nativeError")
                complete(new Error("private_write_error"));
              else
                fixture.response.emit(
                  "error",
                  new Error("private_write_error"),
                );
            });
          if (mode !== "interrupt") yield* Fiber.join(writing);
          yield* Deferred.await(fixture.closed);
          expectCleanup(fixture);
          expect(fixture.response.destroyed).toBe(true);
          expect(fixture.socket.destroyed).toBe(true);
          if (mode !== "nativeError")
            yield* Effect.sync(() => {
              complete();
            });
          yield* TestClock.adjust("30 seconds");
          expect(fixture.socket.writableLength).toBe(0);
          const text = Buffer.concat(fixture.chunks).toString();
          expect(text.match(/HTTP\/1\.1/gu)).toHaveLength(1);
          yield* expectOutcome(
            {
              deadline: "deadline_exceeded",
              interrupt: "interrupted",
              nativeError: "transport_failed",
              peerClose: "peer_closed",
              responseError: "transport_failed",
            }[mode],
            mode === "deadline" ? 5000 : 4999,
          );
        }),
      ),
  );

  it("handles synchronous end failure without exposing native error text", () =>
    runTest(
      Effect.gen(function* () {
        const fixture = yield* acquireFixture;
        yield* Effect.sync(() => {
          fixture.response.strictContentLength = true;
          fixture.response.setHeader(
            "content-length",
            Buffer.byteLength(body) + 1,
          );
        });
        yield* writeNodeApiHttpBody(fixture.response, body);
        yield* Deferred.await(fixture.closed);
        expect(fixture.response.destroyed).toBe(true);
        expectCleanup(fixture);
        yield* expectOutcome("transport_failed", 0);
      }),
    ));

  it("does not enqueue a body on an already-closed response", () =>
    runTest(
      Effect.gen(function* () {
        const fixture = yield* acquireFixture;
        yield* Effect.sync(() => {
          fixture.response.destroy();
        });
        yield* Deferred.await(fixture.closed);
        yield* writeNodeApiHttpBody(fixture.response, body);
        expect(fixture.chunks).toEqual([]);
        expectCleanup(fixture);
        yield* expectOutcome("peer_closed", 0);
      }),
    ));

  it("waits for native finish and owns late errors until close", () =>
    runTest(
      Effect.gen(function* () {
        const fixture = yield* acquireFixture;
        const finished = yield* Deferred.make<true>();
        const writing = yield* writeNodeApiHttpBody(
          fixture.response,
          body,
        ).pipe(
          Effect.onExit(() => Deferred.succeed(finished, true)),
          Effect.forkChild,
        );
        const complete = yield* Deferred.await(fixture.pending);
        yield* TestClock.adjust("4999 millis");
        expect(yield* Deferred.isDone(finished)).toBe(false);
        expect(fixture.response.writableFinished).toBe(false);
        yield* Effect.sync(() => {
          complete();
        });
        yield* Fiber.join(writing);
        expect(fixture.response.writableFinished).toBe(true);
        expect(Buffer.concat(fixture.chunks).toString()).toBe(
          `HTTP/1.1 200 OK\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\nConnection: close\r\n\r\n${body}`,
        );
        yield* Effect.sync(() => {
          expect(fixture.response.listenerCount("error")).toBe(1);
          fixture.response.emit("error", new Error("private_write_error"));
          fixture.socket.destroy();
        });
        yield* Deferred.await(fixture.closed);
        expectCleanup(fixture);
        yield* TestClock.adjust("30 seconds");
        yield* expectOutcome("completed", 4999);
      }),
    ));
});
