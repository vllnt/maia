export const DEFAULT_FLUSH_WINDOW = "50 millis";

export const DEFAULT_METRIC_WINDOW = "5 seconds";

export const DEFAULT_SINK_TIMEOUT = "1 second";

export const MAX_ARRAY_ITEMS = 64;

export const MAX_BUFFER_BYTES = 1024 * 1024;

/**
 * The byte bound caps memory; this caps records per flush window. One coding
 * Session create emits about 120 spans, and a burst of parallel creates
 * overflowed 256 records.
 */
export const MAX_BUFFER_RECORDS = 1024;

export const MAX_OBJECT_ENTRIES = 64;

export const MAX_RECORD_BYTES = 64 * 1024;

export const MAX_STRING_LENGTH = 4096;

export const MAX_TOTAL_STRING_CHARACTERS = 64 * 1024;

export const MAX_TOTAL_VALUES = 512;

export const MAX_VALUE_DEPTH = 7;

export const SCHEMA_VERSION = "maia.observability/v1alpha1";

export const RECORD_TYPES = new Set([
  "internal-error",
  "log",
  "metric-snapshot",
  "trace",
]);

export const textEncoder = new TextEncoder();

export const SENSITIVE_KEY =
  /(?:api[-_]?key|authorization|bearer|client[-_]?secret|cookie|credential|password|private[-_]?key|secret|token)/iu;
