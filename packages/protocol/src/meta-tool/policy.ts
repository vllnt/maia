/**
 * The six tools an agent reaches every operation through, in the order its
 * tool list shows them. The list never grows with the catalog: an agent finds
 * an operation with `search`, reads it with `describe`, and runs it with
 * `preview` and `call`, or opens an `ask` for a person when its risk needs one.
 */
export const META_TOOL_NAMES = [
  "search",
  "describe",
  "preview",
  "call",
  "wait",
  "ask",
] as const;

export type MetaToolName = (typeof META_TOOL_NAMES)[number];

/**
 * An operation's risk class: `R0` reads, `R1` changes something it can undo,
 * `R2` is consequential and `R3` the strictest. The registry's `destructive`
 * risk takes `R3` until it records authority changes apart.
 */
export const META_TOOL_RISK_CLASSES = ["R0", "R1", "R2", "R3"] as const;

export type MetaToolRiskClass = (typeof META_TOOL_RISK_CLASSES)[number];

/** The classes an agent never confirms itself: `call` answers them with `ask-required`. */
export const META_TOOL_ASK_RISK_CLASSES = ["R2", "R3"] as const;

/** The classes an agent calls within its grant. */
export const META_TOOL_DIRECT_RISK_CLASSES = ["R0", "R1"] as const;

/** The most matches one `search` answers, and its default. */
export const MAX_META_TOOL_SEARCH_RESULTS = 20;
export const DEFAULT_META_TOOL_SEARCH_RESULTS = 10;

/** The longest `search` query, in characters. */
export const MAX_META_TOOL_QUERY_LENGTH = 200;

/** The longest search summary: the first sentence of a description, cut here. */
export const MAX_META_TOOL_SUMMARY_LENGTH = 160;

/** The longest description `describe` answers and reason `ask` carries. */
export const MAX_META_TOOL_TEXT_LENGTH = 1024;

/**
 * The states a settled run or task reports. Each domain maps its own
 * terminal state onto one: a completed board task and a succeeded run are
 * `succeeded`, a stopped or cancelled one `cancelled`. Work still running
 * when the timeout ends answers `timed-out`, never one of these.
 */
export const META_TOOL_SETTLED_STATES = [
  "succeeded",
  "failed",
  "cancelled",
] as const;

/** The longest one `wait` blocks, in milliseconds; it answers `timed-out` after. */
export const MAX_META_TOOL_WAIT_TIMEOUT_MS = 60_000;

/** The most operation IDs and domains one grant names. */
export const MAX_META_TOOL_GRANT_OPERATIONS = 4096;
export const MAX_META_TOOL_GRANT_DOMAINS = 256;
