import { Option } from "effect";

import type { GoalResult, GoalStoreContext } from "./contract.js";
import { readGoalHistory, readGoalRecord, requireSession } from "./records.js";

/**
 * A Session's goal and its record revision; a cleared goal shows no goal and
 * keeps its revision. `history` is the count of its newest versions to list.
 */
export const showGoal = (
  context: GoalStoreContext,
  {
    history,
    sessionId,
  }: { readonly history?: number; readonly sessionId: string },
): GoalResult => {
  requireSession(context.database, sessionId);
  const record = readGoalRecord(context.database, sessionId);
  return {
    goal: Option.getOrNull(Option.fromUndefinedOr(record?.goal)),
    ...(history === undefined
      ? {}
      : { history: readGoalHistory(context.database, sessionId, history) }),
    method: "goal.show",
    revision: Option.getOrNull(Option.fromUndefinedOr(record?.revision)),
    sessionId,
  };
};
