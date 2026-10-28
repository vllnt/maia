import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  routineCreateConfirmParametersEffectSchema,
  routineCreateConfirmResultEffectSchema,
  routineCreatePreviewParametersEffectSchema,
  routineCreatePreviewResultEffectSchema,
  routineDisableConfirmParametersEffectSchema,
  routineDisableConfirmResultEffectSchema,
  routineDisablePreviewParametersEffectSchema,
  routineDisablePreviewResultEffectSchema,
  routineEffectSchema,
  routineFireEffectSchema,
  routineListParametersEffectSchema,
  routineListResultEffectSchema,
  routinePauseResultEffectSchema,
  routineResumeResultEffectSchema,
  routineRunConfirmParametersEffectSchema,
  routineRunConfirmResultEffectSchema,
  routineRunPreviewResultEffectSchema,
  routineScheduleEffectSchema,
  routineShowParametersEffectSchema,
  routineShowResultEffectSchema,
  routineTemplateEffectSchema,
  routineTransitionParametersEffectSchema,
} from "./effect-schema.js";

export const routineSchema = makeEffectRuntimeSchema(routineEffectSchema);
export type Routine = InferRuntimeSchema<typeof routineSchema>;
export const routineFireSchema = makeEffectRuntimeSchema(
  routineFireEffectSchema,
);
export type RoutineFire = InferRuntimeSchema<typeof routineFireSchema>;
export const routineScheduleSchema = makeEffectRuntimeSchema(
  routineScheduleEffectSchema,
);
export type RoutineSchedule = InferRuntimeSchema<typeof routineScheduleSchema>;
export const routineTemplateSchema = makeEffectRuntimeSchema(
  routineTemplateEffectSchema,
);
export type RoutineTemplate = InferRuntimeSchema<typeof routineTemplateSchema>;

export const routineListParametersSchema = makeEffectRuntimeSchema(
  routineListParametersEffectSchema,
);
export type RoutineListParameters = InferRuntimeSchema<
  typeof routineListParametersSchema
>;
export const routineListResultSchema = makeEffectRuntimeSchema(
  routineListResultEffectSchema,
);
export type RoutineListResult = InferRuntimeSchema<
  typeof routineListResultSchema
>;
export const routineShowParametersSchema = makeEffectRuntimeSchema(
  routineShowParametersEffectSchema,
);
export type RoutineShowParameters = InferRuntimeSchema<
  typeof routineShowParametersSchema
>;
export const routineShowResultSchema = makeEffectRuntimeSchema(
  routineShowResultEffectSchema,
);
export type RoutineShowResult = InferRuntimeSchema<
  typeof routineShowResultSchema
>;
export const routineCreatePreviewParametersSchema = makeEffectRuntimeSchema(
  routineCreatePreviewParametersEffectSchema,
);
export type RoutineCreatePreviewParameters = InferRuntimeSchema<
  typeof routineCreatePreviewParametersSchema
>;
export const routineCreatePreviewResultSchema = makeEffectRuntimeSchema(
  routineCreatePreviewResultEffectSchema,
);
export type RoutineCreatePreviewResult = InferRuntimeSchema<
  typeof routineCreatePreviewResultSchema
>;
export const routineCreateConfirmParametersSchema = makeEffectRuntimeSchema(
  routineCreateConfirmParametersEffectSchema,
);
export type RoutineCreateConfirmParameters = InferRuntimeSchema<
  typeof routineCreateConfirmParametersSchema
>;
export const routineCreateConfirmResultSchema = makeEffectRuntimeSchema(
  routineCreateConfirmResultEffectSchema,
);
export type RoutineCreateConfirmResult = InferRuntimeSchema<
  typeof routineCreateConfirmResultSchema
>;
export const routineTransitionParametersSchema = makeEffectRuntimeSchema(
  routineTransitionParametersEffectSchema,
);
export type RoutineTransitionParameters = InferRuntimeSchema<
  typeof routineTransitionParametersSchema
>;
export const routinePauseResultSchema = makeEffectRuntimeSchema(
  routinePauseResultEffectSchema,
);
export type RoutinePauseResult = InferRuntimeSchema<
  typeof routinePauseResultSchema
>;
export const routineResumeResultSchema = makeEffectRuntimeSchema(
  routineResumeResultEffectSchema,
);
export type RoutineResumeResult = InferRuntimeSchema<
  typeof routineResumeResultSchema
>;
export const routineDisablePreviewParametersSchema = makeEffectRuntimeSchema(
  routineDisablePreviewParametersEffectSchema,
);
export type RoutineDisablePreviewParameters = InferRuntimeSchema<
  typeof routineDisablePreviewParametersSchema
>;
export const routineDisablePreviewResultSchema = makeEffectRuntimeSchema(
  routineDisablePreviewResultEffectSchema,
);
export type RoutineDisablePreviewResult = InferRuntimeSchema<
  typeof routineDisablePreviewResultSchema
>;
export const routineDisableConfirmParametersSchema = makeEffectRuntimeSchema(
  routineDisableConfirmParametersEffectSchema,
);
export type RoutineDisableConfirmParameters = InferRuntimeSchema<
  typeof routineDisableConfirmParametersSchema
>;
export const routineDisableConfirmResultSchema = makeEffectRuntimeSchema(
  routineDisableConfirmResultEffectSchema,
);
export type RoutineDisableConfirmResult = InferRuntimeSchema<
  typeof routineDisableConfirmResultSchema
>;

/** A run preview takes the transition input; its confirmation adds the proof. */
export const routineRunPreviewResultSchema = makeEffectRuntimeSchema(
  routineRunPreviewResultEffectSchema,
);
export type RoutineRunPreviewResult = InferRuntimeSchema<
  typeof routineRunPreviewResultSchema
>;
export const routineRunConfirmParametersSchema = makeEffectRuntimeSchema(
  routineRunConfirmParametersEffectSchema,
);
export type RoutineRunConfirmParameters = InferRuntimeSchema<
  typeof routineRunConfirmParametersSchema
>;
export const routineRunConfirmResultSchema = makeEffectRuntimeSchema(
  routineRunConfirmResultEffectSchema,
);
export type RoutineRunConfirmResult = InferRuntimeSchema<
  typeof routineRunConfirmResultSchema
>;

export {
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_PAGE_SIZE,
  MAX_ROUTINE_PREVIEW_FIRES,
  MAX_ROUTINE_SHOWN_FIRES,
  MIN_ROUTINE_INTERVAL_MINUTES,
  ROUTINE_ERROR_CODES,
  ROUTINE_FIRE_REASONS,
  ROUTINE_SCHEMA_VERSION,
} from "./policy.js";
