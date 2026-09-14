import { Duplex } from "node:stream";

import { Deferred, Effect, Fiber, Metric, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import {
  type NodeApiUpgradeRejectionSocket,
  rejectNodeApiUpgrade,
} from "./node-api-upgrade-rejection.js";

type EndCallback = Parameters<NodeApiUpgradeRejectionSocket["end"]>[1];
const fixture = Effect.gen(function* () {
  const pending = yield* Deferred.make<EndCallback>();
  const socket = {
    destroy: vi.fn(() => {
      socket.destroyed = true;
      socket.once.mock.calls
        .filter(([event]) => event === "close")
        .forEach(([, listener]) => {
          listener();
        });
    }),
    destroyed: false,
    end: vi.fn<NodeApiUpgradeRejectionSocket["end"]>((_body, complete) => {
      Deferred.doneUnsafe(pending, Effect.succeed(complete));
    }),
    off: vi.fn<NodeApiUpgradeRejectionSocket["off"]>(),
    once: vi.fn<NodeApiUpgradeRejectionSocket["once"]>(),
  };
  return { pending, socket };
});

const expectOutcome = (outcome: string, durationMs = 0) =>
  Effect.gen(function* () {
    const samples = yield* Metric.snapshot;
    const result = samples.find(
      ({ id }) => id === "maia_node_upgrade_rejection_outcomes_total",
    );
    if (result?.type !== "Frequency")
      throw new Error("Missing rejection outcome metric.");
    expect(result.state.occurrences.get(outcome)).toBe(1);
    expect(
      [...result.state.occurrences.values()].reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(1);
    const duration = samples.find(
      ({ id }) => id === "maia_node_upgrade_rejection_duration_ms",
    );
    if (duration?.type !== "Histogram")
      throw new Error("Missing rejection duration metric.");
    expect(duration.state.count).toBe(1);
    expect(duration.state.max).toBe(durationMs);
  });

const runTest = <TError>(effect: Effect.Effect<void, TError, Scope.Scope>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

describe("Effect-owned upgrade rejection", () => {
  it.each(["write", "final", "unwitnessed"] as const)(
    "owns a native %s error emitted after a failed end callback",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const pending =
            yield* Deferred.make<(error?: Error | null) => void>();
          const observed = yield* Deferred.make<{
            readonly listeners: number;
          }>();
          const closed = yield* Deferred.make<true>();
          const socket = yield* Effect.acquireRelease(
            Effect.sync(() => {
              const stream = new Duplex({
                final(callback) {
                  if (mode === "final")
                    Deferred.doneUnsafe(pending, Effect.succeed(callback));
                  else callback();
                },
                read() {
                  /* This fixture exercises writable errors without inbound data. */
                },
                write(_chunk, _encoding, callback) {
                  if (mode === "final") callback();
                  else Deferred.doneUnsafe(pending, Effect.succeed(callback));
                },
              });
              // A test witness prevents an unhandled exception from hiding listener ownership.
              if (mode !== "unwitnessed")
                stream.on("error", () => {
                  Deferred.doneUnsafe(
                    observed,
                    Effect.succeed({
                      listeners: stream.listenerCount("error"),
                    }),
                  );
                });
              return stream;
            }),
            (stream) =>
              Effect.sync(() => {
                stream.destroy();
              }),
          );
          const writing = yield* rejectNodeApiUpgrade(
            socket,
            400,
            "Denied.",
          ).pipe(Effect.forkChild);
          const callback = yield* Deferred.await(pending);
          yield* Effect.sync(() => {
            // Observe closure after the production close listener has cleaned up.
            socket.once("close", () => {
              Deferred.doneUnsafe(closed, Effect.succeed(true));
            });
            callback(new Error("private_native_error"));
          });
          if (mode !== "unwitnessed")
            expect((yield* Deferred.await(observed)).listeners).toBeGreaterThan(
              1,
            );
          yield* Deferred.await(closed);
          yield* Fiber.join(writing);
          expect(socket.listenerCount("error")).toBe(
            mode === "unwitnessed" ? 0 : 1,
          );
          expect(socket.listenerCount("close")).toBe(0);
          yield* expectOutcome("transport_failed");
        }),
      ),
  );

  it.each(["deadline", "interrupt"] as const)(
    "keeps errors owned until asynchronous destroy closes after %s",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const started = yield* Deferred.make<true>();
          const destroying =
            yield* Deferred.make<(error?: Error | null) => void>();
          const closed = yield* Deferred.make<true>();
          const socket = yield* Effect.acquireRelease(
            Effect.sync(
              () =>
                new Duplex({
                  destroy(_error, callback) {
                    Deferred.doneUnsafe(destroying, Effect.succeed(callback));
                  },
                  read() {
                    /* This fixture exercises native destruction without inbound data. */
                  },
                  write(_chunk, _encoding, _callback) {
                    Deferred.doneUnsafe(started, Effect.succeed(true));
                  },
                }),
            ),
            (stream) =>
              Effect.sync(() => {
                stream.destroy();
              }),
          );
          const writing = yield* rejectNodeApiUpgrade(
            socket,
            400,
            "Denied.",
          ).pipe(Effect.forkChild);
          yield* Deferred.await(started);
          yield* Effect.sync(() => {
            socket.once("close", () => {
              Deferred.doneUnsafe(closed, Effect.succeed(true));
            });
          });
          if (mode === "deadline") {
            yield* TestClock.adjust("4999 millis");
            expect(socket.destroyed).toBe(false);
            yield* TestClock.adjust("1 millis");
            yield* Fiber.join(writing);
          } else yield* Fiber.interrupt(writing);
          const finishDestroy = yield* Deferred.await(destroying);
          expect(socket.listenerCount("error")).toBe(1);
          expect(yield* Deferred.isDone(closed)).toBe(false);
          yield* Effect.sync(() => {
            finishDestroy(new Error("private_destroy_error"));
          });
          yield* Deferred.await(closed);
          expect(socket.listenerCount("error")).toBe(0);
          expect(socket.listenerCount("close")).toBe(0);
          yield* expectOutcome(
            mode === "deadline" ? "deadline_exceeded" : "interrupted",
            mode === "deadline" ? 5000 : 0,
          );
        }),
      ),
  );

  it.each([
    "complete",
    "null",
    "callbackError",
    "close",
    "error",
    "deadline",
    "interrupt",
  ] as const)("owns native %s and cleans up once", (mode) =>
    runTest(
      Effect.gen(function* () {
        const { pending, socket } = yield* fixture;
        const writing = yield* rejectNodeApiUpgrade(
          socket,
          400,
          "Invalid upgrade.",
        ).pipe(Effect.forkChild);
        const complete = yield* Deferred.await(pending);
        expect(socket.end).toHaveBeenCalledWith(
          "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: 16\r\n\r\nInvalid upgrade.",
          expect.any(Function),
        );
        expect(socket.destroy).not.toHaveBeenCalled();
        if (mode === "deadline") {
          yield* TestClock.adjust("4999 millis");
          expect(socket.destroy).not.toHaveBeenCalled();
          yield* TestClock.adjust("1 millis");
        } else if (mode === "interrupt") yield* Fiber.interrupt(writing);
        else
          yield* Effect.sync(() => {
            if (mode === "close" || mode === "error")
              socket.once.mock.calls.find(([event]) => event === mode)?.[1]();
            else if (mode === "callbackError")
              complete(new Error("private_native_error"));
            // eslint-disable-next-line unicorn/no-null -- Native writable callbacks can pass null on success.
            else complete(mode === "null" ? null : undefined);
          });
        if (mode !== "interrupt") yield* Fiber.join(writing);
        expect(socket.destroy).toHaveBeenCalledOnce();
        socket.once.mock.calls.forEach(([event, listener]) => {
          expect(socket.off).toHaveBeenCalledWith(event, listener);
        });
        yield* Effect.sync(() => {
          complete();
        });
        expect(socket.destroy).toHaveBeenCalledOnce();
        const outcome = {
          callbackError: "transport_failed",
          close: "peer_closed",
          complete: "completed",
          deadline: "deadline_exceeded",
          error: "transport_failed",
          interrupt: "interrupted",
          null: "completed",
        }[mode];
        yield* expectOutcome(outcome, mode === "deadline" ? 5000 : 0);
      }),
    ),
  );

  it.each(["destroyed", "throw"] as const)(
    "fails closed for %s sockets without leaking native error text",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const { socket } = yield* fixture;
          if (mode === "destroyed") socket.destroyed = true;
          else
            socket.end.mockImplementation(() => {
              throw new Error("private_native_error");
            });
          yield* rejectNodeApiUpgrade(socket, 401, "Denied.");
          expect(socket.destroy).toHaveBeenCalledOnce();
          expect(socket.end).toHaveBeenCalledTimes(
            mode === "destroyed" ? 0 : 1,
          );
          yield* expectOutcome(
            mode === "destroyed" ? "peer_closed" : "transport_failed",
          );
          expect(JSON.stringify(yield* Metric.snapshot)).not.toContain(
            "private_native_error",
          );
        }),
      ),
  );
});
