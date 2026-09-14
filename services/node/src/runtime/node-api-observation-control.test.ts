import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { NODE_API_OBSERVATION_QUEUE_BYTES } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Metric, Queue, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import {
  MAX_NODE_API_PENDING_PONGS,
  serveNodeApiObservationPongs,
} from "./node-api-observation-pong.js";
import {
  type NodeApiObservationControlSocket,
  writeNodeApiObservationControl,
} from "./node-api-observation-write.js";

type NativeWrite = {
  readonly complete: (error?: Error | null) => void;
  readonly payload: Uint8Array;
};
const makeSocket = Effect.gen(function* () {
  const writes = yield* Effect.acquireRelease(
    Queue.make<NativeWrite>({ capacity: 16, strategy: "dropping" }),
    Queue.shutdown,
  );
  const installed = yield* Deferred.make<(data: Buffer) => void>();
  const send = (
    payload: Uint8Array,
    _mask: boolean,
    complete: NativeWrite["complete"],
  ): void => {
    if (!Queue.offerUnsafe(writes, { complete, payload }))
      throw new Error("Unexpected test write overflow.");
  };
  const socket = {
    bufferedAmount: 0,
    off: vi.fn<NodeApiObservationControlSocket["off"]>(),
    on: vi.fn((_event: "ping", listener: (data: Buffer) => void) => {
      Deferred.doneUnsafe(installed, Effect.succeed(listener));
    }),
    once: vi.fn<NodeApiObservationControlSocket["once"]>(),
    ping: vi.fn<NodeApiObservationControlSocket["ping"]>(send),
    pong: vi.fn<NodeApiObservationControlSocket["pong"]>(send),
    readyState: NodeWS.WebSocket.OPEN as number,
    removeListener:
      vi.fn<(event: "ping", listener: (data: Buffer) => void) => void>(),
    terminate: vi.fn(() => {
      socket.readyState = NodeWS.WebSocket.CLOSED;
    }),
  };
  return { installed: Deferred.await(installed), socket, writes };
});

const outcome = (
  socket: NodeApiObservationControlSocket,
  kind: "ping" | "pong",
  payload = new Uint8Array(125),
) =>
  writeNodeApiObservationControl(socket, { kind, payload }).pipe(
    Effect.match({
      onFailure: (error) => error.code,
      onSuccess: () => "success",
    }),
  );

const scopedTest = <TValue, TError>(
  program: Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    ),
  );

const expectReleased = (
  socket: Effect.Success<typeof makeSocket>["socket"],
) => {
  socket.once.mock.calls.forEach(([event, listener]) => {
    expect(socket.off).toHaveBeenCalledWith(event, listener);
  });
};

describe.each(["ping", "pong"] as const)("observation %s write", (kind) => {
  it("waits for completion at the exact byte boundary and sends unmasked bytes", () =>
    scopedTest(
      Effect.gen(function* () {
        const { socket, writes } = yield* makeSocket;
        socket.bufferedAmount = NODE_API_OBSERVATION_QUEUE_BYTES - 135;
        const done = yield* Deferred.make<true>();
        const writing = yield* outcome(socket, kind).pipe(
          Effect.tap(() => Deferred.succeed(done, true)),
          Effect.forkChild,
        );
        const pending = yield* Queue.take(writes);
        expect(yield* Deferred.isDone(done)).toBe(false);
        expect(socket[kind]).toHaveBeenCalledWith(
          pending.payload,
          false,
          expect.any(Function),
        );
        expect(pending.payload.byteLength).toBe(125);
        yield* Effect.sync(() => {
          pending.complete();
        });
        expect(yield* Fiber.join(writing)).toBe("success");
        expect(socket.terminate).not.toHaveBeenCalled();
        expectReleased(socket);
      }),
    ));

  it.each([
    {
      buffered: NODE_API_OBSERVATION_QUEUE_BYTES - 134,
      code: "saturated",
      size: 125,
    },
    { buffered: Number.NaN, code: "transport_failed", size: 1 },
    { buffered: -1, code: "transport_failed", size: 1 },
    { buffered: 0.5, code: "transport_failed", size: 1 },
    { buffered: Number.POSITIVE_INFINITY, code: "transport_failed", size: 1 },
    { buffered: undefined, code: "transport_failed", size: 1 },
    { buffered: 0, code: "frame_too_large", size: 126 },
  ])(
    "rejects unsafe admission %# without native output",
    ({ buffered, code, size }) =>
      scopedTest(
        Effect.gen(function* () {
          const { socket } = yield* makeSocket;
          Object.defineProperty(socket, "bufferedAmount", { value: buffered });
          expect(yield* outcome(socket, kind, new Uint8Array(size))).toBe(code);
          expect(socket[kind]).not.toHaveBeenCalled();
          expect(socket.terminate).toHaveBeenCalledOnce();
          expect(socket.once).not.toHaveBeenCalled();
        }),
      ),
  );

  it.each([
    "timeout",
    "interrupt",
    "error",
    "close",
    "callback",
    "throw",
    "null",
  ] as const)("handles native %s and removes listeners", (mode) =>
    scopedTest(
      Effect.gen(function* () {
        const { socket, writes } = yield* makeSocket;
        if (mode === "throw")
          socket[kind].mockImplementation(() => {
            throw new Error("private_native_detail");
          });
        const writing = yield* outcome(socket, kind).pipe(Effect.forkChild);
        if (mode === "throw")
          expect(yield* Fiber.join(writing)).toBe("transport_failed");
        else {
          const pending = yield* Queue.take(writes);
          if (mode === "timeout") {
            yield* TestClock.adjust("4999 millis");
            expect(socket.terminate).not.toHaveBeenCalled();
            yield* TestClock.adjust("1 millis");
          } else if (mode === "interrupt") yield* Fiber.interrupt(writing);
          else
            yield* Effect.sync(() => {
              if (mode === "error" || mode === "close")
                socket.once.mock.calls.find(([event]) => event === mode)?.[1](
                  new Error("private_native_detail"),
                );
              else if (mode === "callback")
                pending.complete(new Error("private_native_detail"));
              // eslint-disable-next-line unicorn/no-null -- Node writable success uses null.
              else pending.complete(null);
            });
          const failure = mode === "timeout" ? "saturated" : "transport_failed";
          if (mode !== "interrupt")
            expect(yield* Fiber.join(writing)).toBe(
              mode === "null" ? "success" : failure,
            );
          yield* Effect.sync(() => {
            pending.complete();
          });
        }
        expect(socket.terminate).toHaveBeenCalledTimes(mode === "null" ? 0 : 1);
        expectReleased(socket);
      }),
    ),
  );
});

