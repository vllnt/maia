import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { Effect, Metric } from "effect";

import type { NodeRuntimeError } from "./errors.js";
import {
  MAX_NODE_API_CONTROL_PAYLOAD_BYTES,
  nodeApiObservationByteAdmissionError,
} from "./node-api-observation-write.js";

const CLOSE_OUTCOMES = [
  "admitted",
  "continued",
  "frame_too_large",
  "saturated",
  "transport_failed",
] as const;
type CloseOutcome = (typeof CLOSE_OUTCOMES)[number];
type CloseSample = {
  bufferedBytes?: number;
  frameBytes?: number;
  outcome: CloseOutcome;
};
type CloseRequest = {
  readonly close: () => void;
  readonly code?: number;
  readonly reason?: Buffer | string;
};
type CloseSocket = Pick<
  NodeWS.WebSocket,
  "bufferedAmount" | "readyState" | "terminate"
>;

const failureOutcome = (error: NodeRuntimeError): CloseOutcome => {
  if (error.code === "frame_too_large") return "frame_too_large";
  return error.code === "saturated" ? "saturated" : "transport_failed";
};

// ws calls close itself for peer replies and protocol failures. This synchronous
// boundary must run before native enqueue, without a fiber or a second writer.
export const closeNodeApiObservationSocket = (
  socket: CloseSocket,
  request: CloseRequest,
): CloseSample => {
  const sample: CloseSample = { outcome: "transport_failed" };
  try {
    if (socket.readyState !== NodeWS.WebSocket.OPEN) {
      request.close();
      return { outcome: "continued" };
    }
    sample.frameBytes =
      request.code === undefined
        ? 0
        : 2 + Buffer.byteLength(request.reason ?? "", "utf8");
    sample.bufferedBytes = socket.bufferedAmount;
    const error = nodeApiObservationByteAdmissionError(
      { bufferedBytes: sample.bufferedBytes, frameBytes: sample.frameBytes },
      MAX_NODE_API_CONTROL_PAYLOAD_BYTES,
    );
    if (error === undefined) {
      request.close();
      return { ...sample, outcome: "admitted" };
    }
    sample.outcome = failureOutcome(error);
  } catch {
    sample.outcome = "transport_failed";
  }
  socket.terminate();
  return sample;
};

// The supported constructor hook covers even close frames in upgrade-head data.
// Effect owns the registry; native callbacks update it without spawning work.
export const makeNodeApiObservationWebSocket: Effect.Effect<
  typeof NodeWS.WebSocket
> = Effect.gen(function* () {
  const context = yield* Effect.context();
  const outcomes = Metric.frequency(
    "maia_node_observation_close_admission_total",
    { preregisteredWords: CLOSE_OUTCOMES },
  );
  const bytes = Metric.histogram("maia_node_observation_close_payload_bytes", {
    boundaries: [0, 2, MAX_NODE_API_CONTROL_PAYLOAD_BYTES],
  });
  return class extends NodeWS.WebSocket {
    override close(code?: number, reason?: Buffer | string): void {
      const sample = closeNodeApiObservationSocket(this, {
        close: () => {
          super.close(code, reason);
        },
        code,
        reason,
      });
      outcomes.updateUnsafe(sample.outcome, context);
      if (sample.frameBytes !== undefined)
        bytes.updateUnsafe(sample.frameBytes, context);
    }
  };
});
