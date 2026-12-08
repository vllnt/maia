import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE as budgetExhaustedCode,
  GOAL_BUDGET_UNITS as budgetUnits,
  GOAL_DRIFT_KINDS as driftKinds,
  GOAL_DRIFT_RULES as driftRules,
  GOAL_STATES as states,
  GOAL_TRANSITION_STATES as transitionStates,
  goalChangedEffectSchema,
  goalClearParametersEffectSchema,
  goalClearResultEffectSchema,
  goalDriftChangedEffectSchema,
  goalListParametersEffectSchema,
  goalListResultEffectSchema,
  goalMarkParametersEffectSchema,
  goalMarkResultEffectSchema,
  goalSetParametersEffectSchema,
  goalSetResultEffectSchema,
  goalShowParametersEffectSchema,
  goalShowResultEffectSchema,
  goalTransitionParametersEffectSchema,
  goalTransitionResultEffectSchema,
  goalUpdateParametersEffectSchema,
  goalUpdateResultEffectSchema,
  MAX_GOAL_BUDGET_TURNS as maximumBudgetTurns,
  MAX_GOAL_DOD_LINES as maximumDodLines,
  MAX_GOAL_HISTORY as maximumGoalHistory,
  MAX_GOAL_LINE_BYTES as maximumLineBytes,
  MAX_GOAL_LIST as maximumGoalList,
  MAX_GOAL_TEXT_BYTES as maximumGoalTextBytes,
  MAX_PAUSE_TURNS as maximumPauseTurns,
  OPEN_GOAL_STATES as openStates,
  SESSION_GOAL_TARGET_TYPE as sessionGoalTargetType,
  SESSION_LIST_GOAL_PREVIEW_LENGTH as listGoalPreviewLength,
  SESSION_PAUSED_ERROR_CODE as sessionPausedCode,
  sessionGoalEffectSchema,
  sessionPauseConfirmParametersEffectSchema,
  sessionPauseConfirmResultEffectSchema,
  sessionPausePreviewParametersEffectSchema,
  sessionPausePreviewResultEffectSchema,
} from "./effect-schema.js";

export const MAX_GOAL_TEXT_BYTES: number = maximumGoalTextBytes;
export const MAX_GOAL_DOD_LINES: number = maximumDodLines;
export const MAX_GOAL_HISTORY: number = maximumGoalHistory;
export const MAX_GOAL_LINE_BYTES: number = maximumLineBytes;
/** The most goals one `goal.list` returns. */
export const MAX_GOAL_LIST: number = maximumGoalList;
export const MAX_GOAL_BUDGET_TURNS: number = maximumBudgetTurns;

/** Where a goal stands; see `GOAL_STATES`. */
export type GoalState =
  "active" | "blocked" | "budget" | "cancelled" | "done" | "failed" | "paused";
export const GOAL_STATES: readonly GoalState[] = states;
/** The states a person or a parent may move a goal to; `budget` is the Node's alone. */
export const GOAL_TRANSITION_STATES: readonly Exclude<GoalState, "budget">[] =
  transitionStates;
/** The states of a goal still open: it ends in none of them. */
export const OPEN_GOAL_STATES: readonly ("active" | "blocked" | "paused")[] =
  openStates;
/** The characters of a goal's text a Session list carries, ending in `…` when it cuts. */
export const SESSION_LIST_GOAL_PREVIEW_LENGTH: number = listGoalPreviewLength;
export const GOAL_BUDGET_UNITS: readonly "turns"[] = budgetUnits;
export const GOAL_BUDGET_EXHAUSTED_ERROR_CODE: "goal_budget_exhausted" =
  budgetExhaustedCode;
/** New agent work on a Session a person paused (D-364); a person's turn still runs. */
export const SESSION_PAUSED_ERROR_CODE: "session_paused" = sessionPausedCode;
export const MAX_PAUSE_TURNS: number = maximumPauseTurns;
export const SESSION_GOAL_TARGET_TYPE: "session-goal" = sessionGoalTargetType;

export const sessionGoalSchema = makeEffectRuntimeSchema(
  sessionGoalEffectSchema,
);
export type SessionGoal = InferRuntimeSchema<typeof sessionGoalSchema>;

export const goalChangedSchema = makeEffectRuntimeSchema(
  goalChangedEffectSchema,
);
export type GoalChanged = InferRuntimeSchema<typeof goalChangedSchema>;

