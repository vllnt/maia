import {
  Cause,
  DateTime,
  type Duration,
  Effect,
  Exit,
  Layer,
  Logger,
  Metric,
  Option,
  Queue,
  References,
  Schema,
  type Scope,
  Tracer,
} from "effect";

const DEFAULT_FLUSH_WINDOW = "50 millis";
const DEFAULT_METRIC_WINDOW = "5 seconds";
const DEFAULT_SINK_TIMEOUT = "1 second";
const MAX_ARRAY_ITEMS = 64;
const MAX_BUFFER_BYTES = 1024 * 1024;
/**
 * The byte bound caps memory; this caps records per flush window. One coding
 * Session create emits about 120 spans, and a burst of parallel creates
 * overflowed 256 records.
 */
const MAX_BUFFER_RECORDS = 1024;
const MAX_OBJECT_ENTRIES = 64;
const MAX_RECORD_BYTES = 64 * 1024;
const MAX_STRING_LENGTH = 4096;
const MAX_TOTAL_STRING_CHARACTERS = 64 * 1024;
const MAX_TOTAL_VALUES = 512;
const MAX_VALUE_DEPTH = 7;
const SCHEMA_VERSION = "maia.observability/v1alpha1";
const RECORD_TYPES = new Set([
  "internal-error",
  "log",
  "metric-snapshot",
  "trace",
]);
const textEncoder = new TextEncoder();
const SENSITIVE_KEY =
  /(?:api[-_]?key|authorization|bearer|client[-_]?secret|cookie|credential|password|private[-_]?key|secret|token)/iu;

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

const truncate = (value: string): string =>
  value.length > MAX_STRING_LENGTH
    ? `${value.slice(0, MAX_STRING_LENGTH)}…`
    : value;

type SanitizationBudget = {
  remainingCharacters: number;
  remainingValues: number;
  truncations: number;
};

const makeSanitizationBudget = (): SanitizationBudget => ({
  remainingCharacters: MAX_TOTAL_STRING_CHARACTERS,
  remainingValues: MAX_TOTAL_VALUES,
  truncations: 0,
});

const sanitizeString = (value: string, budget: SanitizationBudget): string => {
  if (budget.remainingCharacters === 0) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  const maximum = Math.min(
    value.length,
    MAX_STRING_LENGTH,
    budget.remainingCharacters,
  );
  budget.remainingCharacters -= maximum;
  if (maximum === value.length) return value;
  budget.truncations += 1;
  return `${value.slice(0, Math.max(0, maximum - 1))}…`;
};

const sanitizeEntries = (
  entries: readonly (readonly [string, unknown])[],
  depth: number,
  budget: SanitizationBudget,
): Record<string, unknown> =>
  Object.fromEntries(
    entries.slice(0, MAX_OBJECT_ENTRIES).map(([key, value]) => {
      const safeKey = sanitizeString(key, budget);
      if (key === "[NON_STRING_KEY]") budget.truncations += 1;
      if (SENSITIVE_KEY.test(key)) budget.truncations += 1;
      return [
        safeKey,
        key.length > MAX_STRING_LENGTH || SENSITIVE_KEY.test(key)
          ? "[REDACTED]"
          : sanitize(value, depth + 1, budget),
      ];
    }),
  );

const takeIterator = <TValue>(
  iterator: Iterator<TValue>,
  remaining: number,
  values: readonly TValue[] = [],
): readonly TValue[] => {
  if (remaining === 0) return values;
  const next = iterator.next();
  return next.done
    ? values
    : takeIterator(iterator, remaining - 1, [...values, next.value]);
};

const boundedMapEntries = (
  value: Map<unknown, unknown>,
): readonly (readonly [string, unknown])[] =>
  takeIterator(Map.prototype.entries.call(value), MAX_OBJECT_ENTRIES + 1).map(
    ([key, entryValue]) => [
      typeof key === "string" ? key : "[NON_STRING_KEY]",
      entryValue,
    ],
  );

