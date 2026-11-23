import { Option } from "effect";

import type { GoalResult, GoalStoreContext } from "./contract.js";
import { readGoalRecord, requireSession } from "./records.js";

/** A Session's goal and its record revision; a cleared goal shows no goal and keeps its revision. */
export const showGoal = (
  context: GoalStoreContext,
  sessionId: string,
): GoalResult => {
  requireSession(context.database, sessionId);
  const record = readGoalRecord(context.database, sessionId);
  return {
    goal: Option.getOrNull(Option.fromUndefinedOr(record?.goal)),
    method: "goal.show",
    revision: Option.getOrNull(Option.fromUndefinedOr(record?.revision)),
    sessionId,
  };
};
