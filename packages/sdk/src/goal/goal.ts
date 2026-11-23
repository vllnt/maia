import type {
  GoalClearParameters,
  GoalClearResult,
  GoalSetParameters,
  GoalSetResult,
  GoalShowParameters,
  GoalShowResult,
  GoalUpdateParameters,
  GoalUpdateResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type GoalClient = {
  readonly clearGoal: (
    parameters: GoalClearParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalClearResult>;
  readonly setGoal: (
    parameters: GoalSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalSetResult>;
  readonly showGoal: (
    parameters: GoalShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalShowResult>;
  readonly updateGoal: (
    parameters: GoalUpdateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalUpdateResult>;
};
