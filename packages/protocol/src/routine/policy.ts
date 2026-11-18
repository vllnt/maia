export const ROUTINE_SCHEMA_VERSION = "maia.routine/v1";
/** The shortest gap the Node accepts between two scheduled fires. */
export const MIN_ROUTINE_INTERVAL_MINUTES = 15;
/** Active and paused schedules one Project may hold; disabled ones do not count. */
export const MAX_LIVE_ROUTINES_PER_PROJECT = 20;
export const MAX_ROUTINE_PAGE_SIZE = 100;
/** The newest fires `routine.show` returns. */
export const MAX_ROUTINE_SHOWN_FIRES = 20;
/** Upcoming fires a create preview lists. */
export const MAX_ROUTINE_PREVIEW_FIRES = 3;

/** Typed codes a refused create or manual run answers with. */
export const ROUTINE_ERROR_CODES = [
  "agent_disabled",
  "connection_disabled",
  "home_session_unavailable",
  "routine_busy",
  "routine_interval_too_short",
  "routine_limit_reached",
  "routine_not_active",
  "routine_schedule_invalid",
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
  "routine_not_active",
  "saturated",
  "workspace_unavailable",
] as const;