const isScalar = (
  value: unknown,
): value is bigint | boolean | null | number | string | undefined =>
  value === undefined ||
  value === null ||
  typeof value === "bigint" ||
  typeof value === "boolean" ||
  typeof value === "number" ||
  typeof value === "string";

const sanitizeScalar = (
  value: bigint | boolean | null | number | string | undefined,
  budget: SanitizationBudget,
): boolean | null | number | string | undefined => {
  if (typeof value === "string") return sanitizeString(value, budget);
  return typeof value === "bigint" ? value.toString() : value;
};

const sanitizeCollection = (
  value: Map<unknown, unknown> | readonly unknown[],
  depth: number,
  budget: SanitizationBudget,
): unknown => {
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) budget.truncations += 1;
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((entry) => sanitize(entry, depth + 1, budget));
  }
  const entries = boundedMapEntries(value as Map<unknown, unknown>);
  if (entries.length > MAX_OBJECT_ENTRIES) budget.truncations += 1;
  return sanitizeEntries(entries, depth, budget);
};

const sanitize = (
  value: unknown,
  depth: number,
  budget: SanitizationBudget,
): unknown => {
  if (budget.remainingValues === 0) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  budget.remainingValues -= 1;
  if (depth >= MAX_VALUE_DEPTH) {
    budget.truncations += 1;
    return "[TRUNCATED]";
  }
  if (isScalar(value)) return sanitizeScalar(value, budget);
  if (Array.isArray(value) || value instanceof Map)
    return sanitizeCollection(value, depth, budget);
  if (typeof value === "object") {
    budget.truncations += 1;
    return "[UNSTRUCTURED_OBJECT]";
  }
  budget.truncations += 1;
  return typeof value === "function" ? "[FUNCTION]" : "[SYMBOL]";
};

const retainSanitizedValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(retainSanitizedValue);
  if (value !== null && typeof value === "object") {
    return new Map(
      Object.entries(value).map(([key, entry]) => [
        key,
        retainSanitizedValue(entry),
      ]),
    );
  }
  return value;
};

const sanitizeSpanValue = (
  value: unknown,
  budget: SanitizationBudget,
): { readonly normalized: boolean; readonly value: unknown } => {
  const truncations = budget.truncations;
  try {
    const sanitized = sanitize(value, 0, budget);
    return {
      normalized: budget.truncations > truncations,
      value: retainSanitizedValue(sanitized),
    };
  } catch {
    budget.truncations += 1;
    return { normalized: true, value: "[TRUNCATED]" };
  }
};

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

const boundedInteger = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, Math.floor(value)));

type BufferedSink = {
  readonly offer: (line: string) => void;
};

type BufferState = {
  bufferedBytes: number;
  droppedBytes: number;
  droppedRecords: number;
};

type BufferLimits = {
  readonly maxBytes: number;
  readonly maxRecords: number;
};

type DeliveryPriority = "final" | "normal";

/**
 * A normal flush waits for its write, so each signal keeps one batch in
 * flight and a slow sink holds records in the bounded queue. Abandoning the
 * write at a deadline let every flush window hand the sink one more batch,
 * past the slots a file writer keeps per signal, and dropped whole batches
 * (OBS-SHUT-1). Final delivery keeps the deadline so a scope always closes.
 */
