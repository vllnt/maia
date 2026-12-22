import type { Socket } from "node:net";

import { Clock, Effect, Metric } from "effect";

const HEADER_DEADLINE = "5 seconds";
const OUTCOMES = [
  "headers",
  "peer_closed",
  "deadline_exceeded",
  "interrupted",
] as const;
type HeaderOutcome = (typeof OUTCOMES)[number];
type HeaderSocket = Pick<Socket, "destroy" | "destroyed" | "off" | "once">;
type HeaderState = ReturnType<typeof makeHeaderState>;

const makeHeaderState = () => ({
  duration: Metric.histogram("maia_node_http_initial_headers_duration_ms", {
    boundaries: [0, 1, 10, 100, 1000, 5000],
  }),
  outcomes: Metric.frequency("maia_node_http_initial_headers_total", {
    preregisteredWords: OUTCOMES,
  }),
  pending: new Map<HeaderSocket, () => void>(),
  waiting: Metric.gauge("maia_node_http_initial_headers_pending"),
});

const awaitHeaders = (state: HeaderState, socket: HeaderSocket) =>
  Effect.gen(function* () {
    const context = yield* Effect.context();
    return yield* Effect.callback<HeaderOutcome>((resume) => {
      const cleanup = (): void => {
        state.pending.delete(socket);
        socket.off("close", onClose);
        state.waiting.updateUnsafe(state.pending.size, context);
      };
      const finish = (outcome: HeaderOutcome): void => {
        cleanup();
        resume(Effect.succeed(outcome));
      };
      const onClose = (): void => {
        finish("peer_closed");
      };
      state.pending.set(socket, () => {
        finish("headers");
      });
      socket.once("close", onClose);
      state.waiting.updateUnsafe(state.pending.size, context);
      if (socket.destroyed) onClose();
      return Effect.sync(cleanup);
    });
  });

const guardHeaders = (state: HeaderState, socket: HeaderSocket) =>
  Effect.gen(function* () {
    const started = yield* Clock.monotonicTimeNanos;
    const result = yield* awaitHeaders(state, socket).pipe(
      Effect.timeoutOrElse({
        duration: HEADER_DEADLINE,
        orElse: () => Effect.succeed("deadline_exceeded" as const),
      }),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          socket.destroy();
        }).pipe(Effect.andThen(Metric.update(state.outcomes, "interrupted"))),
      ),
      Effect.ensuring(
        Clock.monotonicTimeNanos.pipe(
          Effect.flatMap((now) =>
            Metric.update(state.duration, Number(now - started) / 1_000_000),
          ),
        ),
      ),
    );
    if (result === "deadline_exceeded")
      yield* Effect.sync(() => {
        socket.destroy();
      });
    yield* Metric.update(state.outcomes, result);
  });

// Node checks headersTimeout on a coarse native interval. Own the initial
// deadline from TCP acceptance instead; incoming bytes must not renew it.
// The listener's physical connection cap bounds these guards and map entries.
export const makeNodeApiHeaderDeadline = Effect.sync(() => {
  const state = makeHeaderState();
  return {
    complete: (socket: HeaderSocket): void => {
      state.pending.get(socket)?.();
    },
    guard: (socket: HeaderSocket) => guardHeaders(state, socket),
  };
});
