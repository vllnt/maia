import type { ServerResponse } from "node:http";

import { Clock, Effect, Metric } from "effect";

const WRITE_DEADLINE = "5 seconds";
const OUTCOMES = [
  "completed",
  "peer_closed",
  "transport_failed",
  "deadline_exceeded",
  "interrupted",
] as const;
type WriteOutcome = Exclude<(typeof OUTCOMES)[number], "interrupted">;

// Node 24.22 closes without finish when the socket write fails.
const closeOutcome = (socket: ServerResponse["socket"]): WriteOutcome =>
  socket?.errored ? "transport_failed" : "peer_closed";

// One bounded response uses native finish/close, not a streaming drain loop.
// Keep error ownership through close, including after interrupted writes.
const finishResponse = (response: ServerResponse, body: string | Uint8Array) =>
  response.destroyed
    ? Effect.succeed<WriteOutcome>("peer_closed")
    : Effect.callback<WriteOutcome>((resume) => {
        const socket = response.socket;
        // ServerResponse can emit finish over a failed generic writable.
        const onFinish = (): void => {
          if (socket?.errored) onError();
          else resume(Effect.succeed("completed"));
        };
        const onClose = (): void => {
          response.off("finish", onFinish);
          response.off("close", onClose);
          response.off("error", onError);
          resume(Effect.succeed(closeOutcome(socket)));
        };
        const onError = (): void => {
          resume(Effect.succeed("transport_failed"));
        };
        response.once("finish", onFinish);
        response.once("close", onClose);
        response.on("error", onError);
        try {
          response.end(body);
        } catch {
          onError();
        }
        // Unary responses close their connection; close removes our listeners.
        return Effect.void;
      });

const recordDuration = (started: bigint) =>
  Clock.monotonicTimeNanos.pipe(
    Effect.flatMap((now) =>
      Metric.update(
        Metric.histogram("maia_node_http_write_duration_ms", {
          boundaries: [1, 10, 100, 1000, 5000],
        }),
        Number(now - started) / 1_000_000,
      ),
    ),
  );

// Local completion is not peer receipt. After dispatch, failed delivery must not
// become a new error response or imply that the operation did not execute.
export const writeNodeApiHttpBody = Effect.fn("NodeApiServer.writeBody")(
  function* (response: ServerResponse, body: string | Uint8Array) {
    const started = yield* Clock.monotonicTimeNanos;
    const outcomes = Metric.frequency("maia_node_http_write_outcomes_total", {
      preregisteredWords: OUTCOMES,
    });
    const destroy = Effect.sync(() => {
      response.destroy();
    });
    yield* finishResponse(response, body).pipe(
      Effect.timeoutOrElse({
        duration: WRITE_DEADLINE,
        orElse: () => Effect.succeed("deadline_exceeded" as const),
      }),
      Effect.tap((outcome) =>
        (outcome === "completed" ? Effect.void : destroy).pipe(
          Effect.andThen(Metric.update(outcomes, outcome)),
        ),
      ),
      Effect.onInterrupt(() =>
        destroy.pipe(Effect.andThen(Metric.update(outcomes, "interrupted"))),
      ),
      Effect.ensuring(recordDuration(started)),
    );
  },
);
