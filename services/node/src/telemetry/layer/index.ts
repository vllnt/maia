export {
  type BufferedSink,
  type BufferRuntime,
  type BufferState,
  type DeliveryPriority,
  makeBufferOffer,
  resolveBufferLimits,
  safeWrite,
  takeAvailable,
} from "./buffer.js";
export { formatLogSpans, formatTimestamp, spanOutcome } from "./format.js";
export {
  DEFAULT_FLUSH_WINDOW,
  DEFAULT_METRIC_WINDOW,
  MAX_ARRAY_ITEMS,
  MAX_OBJECT_ENTRIES,
  MAX_RECORD_BYTES,
  MAX_STRING_LENGTH,
  RECORD_TYPES,
  SCHEMA_VERSION,
  SENSITIVE_KEY,
  textEncoder,
} from "./limits.js";
export { combineTelemetryWriters, logRecordsOnly } from "./log-records.js";
export { metricSnapshotRecord } from "./metric-state.js";
export { type TelemetryLayerOptions, type TelemetryWriter } from "./options.js";
export {
  makeSanitizationBudget,
  sanitize,
  sanitizeSpanValue,
  sanitizeString,
  truncate,
} from "./sanitize.js";
export { RecordingSpan } from "./trace-span.js";
