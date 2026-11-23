import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

const GOAL_METHODS = [
  "goal.clear",
  "goal.set",
  "goal.show",
  "goal.update",
] as const;

export type GoalRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof GOAL_METHODS)[number] }
>;
export type GoalMutationRequest = Exclude<
  GoalRequest,
  { readonly method: "goal.show" }
>;
export type GoalResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof GOAL_METHODS)[number] }
>;

export type GoalStoreContext = {
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
};

const GOAL_METHOD_SET: ReadonlySet<string> = new Set(GOAL_METHODS);

export const isGoalRequest = (
  request: LocalNodeRequestPayload,
): request is GoalRequest => GOAL_METHOD_SET.has(request.method);

/** Each Session's goal keeps its own journal stream, named by the Session. */
export const SESSION_GOAL_AGGREGATE = "session-goal";
