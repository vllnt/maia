import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_QUEUE_BYTES,
} from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Logger, Metric, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it, vi } from "vitest";

import {
  type NodeApiObservationWriteSocket,
  writeNodeApiObservationText,
} from "./node-api-observation-write.js";

type PendingWrite = {
  readonly complete: (error?: Error | null) => void;
  readonly text: string;
};

// The fixture controls native callbacks; Effect owns orchestration.
const makeSocket = Effect.gen(function* () {
  const written = yield* Deferred.make<PendingWrite>();
  const socket = {
    bufferedAmount: 0,
    off: vi.fn<NodeApiObservationWriteSocket["off"]>(),
    once: vi.fn<NodeApiObservationWriteSocket["once"]>(),
    readyState: NodeWS.WebSocket.OPEN,
    send: vi.fn<NodeApiObservationWriteSocket["send"]>((text, complete) => {
      Deferred.doneUnsafe(written, Effect.succeed({ complete, text }));
    }),
    terminate: vi.fn<NodeApiObservationWriteSocket["terminate"]>(),
  };
  return { socket, written: Deferred.await(written) };
});

const expectListenersReleased = (
  socket: Effect.Success<typeof makeSocket>["socket"],
): void => {
  socket.once.mock.calls.forEach(([event, listener]) => {
    expect(socket.off).toHaveBeenCalledWith(event, listener);
  });
};

const outcome = (socket: NodeApiObservationWriteSocket) =>
  writeNodeApiObservationText(socket, "frame").pipe(
    Effect.match({
      onFailure: (error) => ({ code: error.code, message: error.message }),
      onSuccess: () => ({ code: "success", message: "" }),
    }),
  );

describe("Node API observation byte admission", () => {
  it.each([
    {
      buffered: NODE_API_OBSERVATION_QUEUE_BYTES - 13,
      code: "saturated",
      text: "éé",
    },
    {
      buffered: NODE_API_OBSERVATION_QUEUE_BYTES,
      code: "saturated",
      text: "frame",
    },
    { buffered: undefined, code: "transport_failed", text: "frame" },
    { buffered: -1, code: "transport_failed", text: "frame" },
    { buffered: 0.5, code: "transport_failed", text: "frame" },
    { buffered: Number.NaN, code: "transport_failed", text: "frame" },
    {
      buffered: Number.POSITIVE_INFINITY,
      code: "transport_failed",
      text: "frame",
    },
    {
      buffered: 0,
      code: "frame_too_large",
      text: "é".repeat(MAX_NODE_API_OBSERVATION_FRAME_BYTES / 2 + 1),
    },
  ])(
    "rejects unsafe byte admission case %# without a native send",
    ({ buffered, code, text }) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const { socket } = yield* makeSocket;
          Object.defineProperty(socket, "bufferedAmount", { value: buffered });
          socket.send.mockImplementation((_text, complete) => {
            complete();
          });
          const result = yield* writeNodeApiObservationText(socket, text).pipe(
            Effect.match({
              onFailure: (error) => error.code,
              onSuccess: () => "success",
            }),
          );
          expect(result).toBe(code);
          expect(socket.send).not.toHaveBeenCalled();
          expect(socket.once).not.toHaveBeenCalled();
          expect(socket.terminate).toHaveBeenCalledOnce();
        }),
      ),
  );

  it.each([
    { buffered: NODE_API_OBSERVATION_QUEUE_BYTES - 14, text: "éé" },
    { buffered: 0, text: "é".repeat(MAX_NODE_API_OBSERVATION_FRAME_BYTES / 2) },
  ])("admits exact byte boundaries case %#", ({ buffered, text }) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        socket.bufferedAmount = buffered;
        socket.send.mockImplementation((_text, complete) => {
          complete();
        });
        yield* writeNodeApiObservationText(socket, text);
        expect(socket.send).toHaveBeenCalledOnce();
        expect(socket.terminate).not.toHaveBeenCalled();
      }),
    ),
  );
});

describe("Node API observation lazy byte sampling", () => {
  it("uses native buffered bytes at execution, not Effect construction", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        socket.send.mockImplementation((_text, complete) => {
          complete();
        });
        const pending = outcome(socket);
        socket.bufferedAmount = NODE_API_OBSERVATION_QUEUE_BYTES;
        expect((yield* pending).code).toBe("saturated");
        expect(socket.send).not.toHaveBeenCalled();
        expect(socket.terminate).toHaveBeenCalledOnce();
      }),
    ));
});

