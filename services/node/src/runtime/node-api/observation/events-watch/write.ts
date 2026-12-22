import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_OBSERVATION_QUEUE_BYTES,
} from "@maiaos/protocol";
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Metric,
  Option,
  Result,
} from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

/** The socket owner's signal to interrupt writers before its policy close. */
export class PairingRevocation extends Context.Service<
  PairingRevocation,
  Deferred.Deferred<boolean>
>()("@maiaos/node/observation/PairingRevocation") {}

const WRITE_DEADLINE = "5 seconds";
// Uncompressed server frames need no mask and at most ten header bytes.
const SERVER_FRAME_OVERHEAD_BYTES = 10;
// RFC 6455 control frames have a 125-byte payload ceiling.
export const MAX_NODE_API_CONTROL_PAYLOAD_BYTES = 125;
const WRITE_OUTCOMES = [
  "completed",
  "defect",
  "frame_too_large",
  "interrupted",
  "saturated",
  "transport_failed",
] as const;
type WriteOutcome = (typeof WRITE_OUTCOMES)[number];

type WriteSample = {
  bufferedBytes?: number;
  readonly frameBytes: number;
};

const validBufferedBytes = (bytes: number | undefined): bytes is number =>
  bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0;

export const nodeApiObservationByteAdmissionError = (
  sample: WriteSample,
  maxFrameBytes: number,
): NodeRuntimeError | undefined => {
  if (sample.frameBytes > maxFrameBytes) {
    return makeNodeRuntimeError(
      "frame_too_large",
      "The Node API observation frame exceeds its size limit.",
    );
  }
  const buffered = sample.bufferedBytes;
  if (!validBufferedBytes(buffered)) {
    return makeNodeRuntimeError(
      "transport_failed",
      "The Node API observation byte accounting is invalid.",
    );
  }
  if (
    sample.frameBytes + SERVER_FRAME_OVERHEAD_BYTES >
    NODE_API_OBSERVATION_QUEUE_BYTES - buffered
  ) {
    return makeNodeRuntimeError(
      "saturated",
      "The Node API observation write exceeds its byte budget.",
      true,
    );
  }
  return;
};

const writeOutcome = (
  exit: Exit.Exit<void, NodeRuntimeError>,
): WriteOutcome => {
  if (Exit.isSuccess(exit)) return "completed";
  if (Cause.hasInterrupts(exit.cause)) return "interrupted";
  const failure = Cause.findError(exit.cause);
  if (Result.isFailure(failure)) return "defect";
  const code = failure.success.code;
  return code === "saturated" || code === "frame_too_large"
    ? code
    : "transport_failed";
};

const recordWriteBytes = (sample: WriteSample) =>
  Effect.gen(function* () {
    yield* Metric.update(
      Metric.histogram("maia_node_observation_write_frame_bytes", {
        boundaries: [
          1024,
          16_384,
          65_536,
          MAX_NODE_API_OBSERVATION_FRAME_BYTES,
        ],
      }),
      sample.frameBytes,
    );
    if (validBufferedBytes(sample.bufferedBytes)) {
      yield* Metric.update(
        Metric.histogram("maia_node_observation_write_buffered_bytes", {
          boundaries: [
            0,
            65_536,
            MAX_NODE_API_OBSERVATION_FRAME_BYTES,
            NODE_API_OBSERVATION_QUEUE_BYTES,
          ],
        }),
        sample.bufferedBytes,
      );
    }
  });

const recordWrite = Effect.fn("NodeApiObservation.recordWrite")(function* (
  sample: WriteSample,
  outcome: WriteOutcome,
  started: bigint,
) {
  const elapsed =
    Number((yield* Clock.monotonicTimeNanos) - started) / 1_000_000;
  // Create descriptors within the current Effect metric registry.
  yield* Metric.update(
    Metric.frequency("maia_node_observation_write_outcomes_total", {
      preregisteredWords: WRITE_OUTCOMES,
    }),
    outcome,
  );
  yield* Metric.update(
    Metric.histogram("maia_node_observation_write_duration_ms", {
      boundaries: [1, 10, 100, 1000, 5000],
    }),
    elapsed,
  );
  yield* recordWriteBytes(sample);
  if (outcome !== "completed")
    yield* Effect.logWarning(
      "maia.node.observation_write_failed",
      new Map<string, unknown>([
        ["elapsedMs", elapsed],
        ["frameBytes", sample.frameBytes],
        ["outcome", outcome],
      ]),
    );
});

// ws forwards Node Writable completion, which may pass null on success.
type WriteCallback = (error?: Error | null) => void;
type WriteResume = (effect: Effect.Effect<void, NodeRuntimeError>) => void;

