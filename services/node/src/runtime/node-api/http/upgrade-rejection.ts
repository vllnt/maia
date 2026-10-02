import { Clock, Effect, Metric } from "effect";

const REJECTION_DEADLINE = "5 seconds";
const OUTCOMES = [
  "completed",
  "peer_closed",
  "transport_failed",
  "deadline_exceeded",
  "interrupted",
] as const;
type RejectionOutcome = Exclude<(typeof OUTCOMES)[number], "interrupted">;

export type NodeApiUpgradeRejectionSocket = {
  readonly destroy: () => void;
  readonly destroyed: boolean;
  readonly end: (
    body: string,
    complete: (error?: Error | null) => void,
  ) => void;
  readonly off: (event: "close" | "error", listener: () => void) => unknown;
  readonly once: (event: "close" | "error", listener: () => void) => unknown;
};

const writeRejection = (socket: NodeApiUpgradeRejectionSocket, body: string) =>
  socket.destroyed
    ? Effect.succeed<RejectionOutcome>("peer_closed")
    : Effect.callback<RejectionOutcome>((resume) => {
        const cleanup = (): void => {
          socket.off("close", onClose);
          socket.off("error", onError);
        };
        const finish = (outcome: RejectionOutcome): void => {
          resume(Effect.succeed(outcome));
        };
        const onClose = (): void => {
          cleanup();
          finish("peer_closed");
        };
        const onError = (): void => {
          finish("transport_failed");
        };
        socket.once("close", onClose);
        socket.once("error", onError);
        try {
          socket.end(body, (error) => {
            finish(error instanceof Error ? "transport_failed" : "completed");
          });
        } catch {
          onError();
        }
        // Node may emit error after the end callback. The finalizer destroys the
        // socket on every outcome; its close event removes these listeners.
        return Effect.void;
      });

const recordDuration = (started: bigint) =>
  Clock.monotonicTimeNanos.pipe(
    Effect.flatMap((now) =>
      Metric.update(
        Metric.histogram("maia_node_upgrade_rejection_duration_ms", {
          boundaries: [1, 10, 100, 1000, 5000],
        }),
        Number(now - started) / 1_000_000,
      ),
    ),
  );

export const rejectNodeApiUpgrade = Effect.fn("NodeApiServer.rejectUpgrade")(
  function* (
    socket: NodeApiUpgradeRejectionSocket,
    status: number,
    reason: string,
  ) {
    const started = yield* Clock.monotonicTimeNanos;
    const outcomes = Metric.frequency(
      "maia_node_upgrade_rejection_outcomes_total",
      { preregisteredWords: OUTCOMES },
    );
    const phrase = status === 401 ? "Unauthorized" : "Bad Request";
    const body = `HTTP/1.1 ${String(status)} ${phrase}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(reason))}\r\n\r\n${reason}`;
    yield* writeRejection(socket, body).pipe(
      Effect.timeoutOrElse({
        duration: REJECTION_DEADLINE,
        orElse: () => Effect.succeed("deadline_exceeded" as const),
      }),
      Effect.tap((outcome) => Metric.update(outcomes, outcome)),
      Effect.onInterrupt(() => Metric.update(outcomes, "interrupted")),
      Effect.ensuring(
        // Rejection owns the connection; a peer withholding FIN must not exhaust slots.
        Effect.sync(() => {
          socket.destroy();
        }).pipe(Effect.andThen(recordDuration(started))),
      ),
    );
  },
);
