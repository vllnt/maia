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

/**
 * The subject kind of `session.setup.completed`: the subject ID is the
 * Session ID, and its sequence counts setup outcomes alone. Never compare it
 * with a Session's revision.
 */
export const SESSION_SETUP_SUBJECT_TYPE = "session-worktree-setup";

/**
 * The subject kind of `session.teardown.completed`: the subject ID is the
 * Session ID, which records one teardown at most.
 */
export const SESSION_TEARDOWN_SUBJECT_TYPE = "session-worktree-teardown";

/** The payload version of `session.teardown.completed` that carries a reason code; version 1 held free text, and no event read returns it. */
export const SESSION_TEARDOWN_EVENT_VERSION = 2;

/**
 * Why a teardown failed or did not run: the script failed or ran past its
 * time limit (`failed`), or its scripts wait for a person's confirmation or
 * the Node could not read them (`skipped`).
 */
export const SESSION_TEARDOWN_REASON_CODES = [
  "script_failed",
  "timed_out",
  "unconfirmed",
  "unreadable",
] as const;

/** Why a teardown failed or did not run, as its event records it. */
export type SessionTeardownReasonCode =
  (typeof SESSION_TEARDOWN_REASON_CODES)[number];
