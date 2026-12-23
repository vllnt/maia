import type { Duration, Effect } from "effect";

export type TelemetryWriter = (lines: readonly string[]) => Effect.Effect<void>;

export type TelemetryLayerOptions = {
  readonly component: string;
  readonly finalWrite?: TelemetryWriter;
  readonly flushWindow?: Duration.Input;
  readonly maxBufferBytes?: number;
  readonly maxBufferRecords?: number;
  readonly metricWindow?: Duration.Input;
  readonly sinkTimeout?: Duration.Input;
  readonly write: TelemetryWriter;
};
