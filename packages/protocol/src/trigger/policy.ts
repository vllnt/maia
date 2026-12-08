/**
 * Receipts and events of a Session's triggers go to one stream per Session,
 * keyed by the Session the triggers wake.
 */
export const TRIGGER_AGGREGATE_TYPE = "session-trigger";

/** A trigger ID: `trg_` and 32 lowercase hex digits. */
export const TRIGGER_ID_PATTERN = /^trg_[a-f0-9]{32}$/u;

/**
 * Where a trigger stands. `armed` waits for its event; `fired` used its last
 * fire; `expired` reached its expiry first; `cancelled` ended by a
 * cancel; `failed` can never fire (its target no longer exists), and its
 * reason says why.
 */
export const TRIGGER_STATES = [
  "armed",
  "fired",
  "expired",
  "cancelled",
  "failed",
] as const;
export type TriggerState = (typeof TRIGGER_STATES)[number];

/**
 * How a fire reaches the Session: `queue` behind the turns it has queued,
 * `steer` into the turn that runs.
 */
export const TRIGGER_DELIVERIES = ["queue", "steer"] as const;
export type TriggerDelivery = (typeof TRIGGER_DELIVERIES)[number];

/** Who armed a trigger: an agent for its own Session, or a person. */
export const TRIGGER_ORIGINS = ["agent", "person"] as const;
export type TriggerOrigin = (typeof TRIGGER_ORIGINS)[number];

/**
 * What became of one fire: `pending` until the Node hands it to the
 * Session, `delivered` with the turn that carried it, `coalesced` into a
 * fire already waiting, `capped` past the most a Session may have waiting,
 * `refused` with a code.
 */
export const TRIGGER_FIRE_OUTCOMES = [
  "pending",
  "delivered",
  "coalesced",
  "capped",
  "refused",
] as const;
export type TriggerFireOutcome = (typeof TRIGGER_FIRE_OUTCOMES)[number];

/** The most armed triggers one Session holds. */
export const MAX_ARMED_TRIGGERS_PER_SESSION = 16;
/** The most armed triggers the Sessions of one Project hold together. */
export const MAX_ARMED_TRIGGERS_PER_PROJECT = 64;
/** The most armed `time` triggers one Session holds. */
export const MAX_TIME_TRIGGERS_PER_SESSION = 4;
/** The shortest interval of a repeating `time` trigger, in minutes. */
export const MIN_TRIGGER_EVERY_MINUTES = 5;
/** The longest interval of a repeating `time` trigger: seven days, in minutes. */
export const MAX_TRIGGER_EVERY_MINUTES = 10_080;
/** How long a trigger stays armed when its create names no expiry: 24 hours, in minutes. */
export const DEFAULT_TRIGGER_EXPIRY_MINUTES = 1440;
/** The longest a trigger stays armed: seven days, in minutes. */
export const MAX_TRIGGER_EXPIRY_MINUTES = 10_080;
/** The fires a repeating trigger has when its create names none. */
export const DEFAULT_REPEATING_TRIGGER_FIRES = 20;
/** The most fires one trigger has. */
export const MAX_TRIGGER_FIRES = 100;
/** The longest note a trigger carries, in characters. */
export const MAX_TRIGGER_NOTE_LENGTH = 200;
/** The most triggers one `trigger.cancel` names. */
export const MAX_TRIGGER_CANCEL = 16;
/** The most triggers one `trigger.list` returns, and its default when it names no limit. */
export const MAX_TRIGGER_LIST = 200;
export const DEFAULT_TRIGGER_LIST = 50;
/** The newest fires `trigger.show` returns with a trigger. */
export const TRIGGER_SHOW_FIRES = 20;

/** A create past an armed-trigger cap of the Session or its Project. */
export const TRIGGER_LIMIT_ERROR_CODE = "trigger_limit_reached";
/** A target a trigger may not watch: its own Session, another Project's or Node's Session, or an archived one. */
export const TRIGGER_TARGET_ERROR_CODE = "trigger_target_refused";
export const TRIGGER_ERROR_CODES = [
  TRIGGER_LIMIT_ERROR_CODE,
  TRIGGER_TARGET_ERROR_CODE,
] as const;
export type TriggerErrorCode = (typeof TRIGGER_ERROR_CODES)[number];
