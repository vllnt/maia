import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type { InferRuntimeSchema } from "../runtime-schema/index.js";

import {
  routineCreateConfirmParametersEffectSchema,
  routineCreateConfirmResultEffectSchema,
  routineCreatePreviewParametersEffectSchema,
  routineCreatePreviewResultEffectSchema,
  routineCronScheduleEffectSchema,
  routineDisableConfirmParametersEffectSchema,
  routineDisableConfirmResultEffectSchema,
  routineDisablePreviewParametersEffectSchema,
  routineDisablePreviewResultEffectSchema,
  routineEffectSchema,
  routineEventScheduleEffectSchema,
  routineFireEffectSchema,
  routineIntervalScheduleEffectSchema,
  routineListParametersEffectSchema,
  routineListResultEffectSchema,
  routineMoveConfirmParametersEffectSchema,
  routineMoveConfirmResultEffectSchema,
  routineMovePreviewParametersEffectSchema,
  routineMovePreviewResultEffectSchema,
  routineOnceScheduleEffectSchema,
  routinePauseResultEffectSchema,
  routineResumeResultEffectSchema,
  routineRunConfirmParametersEffectSchema,
  routineRunConfirmResultEffectSchema,
  routineRunPreviewResultEffectSchema,
  routineRunsParametersEffectSchema,
  routineRunsResultEffectSchema,
  routineScheduleEffectSchema,
  routineShowParametersEffectSchema,
  routineShowResultEffectSchema,
  routineTemplateEffectSchema,
  routineTransitionParametersEffectSchema,
  routineTriggerCreateConfirmParametersEffectSchema,
  routineTriggerCreateConfirmResultEffectSchema,
  routineTriggerCreatePreviewParametersEffectSchema,
  routineTriggerCreatePreviewResultEffectSchema,
  routineTriggerDisableParametersEffectSchema,
  routineTriggerDisableResultEffectSchema,
  routineTriggerEffectSchema,
  routineTriggerFilterEffectSchema,
  routineTriggerListParametersEffectSchema,
  routineTriggerListResultEffectSchema,
  routineUpdateConfirmParametersEffectSchema,
  routineUpdateConfirmResultEffectSchema,
  routineUpdatePreviewParametersEffectSchema,
  routineUpdatePreviewResultEffectSchema,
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
export const routineCronScheduleSchema = makeEffectRuntimeSchema(
  routineCronScheduleEffectSchema,
);
export type RoutineCronSchedule = InferRuntimeSchema<
  typeof routineCronScheduleSchema
>;
export const routineEventScheduleSchema = makeEffectRuntimeSchema(
  routineEventScheduleEffectSchema,
);
export type RoutineEventSchedule = InferRuntimeSchema<
  typeof routineEventScheduleSchema
>;
export const routineOnceScheduleSchema = makeEffectRuntimeSchema(
  routineOnceScheduleEffectSchema,
);
export type RoutineOnceSchedule = InferRuntimeSchema<
  typeof routineOnceScheduleSchema
>;
export const routineIntervalScheduleSchema = makeEffectRuntimeSchema(
  routineIntervalScheduleEffectSchema,
);
export type RoutineIntervalSchedule = InferRuntimeSchema<
  typeof routineIntervalScheduleSchema
>;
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
export const routineRunsParametersSchema = makeEffectRuntimeSchema(
  routineRunsParametersEffectSchema,
);
export type RoutineRunsParameters = InferRuntimeSchema<
  typeof routineRunsParametersSchema
>;
export const routineRunsResultSchema = makeEffectRuntimeSchema(
  routineRunsResultEffectSchema,
);
export type RoutineRunsResult = InferRuntimeSchema<
  typeof routineRunsResultSchema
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

/** An update changes a routine's prompt, schedule or Agent in place, after a preview. */
export const routineUpdatePreviewParametersSchema = makeEffectRuntimeSchema(
  routineUpdatePreviewParametersEffectSchema,
);
export type RoutineUpdatePreviewParameters = InferRuntimeSchema<
  typeof routineUpdatePreviewParametersSchema
>;
export const routineUpdatePreviewResultSchema = makeEffectRuntimeSchema(
  routineUpdatePreviewResultEffectSchema,
);
export type RoutineUpdatePreviewResult = InferRuntimeSchema<
  typeof routineUpdatePreviewResultSchema
>;
export const routineUpdateConfirmParametersSchema = makeEffectRuntimeSchema(
  routineUpdateConfirmParametersEffectSchema,
);
export type RoutineUpdateConfirmParameters = InferRuntimeSchema<
  typeof routineUpdateConfirmParametersSchema
>;
export const routineUpdateConfirmResultSchema = makeEffectRuntimeSchema(
  routineUpdateConfirmResultEffectSchema,
);
export type RoutineUpdateConfirmResult = InferRuntimeSchema<
  typeof routineUpdateConfirmResultSchema
>;

/** A move takes a routine to another Project of the same container, after a preview. */
export const routineMovePreviewParametersSchema = makeEffectRuntimeSchema(
  routineMovePreviewParametersEffectSchema,
);
export type RoutineMovePreviewParameters = InferRuntimeSchema<
  typeof routineMovePreviewParametersSchema
>;
export const routineMovePreviewResultSchema = makeEffectRuntimeSchema(
  routineMovePreviewResultEffectSchema,
);
export type RoutineMovePreviewResult = InferRuntimeSchema<
  typeof routineMovePreviewResultSchema
>;
export const routineMoveConfirmParametersSchema = makeEffectRuntimeSchema(
  routineMoveConfirmParametersEffectSchema,
);
export type RoutineMoveConfirmParameters = InferRuntimeSchema<
  typeof routineMoveConfirmParametersSchema
>;
export const routineMoveConfirmResultSchema = makeEffectRuntimeSchema(
  routineMoveConfirmResultEffectSchema,
);
export type RoutineMoveConfirmResult = InferRuntimeSchema<
  typeof routineMoveConfirmResultSchema
>;

export const routineTriggerSchema = makeEffectRuntimeSchema(
  routineTriggerEffectSchema,
);
export type RoutineTrigger = InferRuntimeSchema<typeof routineTriggerSchema>;
export const routineTriggerFilterSchema = makeEffectRuntimeSchema(
  routineTriggerFilterEffectSchema,
);
export type RoutineTriggerFilter = InferRuntimeSchema<
  typeof routineTriggerFilterSchema
>;
export const routineTriggerListParametersSchema = makeEffectRuntimeSchema(
  routineTriggerListParametersEffectSchema,
);
export type RoutineTriggerListParameters = InferRuntimeSchema<
  typeof routineTriggerListParametersSchema
>;
export const routineTriggerListResultSchema = makeEffectRuntimeSchema(
  routineTriggerListResultEffectSchema,
);
export type RoutineTriggerListResult = InferRuntimeSchema<
  typeof routineTriggerListResultSchema
>;
export const routineTriggerCreatePreviewParametersSchema =
  makeEffectRuntimeSchema(routineTriggerCreatePreviewParametersEffectSchema);
export type RoutineTriggerCreatePreviewParameters = InferRuntimeSchema<
  typeof routineTriggerCreatePreviewParametersSchema
>;
export const routineTriggerCreatePreviewResultSchema = makeEffectRuntimeSchema(
  routineTriggerCreatePreviewResultEffectSchema,
);
export type RoutineTriggerCreatePreviewResult = InferRuntimeSchema<
  typeof routineTriggerCreatePreviewResultSchema
>;
export const routineTriggerCreateConfirmParametersSchema =
  makeEffectRuntimeSchema(routineTriggerCreateConfirmParametersEffectSchema);
export type RoutineTriggerCreateConfirmParameters = InferRuntimeSchema<
  typeof routineTriggerCreateConfirmParametersSchema
>;
export const routineTriggerCreateConfirmResultSchema = makeEffectRuntimeSchema(
  routineTriggerCreateConfirmResultEffectSchema,
);
export type RoutineTriggerCreateConfirmResult = InferRuntimeSchema<
  typeof routineTriggerCreateConfirmResultSchema
>;
export const routineTriggerDisableParametersSchema = makeEffectRuntimeSchema(
  routineTriggerDisableParametersEffectSchema,
);
export type RoutineTriggerDisableParameters = InferRuntimeSchema<
  typeof routineTriggerDisableParametersSchema
>;
export const routineTriggerDisableResultSchema = makeEffectRuntimeSchema(
  routineTriggerDisableResultEffectSchema,
);
export type RoutineTriggerDisableResult = InferRuntimeSchema<
  typeof routineTriggerDisableResultSchema
>;

export {
  DEFAULT_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  MAX_ACTIVE_ROUTINE_TRIGGERS,
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_INTERVAL_MINUTES,
  MAX_ROUTINE_PAGE_SIZE,
  MAX_ROUTINE_PREVIEW_FIRES,
  MAX_ROUTINE_SHOWN_FIRES,
  MAX_ROUTINE_TRIGGER_BODY_BYTES,
  MAX_ROUTINE_TRIGGER_FILTERS,
  MAX_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  MAX_ROUTINE_TRIGGERS_SHOWN,
  MIN_ROUTINE_INTERVAL_MINUTES,
  ROUTINE_AGGREGATE_TYPE,
  ROUTINE_ERROR_CODES,
  ROUTINE_FIRE_REASONS,
  ROUTINE_SCHEMA_VERSION,
  ROUTINE_TRIGGER_HEADERS,
  ROUTINE_TRIGGER_PATH_PREFIX,
  ROUTINE_TRIGGER_SCHEMA_VERSION,
  type RoutineTriggerCall,
  type RoutineTriggerCallOutcome,
  routineTriggerPath,
} from "./policy.js";