const startPongs = (fixture: Effect.Success<typeof makeSocket>) =>
  Effect.gen(function* () {
    const fiber = yield* serveNodeApiObservationPongs(fixture.socket).pipe(
      Effect.scoped,
      Effect.match({
        onFailure: (error) => error.code,
        onSuccess: () => "success",
      }),
      Effect.forkChild,
    );
    return { fiber, onPing: yield* fixture.installed };
  });

describe("bounded observation pong pump", () => {
  it("copies payloads, drains FIFO after completed writes and releases its listener", () =>
    scopedTest(
      Effect.gen(function* () {
        const fixture = yield* makeSocket;
        const { fiber, onPing } = yield* startPongs(fixture);
        const firstPayload = Buffer.from([0, 255, 128]);
        yield* Effect.sync(() => {
          onPing(firstPayload);
          firstPayload.fill(1);
        });
        const first = yield* Queue.take(fixture.writes);
        expect([...first.payload]).toEqual([0, 255, 128]);
        yield* Effect.sync(() => {
          onPing(Buffer.from([2]));
          onPing(Buffer.from([3]));
        });
        expect(fixture.socket.pong).toHaveBeenCalledTimes(1);
        yield* TestClock.adjust("2 seconds");
        yield* Effect.sync(() => {
          first.complete();
        });
        const second = yield* Queue.take(fixture.writes);
        expect([...second.payload]).toEqual([2]);
        yield* Effect.sync(() => {
          second.complete();
        });
        const third = yield* Queue.take(fixture.writes);
        expect([...third.payload]).toEqual([3]);
        yield* Effect.sync(() => {
          third.complete();
        });
        yield* Fiber.interrupt(fiber);
        expect(fixture.socket.removeListener).toHaveBeenCalledWith(
          "ping",
          onPing,
        );
        const snapshots = yield* Metric.snapshot;
        const wait = snapshots.find(
          ({ id }) => id === "maia_node_observation_pong_queue_wait_ms",
        );
        if (wait?.type !== "Histogram")
          throw new Error("Missing queue wait metric.");
        expect(wait.state.max).toBe(2000);
        expect(wait.state.count).toBe(3);
      }),
    ));

  it.each(["overflow", "oversized", "write-timeout", "interrupt"] as const)(
    "terminates pending work on %s without draining queued payloads",
    (mode) =>
      scopedTest(
        Effect.gen(function* () {
          const fixture = yield* makeSocket;
          const { fiber, onPing } = yield* startPongs(fixture);
          yield* Effect.sync(() => {
            onPing(Buffer.alloc(125));
          });
          const pending = yield* Queue.take(fixture.writes);
          yield* Effect.sync(() => {
            Array.from({ length: MAX_NODE_API_PENDING_PONGS }).forEach(() => {
              onPing(Buffer.alloc(125));
            });
          });
          expect(fixture.socket.terminate).not.toHaveBeenCalled();
          if (mode === "interrupt") yield* Fiber.interrupt(fiber);
          else if (mode === "write-timeout")
            yield* TestClock.adjust("5 seconds");
          else
            yield* Effect.sync(() => {
              onPing(Buffer.alloc(mode === "oversized" ? 126 : 125));
            });
          if (mode !== "interrupt")
            expect(yield* Fiber.join(fiber)).toBe(
              mode === "oversized" ? "frame_too_large" : "saturated",
            );
          expect(fixture.socket.terminate).toHaveBeenCalled();
          yield* Effect.sync(() => {
            pending.complete();
            onPing(Buffer.alloc(1));
          });
          expect(fixture.socket.pong).toHaveBeenCalledTimes(1);
          expect(fixture.socket.removeListener).toHaveBeenCalledWith(
            "ping",
            onPing,
          );
          expectReleased(fixture.socket);
        }),
      ),
  );
});
