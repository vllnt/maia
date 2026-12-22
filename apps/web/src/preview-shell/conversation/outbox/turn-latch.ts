import type { TurnState } from "../..";

import type { WriteOutcome } from "./outbox";

/**
 * A Stop the person pressed: on its way (`pending`) or taken by the Node
 * (`done`), for the turn the view showed, by its id when the Node named it.
 */
export type Stopping = {
  readonly phase: "done" | "pending";
  readonly turnId?: string;
};

/** What the view settled before the Node's next read says so: an answered question, a stopped turn. */
export type Latches = {
  readonly answered: boolean;
  readonly stopping?: Stopping;
};

export const NO_LATCHES: Latches = { answered: false };

const IDLE: TurnState = { kind: "idle" };

/**
 * The turn as the view shows it: an answered question settles at once, and
 * the stopped turn ends at once. A later turn (another id) shows unchanged,
 * so Stop comes back for it.
 */
export const shownTurnOf = (turn: TurnState, latches: Latches): TurnState => {
  if (latches.answered && turn.kind === "question") return IDLE;
  const { stopping } = latches;
  if (
    stopping !== undefined &&
    turn.kind === "working" &&
    turn.turnId === stopping.turnId
  )
    return IDLE;
  return turn;
};

/**
 * The latches once the Node's read moved past them: a question that is no
 * longer asked, a stop the Node took and a turn that no longer works.
 */
export const settledLatches = (turn: TurnState, latches: Latches): Latches => {
  const answered = latches.answered && turn.kind === "question";
  const stopping =
    latches.stopping?.phase === "done" && turn.kind !== "working"
      ? undefined
      : latches.stopping;
  return answered === latches.answered && stopping === latches.stopping
    ? latches
    : { answered, ...(stopping === undefined ? {} : { stopping }) };
};

/** The Stop for the turn shown now. */
export const stopOf = (turn: TurnState): Stopping =>
  turn.kind === "working" && turn.turnId !== undefined
    ? { phase: "pending", turnId: turn.turnId }
    : { phase: "pending" };

/** A Stop after the Node's answer: taken, or forgotten on a refusal, so the turn shows working with its Stop again. */
export const stopAfter = (
  stopping: Stopping | undefined,
  outcome: WriteOutcome,
): Stopping | undefined => {
  if (stopping === undefined || outcome.status === "failed") return undefined;
  return { ...stopping, phase: "done" };
};
