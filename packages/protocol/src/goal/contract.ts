import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  goalChangedEffectSchema,
  goalClearParametersEffectSchema,
  goalClearResultEffectSchema,
  goalSetParametersEffectSchema,
  goalSetResultEffectSchema,
  goalShowParametersEffectSchema,
  goalShowResultEffectSchema,
  goalUpdateParametersEffectSchema,
  goalUpdateResultEffectSchema,
  MAX_GOAL_TEXT_BYTES as maximumGoalTextBytes,
  sessionGoalEffectSchema,
} from "./effect-schema.js";

export const MAX_GOAL_TEXT_BYTES: number = maximumGoalTextBytes;

export const sessionGoalSchema = makeEffectRuntimeSchema(
  sessionGoalEffectSchema,
);
export type SessionGoal = InferRuntimeSchema<typeof sessionGoalSchema>;

export const goalChangedSchema = makeEffectRuntimeSchema(
  goalChangedEffectSchema,
);
export type GoalChanged = InferRuntimeSchema<typeof goalChangedSchema>;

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
