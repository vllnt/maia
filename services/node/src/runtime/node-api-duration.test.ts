import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { Duplex } from "node:stream";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { Clock, Deferred, Effect, Fiber, Metric, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeApiHeaderDeadline } from "./node-api-header-deadline.js";
import { writeNodeApiHttpBody } from "./node-api-http-write.js";
import { writeNodeApiObservationText } from "./node-api-observation-write.js";
import { rejectNodeApiUpgrade } from "./node-api-upgrade-rejection.js";

// Decorate wall readings; the official TestClock still owns sleeps and monotonic time.
const shiftedWallClock = Effect.gen(function* () {
  const base = yield* Clock.Clock;
  const offset = yield* Ref.make(0);
  const millis = () => base.currentTimeMillisUnsafe() + Ref.getUnsafe(offset);
  const nanos = () =>
    base.currentTimeNanosUnsafe() + BigInt(Ref.getUnsafe(offset)) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillis: Effect.sync(millis),
    currentTimeMillisUnsafe: millis,
    currentTimeNanos: Effect.sync(nanos),
    currentTimeNanosUnsafe: nanos,
    monotonicTimeNanos: base.monotonicTimeNanos,
    monotonicTimeNanosUnsafe: () => base.monotonicTimeNanosUnsafe(),
    sleep: (duration) => base.sleep(duration),
  };
  return { clock, offset };
});

const acquireStream = Effect.gen(function* () {
  const pending = yield* Deferred.make<(error?: Error | null) => void>();
  const closed = yield* Deferred.make<true>();
  const socket = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const stream = new Duplex({
        read() {
          /* This fixture controls native writable completion, not inbound data. */
        },
        write(_chunk, _encoding, complete) {
          if (!Deferred.doneUnsafe(pending, Effect.succeed(complete)))
            complete();
        },
      });
      stream.once("close", () => {
        Deferred.doneUnsafe(closed, Effect.succeed(true));
      });
      return stream;
    }),
    (stream) =>
      Effect.sync(() => {
        stream.destroy();
      }),
  );
  return {
    closed,
    complete: Deferred.await(pending).pipe(
      Effect.flatMap((callback) =>
        Effect.sync(() => {
          callback();
        }),
      ),
    ),
    socket,
  };
});

type Boundary = "headers" | "http" | "observation" | "rejection";
type Mode = "complete" | "deadline" | "interrupt";

const acquireOperation = (boundary: Boundary) =>
  Effect.gen(function* () {
    if (boundary === "headers") {
      const headers = yield* makeNodeApiHeaderDeadline;
      const closed = yield* Deferred.make<true>();
      const socket = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const value = new Socket();
          value.once("close", () => {
            Deferred.doneUnsafe(closed, Effect.succeed(true));
          });
          return value;
        }),
        (value) =>
          Effect.sync(() => {
            value.destroy();
          }),
      );
      return {
        closed,
        complete: Effect.sync(() => {
          headers.complete(socket);
        }),
        operation: headers.guard(socket),
        socket,
      };
    }
    const fixture = yield* acquireStream;
    const { socket } = fixture;
    if (boundary === "rejection")
      return {
        ...fixture,
        operation: rejectNodeApiUpgrade(socket, 400, "Fixture rejection."),
      };
    if (boundary === "observation")
      return {
        ...fixture,
        operation: writeNodeApiObservationText(
          {
            bufferedAmount: 0,
            off: (event, listener) => socket.off(event, listener),
            once: (event, listener) => socket.once(event, listener),
            readyState: NodeWS.WebSocket.OPEN,
            send: (text, complete) => {
              socket.write(text, complete);
            },
            terminate: () => {
              socket.destroy();
            },
          },
          "fixture_frame",
        ).pipe(Effect.ignore),
      };
    const response = yield* Effect.acquireRelease(
      Effect.sync(() => {
        // ServerResponse uses a real Duplex at its socket-assignment boundary.
        const value = new ServerResponse(new IncomingMessage(socket as Socket));
        value.sendDate = false;
        value.shouldKeepAlive = false;
        value.setHeader("content-length", 2);
        value.assignSocket(socket as Socket);
        return value;
      }),
      (value) =>
        Effect.sync(() => {
          value.destroy();
        }),
    );
    return { ...fixture, operation: writeNodeApiHttpBody(response, "{}") };
  });

const metricIds = {
  headers: {
    duration: "maia_node_http_initial_headers_duration_ms",
    outcomes: "maia_node_http_initial_headers_total",
  },
  http: {
    duration: "maia_node_http_write_duration_ms",
    outcomes: "maia_node_http_write_outcomes_total",
  },
  observation: {
    duration: "maia_node_observation_write_duration_ms",
    outcomes: "maia_node_observation_write_outcomes_total",
  },
  rejection: {
    duration: "maia_node_upgrade_rejection_duration_ms",
    outcomes: "maia_node_upgrade_rejection_outcomes_total",
  },
} as const;

const expectMetrics = (boundary: Boundary, mode: Mode) =>
  Effect.gen(function* () {
    const values = yield* Metric.snapshot;
    const duration = values.find(
      ({ id }) => id === metricIds[boundary].duration,
    );
    expect(duration?.state).toMatchObject({
      count: 1,
      sum: mode === "deadline" ? 5000 : 4999,
    });
    const outcomes = values.find(
      ({ id }) => id === metricIds[boundary].outcomes,
    );
    if (outcomes?.type !== "Frequency")
      throw new Error("Missing duration fixture outcome metric.");
    const expected = {
      complete: boundary === "headers" ? "headers" : "completed",
      deadline: boundary === "observation" ? "saturated" : "deadline_exceeded",
      interrupt: "interrupted",
    }[mode];
    expect(
      [...outcomes.state.occurrences].filter(([, count]) => count > 0),
    ).toEqual([[expected, 1]]);
  });

describe.each(["headers", "http", "observation", "rejection"] as const)(
  "%s monotonic duration",
  (boundary) => {
    it.each([
      { mode: "complete", offset: -3_600_000 },
      { mode: "complete", offset: 3_600_000 },
      { mode: "deadline", offset: -3_600_000 },
      { mode: "deadline", offset: 3_600_000 },
      { mode: "interrupt", offset: -3_600_000 },
      { mode: "interrupt", offset: 3_600_000 },
    ] as const)(
      "keeps $mode timing after wall offset $offset",
      ({ mode, offset }) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const wall = yield* shiftedWallClock;
            yield* Effect.gen(function* () {
              const fixture = yield* acquireOperation(boundary);
              const operation = yield* fixture.operation.pipe(
                Effect.provideService(Clock.Clock, wall.clock),
                Effect.forkChild,
              );
              yield* TestClock.adjust("4999 millis");
              expect(operation.pollUnsafe()).toBeUndefined();
              yield* Ref.set(wall.offset, offset);
              expect(operation.pollUnsafe()).toBeUndefined();
              if (mode === "interrupt") yield* Fiber.interrupt(operation);
              else {
                yield* mode === "deadline"
                  ? TestClock.adjust("1 millis")
                  : fixture.complete;
                yield* Fiber.join(operation);
              }
              yield* expectMetrics(boundary, mode);
              yield* Effect.sync(() => {
                fixture.socket.destroy();
              });
              yield* Deferred.await(fixture.closed);
              yield* Ref.set(wall.offset, -offset);
              yield* TestClock.adjust("30 seconds");
              yield* expectMetrics(boundary, mode);
            });
          }).pipe(
            Effect.scoped,
            Effect.provide(TestClock.layer()),
            Effect.provideService(Metric.MetricRegistry, new Map()),
          ),
        ),
    );
  },
);
