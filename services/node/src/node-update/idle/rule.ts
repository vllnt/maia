/**
 * Session states in which a restart cuts off work: a start, a stop, a
 * recovery or a turn waiting for approval. The updater's drain and the Node's
 * own update status both read this one list (D-410).
 */
export const TRANSITIONAL_SESSION_STATES = [
  "recovering",
  "starting",
  "stopping",
  "waiting-approval",
] as const;

/** A started Session counts as busy while it has an active or queued turn, and not between turns. */
export const RUNNING_SESSION_STATES = ["running"] as const;

/** Why a Session blocks an update: its state, or `turn` for a running Session with work. */
export type UpdateBlockReason =
  "turn" | (typeof TRANSITIONAL_SESSION_STATES)[number];

/** A Session's turn queue, as far as the rule reads it. */
export type PendingTurns = {
  readonly activeTurn?: unknown;
  readonly queue: readonly unknown[];
};

/** True when the queue holds an active or a queued turn. */
export const hasPendingTurn = (turns: PendingTurns): boolean =>
  turns.activeTurn !== undefined || turns.queue.length > 0;

/** Why a Session in `state` blocks an update whatever its turns: the state itself, for a transitional one. */
export const stateBlockReason = (
  state: string,
): undefined | UpdateBlockReason =>
  TRANSITIONAL_SESSION_STATES.find((known) => known === state);
