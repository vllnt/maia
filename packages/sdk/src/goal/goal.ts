import type {
  GoalClearParameters,
  GoalClearResult,
  GoalListParameters,
  GoalListResult,
  GoalMarkParameters,
  GoalMarkResult,
  GoalSetParameters,
  GoalSetResult,
  GoalShowParameters,
  GoalShowResult,
  GoalTransitionParameters,
  GoalTransitionResult,
  GoalUpdateParameters,
  GoalUpdateResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type GoalClient = {
  readonly clearGoal: (
    parameters: GoalClearParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalClearResult>;
  /** The goals of a Project the caller may read: a person every one, a Session its own and its children's. */
  readonly listGoals: (
    parameters: GoalListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalListResult>;
  readonly markGoal: (
    parameters: GoalMarkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalMarkResult>;
  readonly setGoal: (
    parameters: GoalSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalSetResult>;
  readonly showGoal: (
    parameters: GoalShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalShowResult>;
  readonly transitionGoal: (
    parameters: GoalTransitionParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalTransitionResult>;
  readonly updateGoal: (
    parameters: GoalUpdateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalUpdateResult>;
};
