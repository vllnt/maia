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
  SessionPauseConfirmParameters,
  SessionPauseConfirmResult,
  SessionPausePreviewParameters,
  SessionPausePreviewResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

export type GoalClient = {
  readonly clearGoal: (
    parameters: GoalClearParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalClearResult>;
  /** The goals of a Project the caller may read: a person every one, a Session its own and its children's. */
  /** Pauses the goal a preview sealed and interrupts its open turns; a person confirms it, never an agent (D-364). */
  readonly confirmSessionPause: (
    parameters: SessionPauseConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionPauseConfirmResult>;
  readonly listGoals: (
    parameters: GoalListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalListResult>;
  readonly markGoal: (
    parameters: GoalMarkParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<GoalMarkResult>;
  /** Previews a pause at the goal revision read: the goal and the open turns it would interrupt. It changes nothing. */
  readonly previewSessionPause: (
    parameters: SessionPausePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<SessionPausePreviewResult>;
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