/** A state goal-drift detection raises on a Session; see `GOAL_DRIFT_KINDS`. */
export type GoalDriftKind = "drift" | "stall" | "waiting";
export const GOAL_DRIFT_KINDS: readonly GoalDriftKind[] = driftKinds;
export const GOAL_DRIFT_RULES: readonly ("D1" | "S1" | "S2" | "W1")[] =
  driftRules;

export const goalDriftChangedSchema = makeEffectRuntimeSchema(
  goalDriftChangedEffectSchema,
);
export type GoalDriftChanged = InferRuntimeSchema<
  typeof goalDriftChangedSchema
>;

export const goalSetParametersSchema = makeEffectRuntimeSchema(
  goalSetParametersEffectSchema,
);
export type GoalSetParameters = InferRuntimeSchema<
  typeof goalSetParametersSchema
>;
export const goalSetResultSchema = makeEffectRuntimeSchema(
  goalSetResultEffectSchema,
);
export type GoalSetResult = InferRuntimeSchema<typeof goalSetResultSchema>;

export const goalShowParametersSchema = makeEffectRuntimeSchema(
  goalShowParametersEffectSchema,
);
export type GoalShowParameters = InferRuntimeSchema<
  typeof goalShowParametersSchema
>;
export const goalShowResultSchema = makeEffectRuntimeSchema(
  goalShowResultEffectSchema,
);
export type GoalShowResult = InferRuntimeSchema<typeof goalShowResultSchema>;

export const goalListParametersSchema = makeEffectRuntimeSchema(
  goalListParametersEffectSchema,
);
export type GoalListParameters = InferRuntimeSchema<
  typeof goalListParametersSchema
>;
export const goalListResultSchema = makeEffectRuntimeSchema(
  goalListResultEffectSchema,
);
export type GoalListResult = InferRuntimeSchema<typeof goalListResultSchema>;

export const goalUpdateParametersSchema = makeEffectRuntimeSchema(
  goalUpdateParametersEffectSchema,
);
export type GoalUpdateParameters = InferRuntimeSchema<
  typeof goalUpdateParametersSchema
>;
export const goalUpdateResultSchema = makeEffectRuntimeSchema(
  goalUpdateResultEffectSchema,
);
export type GoalUpdateResult = InferRuntimeSchema<
  typeof goalUpdateResultSchema
>;

export const goalClearParametersSchema = makeEffectRuntimeSchema(
  goalClearParametersEffectSchema,
);
export type GoalClearParameters = InferRuntimeSchema<
  typeof goalClearParametersSchema
>;
export const goalClearResultSchema = makeEffectRuntimeSchema(
  goalClearResultEffectSchema,
);
export type GoalClearResult = InferRuntimeSchema<typeof goalClearResultSchema>;

export const goalMarkParametersSchema = makeEffectRuntimeSchema(
  goalMarkParametersEffectSchema,
);
export type GoalMarkParameters = InferRuntimeSchema<
  typeof goalMarkParametersSchema
>;
export const goalMarkResultSchema = makeEffectRuntimeSchema(
  goalMarkResultEffectSchema,
);
export type GoalMarkResult = InferRuntimeSchema<typeof goalMarkResultSchema>;

export const goalTransitionParametersSchema = makeEffectRuntimeSchema(
  goalTransitionParametersEffectSchema,
);
export type GoalTransitionParameters = InferRuntimeSchema<
  typeof goalTransitionParametersSchema
>;
export const goalTransitionResultSchema = makeEffectRuntimeSchema(
  goalTransitionResultEffectSchema,
);
export type GoalTransitionResult = InferRuntimeSchema<
  typeof goalTransitionResultSchema
>;

export const sessionPausePreviewParametersSchema = makeEffectRuntimeSchema(
  sessionPausePreviewParametersEffectSchema,
);
export type SessionPausePreviewParameters = InferRuntimeSchema<
  typeof sessionPausePreviewParametersSchema
>;
export const sessionPausePreviewResultSchema = makeEffectRuntimeSchema(
  sessionPausePreviewResultEffectSchema,
);
export type SessionPausePreviewResult = InferRuntimeSchema<
  typeof sessionPausePreviewResultSchema
>;
export const sessionPauseConfirmParametersSchema = makeEffectRuntimeSchema(
  sessionPauseConfirmParametersEffectSchema,
);
export type SessionPauseConfirmParameters = InferRuntimeSchema<
  typeof sessionPauseConfirmParametersSchema
>;
export const sessionPauseConfirmResultSchema = makeEffectRuntimeSchema(
  sessionPauseConfirmResultEffectSchema,
);
export type SessionPauseConfirmResult = InferRuntimeSchema<
  typeof sessionPauseConfirmResultSchema
>;
