/**
 * Goal-drift detection (DRIFT, D-353): three deterministic rules over ids,
 * kinds and times the Node already owns. No rule calls a model, reads a path,
 * a command or a text, or guesses intent.
 *
 * The Node watches each `active` goal of a live Session together with the
 * Sessions under it (spawned, created or delegated children, at any depth). A
 * paused, blocked or ended goal, a stopped or archived Session and a Session
 * with no goal of its own or above it raise nothing.
 *
 * | Rule | Signal                                                                 | Threshold                | State     |
 * | ---- | ---------------------------------------------------------------------- | ------------------------ | --------- |
 * | W1   | an approval, question or interaction under the goal waits for a person | open for 2 min           | `waiting` |
 * | S1   | no turn queued or running under the goal, nothing waits, no activity    | quiet for 3 min          | `stall`   |
 * | D1   | work goes on under the goal, but the goal has not changed               | 60 min and 20 work items | `drift`   |
 *
 * Activity means a durable stream record (a turn or an item) under the goal.
 * A work item means a completed command, file change or tool call. A set,
 * update, mark or move changes the goal, so a marked line, a resume or a new
 * goal restarts the quiet and progress clocks. A turn that waits in the queue
 * or runs never counts as quiet, so a long build does not stall. Quiet time
 * counts while this Node runs: a restart starts it again. D1 needs an
 * unmarked line.
 *
 * The thresholds follow from the KPI: the Node raises a stall or a wait within
 * 5 minutes of the last activity or of the prompt, since each threshold plus
 * one sweep interval stays under it.
 */

const MINUTE_MILLISECONDS = 60_000;

/** The rules' version; a threshold or rule change moves it on. */
export const DRIFT_RULES_VERSION = 1;
/** How often the Node evaluates the rules; detection trails a threshold by at most this. */
export const DRIFT_SWEEP_INTERVAL_MILLISECONDS = MINUTE_MILLISECONDS;
export const DRIFT_WAITING_AFTER_MILLISECONDS = 2 * MINUTE_MILLISECONDS;
export const DRIFT_STALL_AFTER_MILLISECONDS = 3 * MINUTE_MILLISECONDS;
export const DRIFT_NO_PROGRESS_AFTER_MILLISECONDS = 60 * MINUTE_MILLISECONDS;
export const DRIFT_MIN_WORK_ITEMS = 20;

export type DriftKind = "drift" | "stall" | "waiting";
export type DriftRule = "D1" | "S1" | "W1";

/** Something that waits for a person: its id, its Session and when it opened (epoch ms). */
export type DriftPrompt = {
  readonly openedAt: number;
  readonly promptId: string;
  readonly sessionId: string;
};

/** What the Node knows of one active goal and the Sessions under it. Times are epoch ms. */
export type DriftFacts = {
  /** Whether a turn under the goal waits in the queue, dispatches or runs. */
  readonly busy: boolean;
  readonly goalChangedAt: number;
  /** The Session that holds the goal. */
  readonly holderId: string;
  /** The newest durable stream record under the goal. */
  readonly lastActivityAt?: number;
  /** Definition-of-done lines not marked yet. */
  readonly openLines: number;
  readonly prompts: readonly DriftPrompt[];
  /** Work items completed under the goal since it last changed, counted up to `DRIFT_MIN_WORK_ITEMS`. */
  readonly workSinceGoalChange: number;
};

/** One state a rule raised, on the Session it names, under the goal of `holderId`. */
export type DriftFinding = {
  readonly holderId: string;
  readonly kind: DriftKind;
  readonly rule: DriftRule;
  readonly sessionId: string;
};

const waitingOf = (facts: DriftFacts, now: number): DriftFinding[] =>
  facts.prompts
    .filter(
      ({ openedAt }) => now - openedAt >= DRIFT_WAITING_AFTER_MILLISECONDS,
    )
    .map(({ sessionId }) => ({
      holderId: facts.holderId,
      kind: "waiting",
      rule: "W1",
      sessionId,
    }));

const holder = ({ holderId }: DriftFacts) => ({
  holderId,
  sessionId: holderId,
});

const goalStateOf = (
  facts: DriftFacts,
  now: number,
  watchingSince: number,
): DriftFinding | undefined => {
  const lastActivity = facts.lastActivityAt ?? Number.NEGATIVE_INFINITY;
  const quietFor =
    now - Math.max(lastActivity, facts.goalChangedAt, watchingSince);
  const quiet = !facts.busy && quietFor >= DRIFT_STALL_AFTER_MILLISECONDS;
  if (quiet && facts.prompts.length === 0)
    return { ...holder(facts), kind: "stall", rule: "S1" };
  const drifting =
    !quiet &&
    facts.openLines > 0 &&
    facts.workSinceGoalChange >= DRIFT_MIN_WORK_ITEMS &&
    now - facts.goalChangedAt >= DRIFT_NO_PROGRESS_AFTER_MILLISECONDS;
  return drifting ? { ...holder(facts), kind: "drift", rule: "D1" } : undefined;
};

/** The identity of a state: one per Session and kind. */
export const driftStateKey = ({
  kind,
  sessionId,
}: {
  readonly kind: string;
  readonly sessionId: string;
}): string => `${sessionId}\u0000${kind}`;

/**
 * The states that hold at `now`, one per Session and kind, sorted by Session
 * then kind. `watchingSince` is when this Node started.
 */
export const evaluateDrift = (
  watched: readonly DriftFacts[],
  now: number,
  watchingSince: number,
): DriftFinding[] => {
  const found = new Map<string, DriftFinding>();
  watched.forEach((facts) => {
    const goalState = goalStateOf(facts, now, watchingSince);
    const findings = waitingOf(facts, now);
    if (goalState !== undefined) findings.push(goalState);
    findings.forEach((finding) => found.set(driftStateKey(finding), finding));
  });
  return [...found.keys()].sort().flatMap((key) => found.get(key) ?? []);
};
