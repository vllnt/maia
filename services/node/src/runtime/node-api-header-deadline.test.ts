import { Socket } from "node:net";

import { Effect, Fiber, Metric, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeApiHeaderDeadline } from "./node-api-header-deadline.js";

const acquireSocket = Effect.acquireRelease(
  Effect.sync(() => new Socket()),
  (socket) =>
    Effect.sync(() => {
      socket.destroy();
    }),
);

const assertMetrics = (outcome: string, elapsed: number) =>
  Effect.gen(function* () {
    const values = yield* Metric.snapshot;
    const outcomes = values.find(
      (entry) => entry.id === "maia_node_http_initial_headers_total",
    );
    if (outcomes?.type !== "Frequency")
      throw new Error("Missing header outcome metric.");
    expect(outcomes.state.occurrences.get(outcome)).toBe(1);
    expect(
      [...outcomes.state.occurrences.values()].reduce(
        (sum, count) => sum + count,
        0,
      ),
    ).toBe(1);
    expect(
      values.find(
        (entry) => entry.id === "maia_node_http_initial_headers_pending",
      )?.state,
    ).toMatchObject({ value: 0 });
    expect(
      values.find(
        (entry) => entry.id === "maia_node_http_initial_headers_duration_ms",
      )?.state,
    ).toMatchObject({ count: 1, sum: elapsed });
  });

const runTest = (program: Effect.Effect<void, never, Scope.Scope>) =>
  Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

describe("Node API initial header guard", () => {
  it("destroys an idle socket at exactly five seconds and removes the listener", () =>
    runTest(
      Effect.gen(function* () {
        const headers = yield* makeNodeApiHeaderDeadline;
        const socket = yield* acquireSocket;
        const guard = yield* headers.guard(socket).pipe(Effect.forkChild);
        yield* TestClock.adjust("4999 millis");
        expect(socket.destroyed).toBe(false);
        expect(socket.listenerCount("close")).toBe(1);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(guard);
        expect(socket.destroyed).toBe(true);
        expect(socket.listenerCount("close")).toBe(0);
        yield* assertMetrics("deadline_exceeded", 5000);
      }),
    ));

  it("disarms after headers without destroying the socket or retaining a timer", () =>
    runTest(
      Effect.gen(function* () {
        const headers = yield* makeNodeApiHeaderDeadline;
        const socket = yield* acquireSocket;
        const guard = yield* headers.guard(socket).pipe(Effect.forkChild);
        yield* TestClock.adjust("4999 millis");
        yield* Effect.sync(() => {
          headers.complete(socket);
          headers.complete(socket);
        });
        yield* Fiber.join(guard);
        yield* TestClock.adjust("30 seconds");
        expect(socket.destroyed).toBe(false);
        expect(socket.listenerCount("close")).toBe(0);
        yield* assertMetrics("headers", 4999);
      }),
    ));

  it("releases a disconnected peer before the deadline", () =>
    runTest(
      Effect.gen(function* () {
        const headers = yield* makeNodeApiHeaderDeadline;
        const socket = yield* acquireSocket;
        const guard = yield* headers.guard(socket).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* Effect.sync(() => {
          socket.destroy();
        });
        yield* Fiber.join(guard);
        expect(socket.listenerCount("close")).toBe(0);
        yield* assertMetrics("peer_closed", 1000);
      }),
    ));

  it("interrupts with its owner and releases the pending socket", () =>
    runTest(
      Effect.gen(function* () {
        const headers = yield* makeNodeApiHeaderDeadline;
        const socket = yield* acquireSocket;
        const guard = yield* headers.guard(socket).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 second");
        yield* Fiber.interrupt(guard);
        expect(socket.destroyed).toBe(true);
        expect(socket.listenerCount("close")).toBe(0);
        yield* assertMetrics("interrupted", 1000);
      }),
    ));

  it("does not retain an already-destroyed socket", () =>
    runTest(
      Effect.gen(function* () {
        const headers = yield* makeNodeApiHeaderDeadline;
        const socket = yield* acquireSocket;
        yield* Effect.sync(() => {
          socket.destroy();
        });
        yield* headers.guard(socket);
        yield* assertMetrics("peer_closed", 0);
        expect(socket.listenerCount("close")).toBe(0);
      }),
    ));
});
