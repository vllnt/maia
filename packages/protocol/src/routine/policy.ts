export const ROUTINE_SCHEMA_VERSION = "maia.routine/v1";
/** The change stream of one routine: its definition and its state. */
export const ROUTINE_AGGREGATE_TYPE = "routine";
/** The shortest gap the Node accepts between two fires of a cron schedule; an event schedule has none. */
export const MIN_ROUTINE_INTERVAL_MINUTES = 15;
/** The longest `everyMinutes` of an interval schedule: 366 days. */
export const MAX_ROUTINE_INTERVAL_MINUTES = 527_040;
/** Active and paused schedules one Project may hold; disabled ones do not count. */
export const MAX_LIVE_ROUTINES_PER_PROJECT = 20;
export const MAX_ROUTINE_PAGE_SIZE = 100;
/** The newest fires `routine.show` returns. */
export const MAX_ROUTINE_SHOWN_FIRES = 20;
/** Upcoming fires a create preview lists. */
export const MAX_ROUTINE_PREVIEW_FIRES = 3;

/** The longest a precheck may run before the Node stops it and fails the fire. */
export const MAX_ROUTINE_PRECHECK_SECONDS = 300;
/** Words a precheck command holds, and the characters of each. */
export const MAX_ROUTINE_PRECHECK_ARGUMENTS = 32;
export const MAX_ROUTINE_PRECHECK_ARGUMENT_LENGTH = 1024;

/** Typed codes a refused create or manual run answers with. */
export const ROUTINE_ERROR_CODES = [
  "agent_disabled",
  "connection_disabled",
  "home_session_unavailable",
  "routine_busy",
  "routine_event_unknown",
  "routine_interval_too_short",
  "routine_limit_reached",
  "routine_not_active",
  "routine_schedule_invalid",
  "routine_trigger_limit_reached",
] as const;

/** The typed reason a fire skipped or failed to start a Session. */
export const ROUTINE_FIRE_REASONS = [
  "agent_disabled",
  "connection_disabled",
  "held",
  "home_session_unavailable",
  "launch_failed",
  "outcome_unknown",
  "overlap",
  "precheck_failed",
  "precheck_skipped",
  "precheck_timeout",
  "precheck_unconfirmed",
  "routine_not_active",
  "saturated",
  "workspace_unavailable",
] as const;

export const ROUTINE_TRIGGER_SCHEMA_VERSION = "maia.routine-trigger/v1";
/** Active triggers one Routine may hold; a disabled one frees its slot. */
export const MAX_ACTIVE_ROUTINE_TRIGGERS = 8;
/** The newest triggers `routine.trigger.list` returns, active or disabled. */
export const MAX_ROUTINE_TRIGGERS_SHOWN = 32;
/** Equality conditions a trigger may hold; a call fires when every one matches. */
export const MAX_ROUTINE_TRIGGER_FILTERS = 8;
/** Calls per minute a trigger admits unless its creator sets another cap. */
export const DEFAULT_ROUTINE_TRIGGER_RATE_PER_MINUTE = 6;
export const MAX_ROUTINE_TRIGGER_RATE_PER_MINUTE = 60;
/** The largest signed body a trigger call may carry. */
export const MAX_ROUTINE_TRIGGER_BODY_BYTES = 64 * 1024;
/** Where a sender posts a signed call: this prefix and the trigger's id. */
export const ROUTINE_TRIGGER_PATH_PREFIX = "/api/v1/triggers/";
/**
 * The headers of a signed call, the scheme the Node's outbound hooks use in
 * reverse: `Maia-Signature` is `v1=<hex>`, HMAC-SHA256 over the timestamp, a
 * dot and the exact body bytes; `Idempotency-Key` names the event, so a sender's
 * retry with a fresh signature fires nothing twice.
 */
export const ROUTINE_TRIGGER_HEADERS = {
  idempotencyKey: "idempotency-key",
  signature: "maia-signature",
  timestamp: "maia-timestamp",
} as const;

export const routineTriggerPath = (triggerId: string): string =>
  `${ROUTINE_TRIGGER_PATH_PREFIX}${triggerId}`;

/** One inbound call as the transport read it, before any check; an absent header or socket address reads as an empty string. */
export type RoutineTriggerCall = {
  readonly body: Uint8Array;
  readonly idempotencyKey?: string;
  /** The socket's remote address; the transport never takes it from a header. */
  readonly peer: string;
  readonly signature: string;
  readonly timestamp: string;
  readonly triggerId: string;
};

/** What a call answers: it fired, it repeats an event that fired, or no filter let an authentic call through. */
export type RoutineTriggerCallOutcome =
  | { readonly fireId: string; readonly outcome: "duplicate" | "fired" }
  | { readonly outcome: "filtered" };
