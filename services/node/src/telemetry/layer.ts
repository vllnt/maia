import {
  DateTime,
  Effect,
  Layer,
  Logger,
  Metric,
  Queue,
  type Scope,
  Tracer,
} from "effect";

import {
  type BufferedSink,
  type BufferRuntime,
  type BufferState,
  DEFAULT_FLUSH_WINDOW,
  DEFAULT_METRIC_WINDOW,
  type DeliveryPriority,
  formatLogSpans,
  makeBufferOffer,
  makeSanitizationBudget,
  MAX_OBJECT_ENTRIES,
  MAX_RECORD_BYTES,
  metricSnapshotRecord,
  RECORD_TYPES,
  RecordingSpan,
  resolveBufferLimits,
  safeWrite,
  sanitize,
  SCHEMA_VERSION,
  takeAvailable,
  type TelemetryLayerOptions,
  textEncoder,
  truncate,
} from "./layer/index.js";
export {
  type TelemetryLayerOptions,
  type TelemetryWriter,
} from "./layer/index.js";
export { combineTelemetryWriters, logRecordsOnly } from "./layer/index.js";

const overflowRecord = (value: ReadonlyMap<string, unknown>): string => {
  const component = value.get("component");
  const recordType = value.get("recordType");
  return JSON.stringify({
    component: typeof component === "string" ? truncate(component) : "unknown",
    recordType:
      typeof recordType === "string" && RECORD_TYPES.has(recordType)
        ? recordType
        : "internal-error",
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
    truncated: true,
  });
};

const internalErrorRecord = (message: string): string =>
  JSON.stringify({
    component: "telemetry",
    message,
    recordType: "internal-error",
    schemaVersion: SCHEMA_VERSION,
    timestamp: new Date().toISOString(),
  });

const stringifyRecord = (value: ReadonlyMap<string, unknown>): string => {
  try {
    const encoded = JSON.stringify(
      sanitize(value, 0, makeSanitizationBudget()),
    );
    return textEncoder.encode(encoded).byteLength <= MAX_RECORD_BYTES
      ? encoded
      : overflowRecord(value);
  } catch {
    return internalErrorRecord("Observability record encoding failed.");
  }
};

const dropRecord = Effect.fnUntraced(function* (
  options: TelemetryLayerOptions,
  state: BufferState,
) {
  return stringifyRecord(
    new Map<string, unknown>([
      [
        "annotations",
        new Map<string, unknown>([
          ["droppedBytes", state.droppedBytes],
          ["droppedRecords", state.droppedRecords],
        ]),
      ],
      ["component", options.component],
      ["level", "WARN"],
      ["message", "maia.telemetry.buffer_saturated"],
      ["recordType", "log"],
      ["schemaVersion", SCHEMA_VERSION],
      ["timestamp", DateTime.formatIso(yield* DateTime.now)],
    ]),
  );
});

const makeBufferFlush = (runtime: BufferRuntime) =>
  Effect.fnUntraced(function* (priority: DeliveryPriority) {
    const { limits, options, queue, state } = runtime;
    const lines = yield* takeAvailable(queue, limits.maxRecords);
    const consumedBytes = lines.reduce(
      (total, line) => total + textEncoder.encode(line).byteLength,
      0,
    );
    state.bufferedBytes = Math.max(0, state.bufferedBytes - consumedBytes);
    const dropped = {
      bufferedBytes: state.bufferedBytes,
      droppedBytes: state.droppedBytes,
      droppedRecords: state.droppedRecords,
    };
    state.droppedBytes = 0;
    state.droppedRecords = 0;
    if (dropped.droppedRecords > 0) {
      lines.push(yield* dropRecord(options, dropped));
    }
    if (lines.length > 0) yield* safeWrite(options, lines, priority);
  });

