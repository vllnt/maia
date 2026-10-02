import { Cause, Effect, MutableRef, Queue, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import { processResourcePolicy } from "../contract/index.js";

type OutputKind = "stderr" | "stdout";
type OutputQueue = Queue.Queue<Uint8Array, Cause.Done | NodeRuntimeError>;

type PendingOutput = {
  bytes: number;
  chunks: number;
};

export type NativeProcessHostOutput = {
  readonly end: Effect.Effect<void>;
  readonly endSerialized: () => void;
  readonly fail: (error: NodeRuntimeError) => Effect.Effect<void>;
  readonly failSerialized: (error: NodeRuntimeError) => void;
  readonly offer: (
    kind: OutputKind,
    chunk: Uint8Array,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly offerSerialized: (kind: OutputKind, chunk: Uint8Array) => void;
  readonly standardError: Stream.Stream<Uint8Array, NodeRuntimeError>;
  readonly standardOutput: Stream.Stream<Uint8Array, NodeRuntimeError>;
};

const saturationError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "saturated",
    "The Maia native process-host output buffer is saturated.",
  );

const closedError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The Maia native process-host output stream is closed.",
  );

const reserveOutput = (
  pending: MutableRef.MutableRef<PendingOutput>,
  bytes: number,
  maximumBytes: number,
): boolean => {
  const current = pending.current;
  const bytes_ = current.bytes + bytes;
  const chunks = current.chunks + 1;
  if (
    bytes_ > maximumBytes ||
    chunks > processResourcePolicy.maximumPendingOutputChunks
  ) {
    return false;
  }
  current.bytes = bytes_;
  current.chunks = chunks;
  return true;
};

const releaseOutput = (
  pending: MutableRef.MutableRef<PendingOutput>,
  bytes: number,
): Effect.Effect<void> =>
  Effect.sync(() => {
    const current = pending.current;
    current.bytes = Math.max(0, current.bytes - bytes);
    current.chunks = Math.max(0, current.chunks - 1);
  });

const outputStream = (
  queue: OutputQueue,
  pending: MutableRef.MutableRef<PendingOutput>,
): Stream.Stream<Uint8Array, NodeRuntimeError> =>
  Stream.fromQueue(queue).pipe(
    Stream.mapEffect((chunk) =>
      releaseOutput(pending, chunk.byteLength).pipe(Effect.as(chunk)),
    ),
  );

type OutputOfferInput = {
  readonly chunk: Uint8Array;
  readonly maximumBytes: number;
  readonly pending: MutableRef.MutableRef<PendingOutput>;
  readonly queue: OutputQueue;
};

const offerOutputSerialized = (input: OutputOfferInput): void => {
  const copied = Buffer.from(input.chunk);
  if (!reserveOutput(input.pending, copied.byteLength, input.maximumBytes)) {
    throw saturationError();
  }
  if (Queue.offerUnsafe(input.queue, copied)) return;
  const current = input.pending.current;
  current.bytes = Math.max(0, current.bytes - copied.byteLength);
  current.chunks = Math.max(0, current.chunks - 1);
  throw closedError();
};

const offerOutput = Effect.fn("NativeProcessHostOutput.offer")(function* (
  input: OutputOfferInput,
): Effect.fn.Return<void, NodeRuntimeError> {
  const copied = Buffer.from(input.chunk);
  const reserved = reserveOutput(
    input.pending,
    copied.byteLength,
    input.maximumBytes,
  );
  if (!reserved) return yield* Effect.fail(saturationError());
  const offered = yield* Queue.offer(input.queue, copied).pipe(
    Effect.timeoutOrElse({
      duration: processResourcePolicy.streamOfferDeadline,
      orElse: () => Effect.fail(saturationError()),
    }),
    Effect.onExit((exit) =>
      exit._tag === "Failure"
        ? releaseOutput(input.pending, copied.byteLength)
        : Effect.void,
    ),
  );
  if (!offered) {
    yield* releaseOutput(input.pending, copied.byteLength);
    return yield* Effect.fail(closedError());
  }
});

const makeOutputQueues = () =>
  Effect.all({
    standardError: Queue.bounded<Uint8Array, Cause.Done | NodeRuntimeError>(
      processResourcePolicy.maximumPendingOutputChunks,
    ),
    standardOutput: Queue.bounded<Uint8Array, Cause.Done | NodeRuntimeError>(
      processResourcePolicy.maximumPendingOutputChunks,
    ),
  });

const outputQueueControls = (
  standardError: OutputQueue,
  standardOutput: OutputQueue,
) => ({
  end: Effect.all([Queue.end(standardError), Queue.end(standardOutput)], {
    discard: true,
  }),
  endSerialized: () => {
    Queue.endUnsafe(standardError);
    Queue.endUnsafe(standardOutput);
  },
  fail: (error: NodeRuntimeError) =>
    Effect.all(
      [Queue.fail(standardError, error), Queue.fail(standardOutput, error)],
      { discard: true },
    ),
  failSerialized: (error: NodeRuntimeError) => {
    Queue.failCauseUnsafe(standardError, Cause.fail(error));
    Queue.failCauseUnsafe(standardOutput, Cause.fail(error));
  },
});

export const makeNativeProcessHostOutput = Effect.fn(
  "NativeProcessHostOutput.make",
)(function* (maximumBytes: number): Effect.fn.Return<NativeProcessHostOutput> {
  const pending = MutableRef.make<PendingOutput>({ bytes: 0, chunks: 0 });
  const { standardError, standardOutput } = yield* makeOutputQueues();
  const queueFor = (kind: OutputKind): OutputQueue =>
    kind === "stdout" ? standardOutput : standardError;
  return {
    ...outputQueueControls(standardError, standardOutput),
    offer: (kind, chunk) =>
      offerOutput({
        chunk,
        maximumBytes,
        pending,
        queue: queueFor(kind),
      }),
    offerSerialized: (kind, chunk) => {
      offerOutputSerialized({
        chunk,
        maximumBytes,
        pending,
        queue: queueFor(kind),
      });
    },
    standardError: outputStream(standardError, pending),
    standardOutput: outputStream(standardOutput, pending),
  };
});
