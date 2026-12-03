import type {
  Approval,
  ConnectionDetectResult,
  ConnectionListResult,
  InboxItem,
  InstalledHarnessListResult,
  Interaction,
  LocalNodeStatusResult,
  NodeUpdateStatusResult,
  RemoteNodeRecord,
  Routine,
  Session,
  SessionTurnStatus,
  Turn,
} from "@maiaos/sdk";

/**
 * The tones every status takes, in the web app and the CLI alike:
 *
 * - `ok` (green): working with Maia: approved, signed in, enabled, ready,
 *   finished well.
 * - `needs-you` (yellow): waits on a person: found but not approved, no
 *   account, signed out, update available, paused, waiting on an answer.
 * - `broken` (red): failed, unreachable, refused, expired.
 * - `off` (gray): absent or off: not found, not installed, stopped, ended,
 *   disabled, cancelled, not supported yet, not known.
 * - `busy` (no colour, the ASCII spinner): in motion: starting, running,
 *   stopping, updating. Live work animates as terminal text and is never a
 *   coloured pulse (owner, 25 Nov), so blue stays the unread mark alone.
 *
 * The words beside a tone always say the status; the tone repeats it.
 */
export const STATUS_TONES = [
  "ok",
  "needs-you",
  "broken",
  "off",
  "busy",
] as const;

export type StatusTone = (typeof STATUS_TONES)[number];

type ToneOf<TStatus extends string> = Readonly<Record<TStatus, StatusTone>>;

/** `Session.state`: the Session's lifecycle. */
export const SESSION_STATE_TONE = {
  failed: "broken",
  idle: "off",
  interrupted: "off",
  recovering: "busy",
  running: "busy",
  starting: "busy",
  stopped: "off",
  stopping: "busy",
  "waiting-approval": "needs-you",
} as const satisfies ToneOf<Session["state"]>;

/** `Session.status`: what the Session is doing, from its activity. */
export const SESSION_STATUS_TONE = {
  approval: "needs-you",
  compacting: "busy",
  done: "ok",
  ended: "off",
  error: "broken",
  idle: "off",
  question: "needs-you",
  ["rate_limited"]: "needs-you",
  starting: "busy",
  unknown: "off",
  working: "busy",
} as const satisfies ToneOf<NonNullable<Session["status"]>>;

/** `Turn.state`. */
export const TURN_STATE_TONE = {
  completed: "ok",
  dispatching: "busy",
  failed: "broken",
  interrupted: "off",
  "outcome-unknown": "needs-you",
  queued: "busy",
  running: "busy",
} as const satisfies ToneOf<Turn["state"]>;

/** How a turn of a Session's stream ended. */
export const SESSION_TURN_STATUS_TONE = {
  completed: "ok",
  failed: "broken",
  interrupted: "off",
} as const satisfies ToneOf<SessionTurnStatus>;

/** `Approval.status`. */
export const APPROVAL_STATUS_TONE = {
  answered: "ok",
  approved: "ok",
  cancelled: "off",
  denied: "off",
  expired: "broken",
  pending: "needs-you",
} as const satisfies ToneOf<Approval["status"]>;

/** `Interaction.lifecycleStatus`: a question or a confirmation a Session asked. */
export const INTERACTION_STATUS_TONE = {
  answered: "ok",
  cancelled: "off",
  expired: "broken",
  pending: "needs-you",
} as const satisfies ToneOf<Interaction["lifecycleStatus"]>;

/** `InboxItem.state`. */
export const INBOX_STATE_TONE = {
  open: "needs-you",
  settled: "ok",
  snoozed: "off",
} as const satisfies ToneOf<InboxItem["state"]>;

/** `Routine.state`. */
export const ROUTINE_STATE_TONE = {
  active: "ok",
  disabled: "off",
  paused: "needs-you",
} as const satisfies ToneOf<Routine["state"]>;

/** A Connection (an account a Session runs on). */
export const CONNECTION_STATE_TONE = {
  disabled: "off",
  enabled: "ok",
} as const satisfies ToneOf<ConnectionListResult["items"][number]["state"]>;

/** How an installed vendor CLI reaches a model (`connection.detect`). */
export const EXECUTOR_AUTH_TONE = {
  "custom-endpoint": "needs-you",
  none: "needs-you",
  unknown: "off",
  "vendor-login": "ok",
} as const satisfies ToneOf<
  ConnectionDetectResult["executors"][number]["auth"]
>;

/**
 * Another harness CLI the Node looked for. Maia runs no Session on these
 * yet, so every status stays gray: no colour suggests that one works.
 */
export const INSTALLED_HARNESS_TONE = {
  detected: "off",
  indeterminate: "off",
  ["not_detected"]: "off",
  unsupported: "off",
} as const satisfies ToneOf<
  InstalledHarnessListResult["items"][number]["status"]
>;

/** The local Node process. */
export const NODE_LIFECYCLE_TONE = {
  draining: "busy",
  failed: "broken",
  ready: "ok",
  starting: "busy",
  stopped: "off",
} as const satisfies ToneOf<LocalNodeStatusResult["lifecycle"]>;

/** A Node this Node installed on another machine. */
export const REMOTE_NODE_STATE_TONE = {
  ["install_failed"]: "broken",
  installing: "busy",
  ready: "ok",
  ["remove_failed"]: "broken",
  removed: "off",
  removing: "busy",
} as const satisfies ToneOf<RemoteNodeRecord["state"]>;

/** How the Node's last update ended. */
export const NODE_UPDATE_OUTCOME_TONE = {
  failed: "broken",
  "restarted-busy": "needs-you",
  "rolled-back": "needs-you",
  updated: "ok",
} as const satisfies ToneOf<
  NonNullable<NodeUpdateStatusResult["last"]>["outcome"]
>;
