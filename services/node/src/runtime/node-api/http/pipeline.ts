import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";

import { Effect, Metric } from "effect";

export const makeNodeApiPipelineRejectionHandler = Effect.gen(function* () {
  const context = yield* Effect.context();
  const rejected = Metric.counter("maia_node_http_pipeline_rejections_total", {
    incremental: true,
  });
  const paused = new WeakSet<Socket>();
  return (_request: IncomingMessage, socket: Socket): void => {
    // IncomingMessage may resume its socket after the rejection callback.
    // Keep reads paused without replacing native methods or interrupting the handler.
    if (!paused.has(socket)) {
      const pause = (): void => {
        socket.pause();
      };
      socket.on("resume", pause);
      socket.once("close", () => {
        socket.off("resume", pause);
      });
      paused.add(socket);
    }
    // Node may still parse the rest of its current chunk.
    socket.pause();
    rejected.updateUnsafe(1, context);
  };
});