describe("Node API observation write telemetry", () => {
  it.each(["first", "second"])(
    "isolates the %s metric registry and omits private data",
    () => {
      const messages: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        messages.push(message);
      });
      return Effect.runPromise(
        Effect.gen(function* () {
          const { socket } = yield* makeSocket;
          socket.send.mockImplementation((_text, complete) => {
            complete();
          });
          yield* writeNodeApiObservationText(socket, "private_cursor_token");
          socket.bufferedAmount = NODE_API_OBSERVATION_QUEUE_BYTES;
          expect((yield* outcome(socket)).code).toBe("saturated");
          socket.bufferedAmount = Number.NaN;
          expect((yield* outcome(socket)).code).toBe("transport_failed");
          socket.bufferedAmount = 0;
          yield* writeNodeApiObservationText(
            socket,
            "x".repeat(MAX_NODE_API_OBSERVATION_FRAME_BYTES + 1),
          ).pipe(Effect.ignore);
          socket.send.mockImplementation(() => {
            throw new Error("private native credential");
          });
          expect((yield* outcome(socket)).code).toBe("transport_failed");
          const stalled = yield* makeSocket;
          const waiting = yield* outcome(stalled.socket).pipe(Effect.forkChild);
          yield* stalled.written;
          yield* TestClock.adjust("5 seconds");
          expect((yield* Fiber.join(waiting)).code).toBe("saturated");
          const cancelled = yield* makeSocket;
          const interrupted = yield* outcome(cancelled.socket).pipe(
            Effect.forkChild,
          );
          const pending = yield* cancelled.written;
          yield* Fiber.interrupt(interrupted);
          yield* Effect.sync(() => {
            pending.complete();
          });
          const snapshots = yield* Metric.snapshot;
          const outcomes = snapshots.find(
            ({ id }) => id === "maia_node_observation_write_outcomes_total",
          );
          if (outcomes?.type !== "Frequency")
            return yield* Effect.die("Missing write outcomes.");
          expect(outcomes.state.occurrences).toEqual(
            new Map([
              ["completed", 1],
              ["defect", 0],
              ["frame_too_large", 1],
              ["interrupted", 1],
              ["saturated", 2],
              ["transport_failed", 2],
            ]),
          );
          const duration = snapshots.find(
            ({ id }) => id === "maia_node_observation_write_duration_ms",
          );
          if (duration?.type !== "Histogram")
            return yield* Effect.die("Missing write duration.");
          expect(duration.state.count).toBe(7);
          expect(duration.state.max).toBe(5000);
          const bytes = snapshots.find(
            ({ id }) => id === "maia_node_observation_write_frame_bytes",
          );
          if (bytes?.type !== "Histogram")
            return yield* Effect.die("Missing frame bytes.");
          expect(bytes.state.count).toBe(7);
          const buffered = snapshots.find(
            ({ id }) => id === "maia_node_observation_write_buffered_bytes",
          );
          if (buffered?.type !== "Histogram")
            return yield* Effect.die("Missing buffered bytes.");
          expect(buffered.state.count).toBe(6);
          expect(buffered.state.max).toBe(NODE_API_OBSERVATION_QUEUE_BYTES);
          expect(messages).toHaveLength(6);
          const printable = JSON.stringify(messages, (_key, value: unknown) =>
            value instanceof Map ? [...value] : value,
          );
          expect(printable).not.toMatch(
            /private|cursor|token|credential|native detail/u,
          );
          expect(printable).toContain("saturated");
          expect(printable).toContain("frameBytes");
        }).pipe(
          Effect.scoped,
          Effect.provide(TestClock.layer()),
          Effect.provide(Logger.layer([logger])),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        ),
      );
    },
  );
});