const safeWrite = (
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

const resolveBufferLimits = (options: TelemetryLayerOptions): BufferLimits => ({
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

type BufferRuntime = {
  readonly limits: BufferLimits;
  readonly options: TelemetryLayerOptions;
  readonly queue: Queue.Queue<string>;
  readonly state: BufferState;
};

const takeAvailable = Effect.fnUntraced(function* (
  queue: Queue.Queue<string>,
  maximum: number,
) {
  const available = yield* Queue.size(queue);
  return available === 0
    ? []
    : yield* Queue.takeBetween(queue, 1, Math.min(available, maximum));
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

const makeBufferOffer =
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

const formatTimestamp = (nanoseconds: bigint): string =>
  DateTime.formatIso(DateTime.makeUnsafe(Number(nanoseconds / 1_000_000n)));

const formatLogSpans = (record: Logger.Options<unknown>) => {
  const now = record.date.getTime();
  return record.fiber
    .getRef(References.CurrentLogSpans)
    .slice(0, MAX_ARRAY_ITEMS)
    .map(
      ([label, startedAt]) =>
        new Map<string, unknown>([
          ["durationMs", now - startedAt],
          ["label", label],
        ]),
    );
};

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

type TraceRecordInput = {
  readonly component: string;
  readonly endTime: bigint;
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly span: RecordingSpan;
};

/** An interruption alone, such as a graceful shutdown, is not a failure. */
const spanOutcome = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return "success";
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

const traceRecord = (input: TraceRecordInput) =>
  new Map<string, unknown>([
    ["attributes", input.span.attributes],
    ["component", input.component],
    ["droppedAttributes", input.span.droppedAttributes],
    ["droppedEvents", input.span.droppedEvents],
    ["droppedLinks", input.span.droppedLinks],
    ["durationMs", Number(input.endTime - input.span.startTime) / 1_000_000],
    [
      "events",
      input.span.recordedEvents.map(
        ([name, startTime, attributes]) =>
          new Map<string, unknown>([
            ["attributes", attributes],
            ["name", name],
            ["offsetMs", Number(startTime - input.span.startTime) / 1_000_000],
          ]),
      ),
    ],
    ["kind", input.span.kind],
    ["name", input.span.name],
    ["outcome", spanOutcome(input.exit)],
    ["parentSpanId", Option.getOrUndefined(input.span.parent)?.spanId],
    ["recordType", "trace"],
    ["schemaVersion", SCHEMA_VERSION],
    ["spanId", input.span.spanId],
    ["timestamp", formatTimestamp(input.endTime)],
    ["traceId", input.span.traceId],
  ]);

class RecordingSpan extends Tracer.NativeSpan {
  readonly #budget = makeSanitizationBudget();
  readonly #onEnd: (line: string) => void;
  readonly #component: string;
  #droppedAttributes = 0;
  #droppedEvents = 0;
  #droppedLinks = 0;
  readonly #recordedEvents: (readonly [
    name: string,
    startTime: bigint,
    attributes: unknown,
  ])[] = [];

  constructor(
    options: ConstructorParameters<typeof Tracer.NativeSpan>[0],
    component: string,
    onEnd: (line: string) => void,
  ) {
    super({ ...options, links: [], name: truncate(options.name) });
    this.#component = component;
    this.#onEnd = onEnd;
    this.#droppedLinks = options.links.length;
  }

  get droppedAttributes(): number {
    return this.#droppedAttributes;
  }

  get droppedEvents(): number {
    return this.#droppedEvents;
  }

  get droppedLinks(): number {
    return this.#droppedLinks;
  }

  get recordedEvents(): readonly (readonly [
    name: string,
    startTime: bigint,
    attributes: unknown,
  ])[] {
    return this.#recordedEvents;
  }

  override attribute(key: string, value: unknown): void {
    if (
      key.length > MAX_STRING_LENGTH ||
      (this.attributes.size >= MAX_OBJECT_ENTRIES && !this.attributes.has(key))
    ) {
      this.#droppedAttributes += 1;
      return;
    }
    const safeKey = sanitizeString(key, this.#budget);
    const normalized = SENSITIVE_KEY.test(key)
      ? {
          ...sanitizeSpanValue("[REDACTED]", this.#budget),
          normalized: true,
        }
      : sanitizeSpanValue(value, this.#budget);
    if (safeKey !== key || normalized.normalized) {
      this.#droppedAttributes += 1;
    }
    super.attribute(safeKey, normalized.value);
  }

  override event(
    name: string,
    startTime: bigint,
    attributes?: Record<string, unknown>,
  ): void {
    if (this.#recordedEvents.length >= MAX_ARRAY_ITEMS) {
      this.#droppedEvents += 1;
      return;
    }
    const safeName = sanitizeString(name, this.#budget);
    const normalizedAttributes =
      attributes === undefined
        ? { normalized: false, value: undefined }
        : sanitizeSpanValue(attributes, this.#budget);
    if (safeName !== name || normalizedAttributes.normalized) {
      this.#droppedEvents += 1;
    }
    this.#recordedEvents.push([
      safeName,
      startTime,
      normalizedAttributes.value,
    ]);
  }

  override addLinks(links: readonly Tracer.SpanLink[]): void {
    this.#droppedLinks += links.length;
  }

  override end(endTime: bigint, exit: Exit.Exit<unknown, unknown>): void {
    super.end(endTime, exit);
    if (this.sampled) {
      this.#onEnd(
        stringifyRecord(
          traceRecord({
            component: this.#component,
            endTime,
            exit,
            span: this,
          }),
        ),
      );
    }
  }
}

const makeTraceLayer = (options: TelemetryLayerOptions) =>
  Layer.effect(
    Tracer.Tracer,
    Effect.gen(function* () {
      const sink = yield* makeBufferedSink(options);

      return Tracer.make({
        span: (spanOptions) =>
          new RecordingSpan(spanOptions, options.component, (line) => {
            sink.offer(line);
          }),
      });
    }),
  );

const histogramStateRecord = (state: Metric.HistogramState) =>
  new Map<string, unknown>([
    ["buckets", state.buckets.slice(0, MAX_ARRAY_ITEMS)],
    ["count", state.count],
    ["max", state.max],
    ["min", state.min],
    ["sum", state.sum],
  ]);

const summaryStateRecord = (state: Metric.SummaryState) =>
  new Map<string, unknown>([
    ["count", state.count],
    ["max", state.max],
    ["min", state.min],
    ["quantiles", state.quantiles.slice(0, MAX_ARRAY_ITEMS)],
    ["sum", state.sum],
  ]);

const metricStateRecord = (snapshot: Metric.Metric.Snapshot) => {
  switch (snapshot.type) {
    case "Counter":
      return new Map<string, unknown>([
        ["count", snapshot.state.count],
        ["incremental", snapshot.state.incremental],
      ]);
    case "Frequency":
      return new Map<string, unknown>([
        ["occurrences", snapshot.state.occurrences],
      ]);
    case "Gauge":
      return new Map<string, unknown>([["value", snapshot.state.value]]);
    case "Histogram":
      return histogramStateRecord(snapshot.state);
    case "Summary":
      return summaryStateRecord(snapshot.state);
  }
};

const metricSnapshotRecord = (snapshot: Metric.Metric.Snapshot) =>
  new Map<string, unknown>([
    [
      "attributes",
      snapshot.attributes === undefined
        ? undefined
        : new Map(Object.entries(snapshot.attributes)),
    ],
    ["description", snapshot.description],
    ["id", snapshot.id],
    ["state", metricStateRecord(snapshot)],
    ["type", snapshot.type],
  ]);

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

const LOG_RECORD_TYPES: ReadonlySet<string> = new Set([
  "internal-error",
  "log",
]);

const decodeRecordType = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ recordType: Schema.String })),
);

const isLogRecord = (line: string): boolean =>
  Option.exists(decodeRecordType(line), ({ recordType }) =>
    LOG_RECORD_TYPES.has(recordType),
  );

/**
 * Narrows a writer to log and internal-error records. Use it for a sink that
 * people or a service manager read live, such as stderr: metric snapshots and
 * spans are high volume and belong in the file.
 */
export const logRecordsOnly =
  (write: TelemetryWriter): TelemetryWriter =>
  (lines) => {
    const logs = lines.filter(isLogRecord);
    return logs.length === 0 ? Effect.void : write(logs);
  };

export const combineTelemetryWriters = (
  writers: readonly TelemetryWriter[],
): TelemetryWriter =>
  Effect.fn("Telemetry.writeAll")(function* (lines: readonly string[]) {
    yield* Effect.forEach(
      writers,
      (write) => Effect.suspend(() => write(lines)).pipe(Effect.ignoreCause),
      {
        concurrency: 4,
        discard: true,
      },
    );
  });
