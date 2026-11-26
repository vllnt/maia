import type {
  GoalClearParameters,
  GoalClearResult,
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