const makeBufferedSink = Effect.fn("Telemetry.makeBufferedSink")(function* (
  options: TelemetryLayerOptions,
): Effect.fn.Return<BufferedSink, never, Scope.Scope> {
  const limits = resolveBufferLimits(options);
  const queue = yield* Queue.dropping<string>(limits.maxRecords);
  const state: BufferState = {
    bufferedBytes: 0,
    droppedBytes: 0,
    droppedRecords: 0,
  };
  const flush = makeBufferFlush({ limits, options, queue, state });
  yield* Effect.addFinalizer(() => flush("final"));
  yield* Effect.sleep(options.flushWindow ?? DEFAULT_FLUSH_WINDOW).pipe(
    Effect.andThen(flush("normal")),
    Effect.forever,
    Effect.forkScoped,
  );

  return {
    offer: makeBufferOffer(queue, state, limits),
  };
});

const formatLogRecord = (component: string, record: Logger.Options<unknown>) =>
  stringifyRecord(
    new Map<string, unknown>([
      [
        "cause",
        record.cause.reasons.length > 0 ? "[CAUSE_PRESENT]" : undefined,
      ],
      ["component", component],
      ["fiberId", `#${String(record.fiber.id)}`],
      ["level", record.logLevel.toUpperCase()],
      ["message", record.message],
      ["recordType", "log"],
      ["schemaVersion", SCHEMA_VERSION],
      ["spans", formatLogSpans(record)],
      ["timestamp", record.date.toISOString()],
    ]),
  );

const makeLogLayer = (options: TelemetryLayerOptions) => {
  const logger = Effect.gen(function* () {
    const sink = yield* makeBufferedSink(options);
    return Logger.make((record) => {
      sink.offer(formatLogRecord(options.component, record));
    });
  });

  return Logger.layer([logger]);
};

const makeTraceLayer = (options: TelemetryLayerOptions) =>
  Layer.effect(
    Tracer.Tracer,
    Effect.gen(function* () {
      const sink = yield* makeBufferedSink(options);

      return Tracer.make({
        span: (spanOptions) =>
          new RecordingSpan(spanOptions, options.component, (record) => {
            sink.offer(stringifyRecord(record));
          }),
      });
    }),
  );

const metricRecord = (
  component: string,
  snapshot: Metric.Metric.Snapshot,
  timestamp: string,
) =>
  stringifyRecord(
    new Map<string, unknown>([
      ["component", component],
      ["metrics", [metricSnapshotRecord(snapshot)]],
      ["recordType", "metric-snapshot"],
      ["schemaVersion", SCHEMA_VERSION],
      ["timestamp", timestamp],
    ]),
  );

const metricRecords = (
  component: string,
  snapshots: readonly Metric.Metric.Snapshot[],
  timestamp: string,
): readonly string[] => {
  const records = snapshots
    .slice(0, MAX_OBJECT_ENTRIES)
    .map((snapshot) => metricRecord(component, snapshot, timestamp));
  return snapshots.length > MAX_OBJECT_ENTRIES
    ? [
        ...records,
        internalErrorRecord(
          "Metric snapshot export exceeded the bounded registry capacity.",
        ),
      ]
    : records;
};

const makeMetricLayer = (options: TelemetryLayerOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const flush = Effect.fnUntraced(function* (priority: DeliveryPriority) {
        const snapshots = yield* Metric.snapshot;
        if (snapshots.length > 0) {
          const timestamp = DateTime.formatIso(yield* DateTime.now);
          yield* safeWrite(
            options,
            metricRecords(options.component, snapshots, timestamp),
            priority,
          );
        }
      });
      yield* Effect.addFinalizer(() => flush("final"));
      yield* Effect.sleep(options.metricWindow ?? DEFAULT_METRIC_WINDOW).pipe(
        Effect.andThen(flush("normal")),
        Effect.forever,
        Effect.forkScoped,
      );
    }),
  );

export const makeTelemetryLayer = (options: TelemetryLayerOptions) =>
  Layer.mergeAll(
    makeLogLayer(options),
    makeTraceLayer(options),
    makeMetricLayer(options),
  ).pipe(
    Layer.provideMerge(Layer.sync(Metric.MetricRegistry, () => new Map())),
    Layer.withSpan(`maia.${options.component}.observability`),
  );