// The browser-compatible Effect Socket writer does not await Node ws callbacks.
// Keep that native completion boundary here; completion is not a peer receipt.
export type NodeApiObservationWriteSocket = {
  readonly bufferedAmount: number;
  readonly off: (event: "close" | "error", listener: WriteCallback) => unknown;
  readonly once: (event: "close" | "error", listener: WriteCallback) => unknown;
  readonly readyState: number;
  readonly send: (text: string, callback: WriteCallback) => void;
  readonly terminate: () => void;
};

type ObservationSocket = Omit<NodeApiObservationWriteSocket, "send">;
export type NodeApiObservationControlSocket = ObservationSocket & {
  readonly ping: (
    data: Uint8Array,
    mask: boolean,
    callback: WriteCallback,
  ) => void;
  readonly pong: (
    data: Uint8Array,
    mask: boolean,
    callback: WriteCallback,
  ) => void;
};

type FrameWrite = {
  readonly frameBytes: number;
  readonly maxFrameBytes: number;
  readonly send: (callback: WriteCallback) => void;
};

class ObservationWrite {
  constructor(
    private readonly socket: ObservationSocket,
    private readonly resume: WriteResume,
  ) {}

  readonly onClose = (): void => {
    this.finish(
      Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Node API observation connection closed during a write.",
          true,
        ),
      ),
    );
  };

  readonly onError = (error?: Error | null): void => {
    this.finish(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API observation frame could not be sent.",
        ),
      ),
    );
  };

  readonly onComplete: WriteCallback = (error): void => {
    if (error === undefined || error === null) this.finish(Effect.void);
    else this.onError(error);
  };

  register(frame: FrameWrite, sample: WriteSample): Effect.Effect<void> {
    if (this.socket.readyState === NodeWS.WebSocket.OPEN) {
      sample.bufferedBytes = this.socket.bufferedAmount;
      const rejected = nodeApiObservationByteAdmissionError(
        sample,
        frame.maxFrameBytes,
      );
      if (rejected !== undefined) {
        this.resume(Effect.fail(rejected));
        return Effect.void;
      }
      this.socket.once("close", this.onClose);
      this.socket.once("error", this.onError);
      try {
        frame.send(this.onComplete);
      } catch (error) {
        this.onError(error instanceof Error ? error : undefined);
      }
    } else {
      this.onClose();
    }
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private cleanup(): void {
    this.socket.off("close", this.onClose);
    this.socket.off("error", this.onError);
  }

  private finish(result: Effect.Effect<void, NodeRuntimeError>): void {
    this.cleanup();
    this.resume(result);
  }
}

const writeTimeout = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "saturated",
      "The Node API observation write deadline expired.",
      true,
    ),
  );

const writeFrame = Effect.fn("NodeApiObservation.writeFrame")(function* (
  socket: ObservationSocket,
  frame: FrameWrite,
): Effect.fn.Return<void, NodeRuntimeError> {
  const started = yield* Clock.monotonicTimeNanos;
  const sample: WriteSample = { frameBytes: frame.frameBytes };
  yield* Effect.callback((resume: WriteResume) =>
    new ObservationWrite(socket, resume).register(frame, sample),
  ).pipe(
    Effect.timeoutOrElse({ duration: WRITE_DEADLINE, orElse: writeTimeout }),
    Effect.onExit((exit) =>
      Effect.gen(function* () {
        if (Exit.isFailure(exit)) {
          const signal = yield* Effect.serviceOption(PairingRevocation);
          // On revocation, ws queues the bounded close behind any frame already
          // submitted. Other failures and cancellations still abort the socket.
          const policyClose =
            Cause.hasInterruptsOnly(exit.cause) &&
            Option.isSome(signal) &&
            (yield* Deferred.isDone(signal.value));
          if (!policyClose) socket.terminate();
        }
        yield* recordWrite(sample, writeOutcome(exit), started);
      }),
    ),
  );
});

export const writeNodeApiObservationText = Effect.fn(
  "NodeApiObservation.writeText",
)((socket: NodeApiObservationWriteSocket, text: string) =>
  writeFrame(socket, {
    frameBytes: Buffer.byteLength(text, "utf8"),
    maxFrameBytes: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
    send: (complete) => {
      socket.send(text, complete);
    },
  }),
);

export const writeNodeApiObservationControl = Effect.fn(
  "NodeApiObservation.writeControl",
)(
  (
    socket: NodeApiObservationControlSocket,
    frame: { readonly kind: "ping" | "pong"; readonly payload: Uint8Array },
  ) =>
    writeFrame(socket, {
      frameBytes: frame.payload.byteLength,
      maxFrameBytes: MAX_NODE_API_CONTROL_PAYLOAD_BYTES,
      send: (complete) => {
        socket[frame.kind](frame.payload, false, complete);
      },
    }),
);