describe("Node API observation write boundary", () => {
  it("does not advance subsequent work until the native send callback succeeds", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket, written } = yield* makeSocket;
        const advanced = yield* Ref.make(false);
        const write = yield* writeNodeApiObservationText(socket, "frame").pipe(
          Effect.andThen(Ref.set(advanced, true)),
          Effect.forkChild,
        );
        const pending = yield* written;
        expect(pending.text).toBe("frame");
        expect(yield* Ref.get(advanced)).toBe(false);
        yield* Effect.sync(() => {
          pending.complete();
        });
        yield* Fiber.join(write);
        expect(yield* Ref.get(advanced)).toBe(true);
        expect(socket.terminate).not.toHaveBeenCalled();
        expectListenersReleased(socket);
      }).pipe(Effect.scoped),
    );
  });

  it("supports a synchronous native completion callback", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        socket.send.mockImplementation((_text, complete) => {
          complete();
        });
        expect((yield* outcome(socket)).code).toBe("success");
        expect(socket.terminate).not.toHaveBeenCalled();
        expectListenersReleased(socket);
      }),
    );
  });

  it.each(["callback", "error", "close"] as const)(
    "fails closed on native %s failure without exposing raw error data",
    async (failure) => {
      await Effect.runPromise(
        Effect.gen(function* () {
          const { socket, written } = yield* makeSocket;
          const write = yield* outcome(socket).pipe(Effect.forkChild);
          const pending = yield* written;
          yield* Effect.sync(() => {
            if (failure === "callback") {
              pending.complete(new Error("private native detail"));
            } else {
              const listener = socket.once.mock.calls.find(
                ([event]) => event === failure,
              )?.[1];
              if (listener === undefined) throw new Error("Missing listener.");
              listener(
                failure === "error"
                  ? new Error("private native detail")
                  : undefined,
              );
            }
          });
          const result = yield* Fiber.join(write);
          expect(result.code).toBe("transport_failed");
          expect(result.message).not.toContain("private native detail");
          expect(socket.terminate).toHaveBeenCalledOnce();
          expectListenersReleased(socket);
        }).pipe(Effect.scoped),
      );
    },
  );

  it("accepts the null success argument supplied by Node writable callbacks", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        socket.send.mockImplementation((_text, complete) => {
          // eslint-disable-next-line unicorn/no-null -- Node Writable callbacks use null to report success.
          complete(null);
        });
        expect((yield* outcome(socket)).code).toBe("success");
        expect(socket.terminate).not.toHaveBeenCalled();
        expectListenersReleased(socket);
      }),
    );
  });

  it("lifts synchronous send exceptions into typed transport failures", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        socket.send.mockImplementation(() => {
          throw new Error("private native detail");
        });
        const result = yield* outcome(socket);
        expect(result.code).toBe("transport_failed");
        expect(result.message).not.toContain("private native detail");
        expect(socket.terminate).toHaveBeenCalledOnce();
        expectListenersReleased(socket);
      }),
    );
  });

  it("rejects a closed socket without sending or attaching listeners", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket } = yield* makeSocket;
        const closed = { ...socket, readyState: NodeWS.WebSocket.CLOSED };
        expect((yield* outcome(closed)).code).toBe("transport_failed");
        expect(socket.send).not.toHaveBeenCalled();
        expect(socket.once).not.toHaveBeenCalled();
      }),
    );
  });

  it("bounds a stalled write and ignores late completion after termination", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket, written } = yield* makeSocket;
        const advanced = yield* Ref.make(false);
        const write = yield* writeNodeApiObservationText(socket, "frame").pipe(
          Effect.andThen(Ref.set(advanced, true)),
          Effect.match({
            onFailure: (error) => error.code,
            onSuccess: () => "success",
          }),
          Effect.forkChild,
        );
        const pending = yield* written;
        yield* TestClock.adjust("4 seconds");
        expect(socket.terminate).not.toHaveBeenCalled();
        expect(yield* Ref.get(advanced)).toBe(false);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(write)).toBe("saturated");
        expect(socket.terminate).toHaveBeenCalledOnce();
        expectListenersReleased(socket);
        yield* Effect.sync(() => {
          pending.complete();
        });
        expect(yield* Ref.get(advanced)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    );
  });

  it("terminates an interrupted write and never runs its continuation", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { socket, written } = yield* makeSocket;
        const advanced = yield* Ref.make(false);
        const write = yield* writeNodeApiObservationText(socket, "frame").pipe(
          Effect.andThen(Ref.set(advanced, true)),
          Effect.forkChild,
        );
        const pending = yield* written;
        yield* Fiber.interrupt(write);
        expect(socket.terminate).toHaveBeenCalledOnce();
        expectListenersReleased(socket);
        yield* Effect.sync(() => {
          pending.complete();
        });
        expect(yield* Ref.get(advanced)).toBe(false);
      }).pipe(Effect.scoped),
    );
  });
});
