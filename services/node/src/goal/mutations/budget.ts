import type { DatabaseSync } from "node:sqlite";

import { reconcileBoardOf } from "../../github/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { SESSION_GOAL_AGGREGATE } from "../records/index.js";
import { isUnderPersonPause } from "../records/index.js";
import { ENDED_GOAL_STATES, readGoalRecord } from "../records/index.js";

/**
 * What one turn did to the Session's goal budget: `none` when no open goal
 * has one, `spent` when the turn fits and counts, `exhausted` once the
 * Session has spent it all and the goal stands at `budget`.
 */
export type GoalBudgetSpend = "exhausted" | "none" | "spent";

type BudgetedGoal = NonNullable<ReturnType<typeof readGoalRecord>>["goal"] & {};

/** The Node's own move of the goal to `budget`, with its `goal.changed` event. */
const exhaust = (
  database: DatabaseSync,
  goal: BudgetedGoal,
  recordedAt: string,
): void => {
  const { digest, revision: previousRevision, sessionId } = goal;
  const revision = (BigInt(previousRevision) + 1n).toString();
  database
    .prepare(
      "UPDATE session_goals SET state = 'budget', revision = ?, updated_at = ? WHERE session_id = ?",
    )
    .run(Number(revision), recordedAt, sessionId);
  appendDerivedEvent(database, {
    aggregateId: sessionId,
    aggregateType: SESSION_GOAL_AGGREGATE,
    kind: "goal.changed",
    payloadJson: JSON.stringify({
      change: "transitioned",
      digest,
      previousRevision,
      revision,
      sessionId,
      state: "budget",
    }),
    recordedAt,
  });
  reconcileBoardOf(database, { at: recordedAt });
};

/**
 * Counts one turn against the goal's budget, in one transaction. A turn past
 * the limit counts nothing: the Node moves the goal to `budget` with its own
 * `goal.changed` event, and every later turn finds it there.
 *
 * While a person's pause holds the Session, the step does nothing (D-376):
 * the write owner refuses an agent's turn, and a refused turn spends no
 * budget and never moves a goal to `budget`. So this step never meets a
 * pause marker, and it writes none. A goal paused with `goal.transition`
 * alone refuses no turn, so its turns count as before.
 */
export const spendGoalBudget = (
  database: DatabaseSync,
  sessionId: string,
  recordedAt: string,
): GoalBudgetSpend =>
  inImmediateTransaction(database, () => {
    const goal = readGoalRecord(database, sessionId)?.goal;
    if (goal?.state === "budget") return "exhausted";
    if (goal?.budget === null || goal === undefined) return "none";
    if (ENDED_GOAL_STATES.has(goal.state)) return "none";
    if (isUnderPersonPause(database, sessionId)) return "none";
    if (goal.budget.used >= goal.budget.limit) {
      exhaust(database, goal, recordedAt);
      return "exhausted";
    }
    database
      .prepare(
        "UPDATE session_goals SET budget_used = budget_used + 1, updated_at = ? WHERE session_id = ?",
      )
      .run(recordedAt, sessionId);
    return "spent";
  });
