export const EVENT_SCHEMA_VERSION = "maia.event.v2";
/** The journal's payload cap; a kind may register a lower limit. */
export const MAX_EVENT_PAYLOAD_BYTES = 64 * 1024;
export const EVENT_CURSOR_PREFIX = "ev1.";
export const FEDERATED_EVENT_CURSOR_PREFIX = "evf1.";

/** `<source>.<noun>[.<qualifier>…]`: 2 to 5 segments, the first is the source. */
export const EVENT_KIND_PATTERN =
  /^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*){1,4}$/u;

/** The most events one page returns. */
export const MAX_EVENTS_READ_LIMIT = 100;
/** The most serialized bytes one page returns, under the 256 KiB frame cap. */
export const MAX_EVENTS_READ_PAGE_BYTES = 192 * 1024;
/** The most kinds one filter names. */
export const MAX_EVENTS_READ_KINDS = 16;
