import { Effect, Queue } from "effect";

import {
  DEFAULT_SINK_TIMEOUT,
  MAX_BUFFER_BYTES,
  MAX_BUFFER_RECORDS,
  textEncoder,
} from "./limits.js";
import type { TelemetryLayerOptions } from "./options.js";

const boundedInteger = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Math.floor(value)));

export type BufferedSink = {
  readonly offer: (line: string) => void;
};

export type BufferState = {
  bufferedBytes: number;
  droppedBytes: number;
  droppedRecords: number;
};

type BufferLimits = {
  readonly maxBytes: number;
  readonly maxRecords: number;
};

export type DeliveryPriority = "final" | "normal";

/**
 * A normal flush waits for its write, so each signal keeps one batch in
 * flight and a slow sink holds records in the bounded queue. Abandoning the
 * write at a deadline let every flush window hand the sink one more batch,
 * past the slots a file writer keeps per signal, and dropped whole batches
 * (OBS-SHUT-1). Final delivery keeps the deadline so a scope always closes.
 */
export const safeWrite = (
  options: TelemetryLayerOptions,
  lines: readonly string[],
  priority: DeliveryPriority,
) => {
  const write = Effect.suspend(() =>
    priority === "final" && options.finalWrite !== undefined
      ? options.finalWrite(lines)
      : options.write(lines),
  ).pipe(Effect.withTracerEnabled(false), Effect.interruptible);
  return (
    priority === "final"
      ? write.pipe(Effect.timeout(options.sinkTimeout ?? DEFAULT_SINK_TIMEOUT))
      : write
  ).pipe(Effect.ignoreCause);
};

export const resolveBufferLimits = (
  options: TelemetryLayerOptions,
): BufferLimits => ({
  maxBytes: boundedInteger(
    options.maxBufferBytes ?? MAX_BUFFER_BYTES,
    1024,
    MAX_BUFFER_BYTES,
  ),
  maxRecords: boundedInteger(
    options.maxBufferRecords ?? MAX_BUFFER_RECORDS,
    1,
    MAX_BUFFER_RECORDS,
  ),
});

export type BufferRuntime = {
  readonly limits: BufferLimits;
  readonly options: TelemetryLayerOptions;
  readonly queue: Queue.Queue<string>;
  readonly state: BufferState;
};

export const takeAvailable = Effect.fnUntraced(function* (
  queue: Queue.Queue<string>,
  maximum: number,
) {
  const available = yield* Queue.size(queue);
  return available === 0
    ? []
    : yield* Queue.takeBetween(queue, 1, Math.min(available, maximum));
});

export const makeBufferOffer =
  (
    queue: Queue.Queue<string>,
    state: BufferState,
    limits: BufferLimits,
  ): BufferedSink["offer"] =>
  (line) => {
    const bytes = textEncoder.encode(line).byteLength;
    if (
      state.bufferedBytes + bytes > limits.maxBytes ||
      !Queue.offerUnsafe(queue, line)
    ) {
      state.droppedBytes += bytes;
      state.droppedRecords += 1;
      return;
    }
    state.bufferedBytes += bytes;
  };
