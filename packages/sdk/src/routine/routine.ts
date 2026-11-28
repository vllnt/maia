import type {
  RoutineCreateConfirmParameters,
  RoutineCreateConfirmResult,
  RoutineCreatePreviewParameters,
  RoutineCreatePreviewResult,
  RoutineDisableConfirmParameters,
  RoutineDisableConfirmResult,
  RoutineDisablePreviewParameters,
  RoutineDisablePreviewResult,
  RoutineListParameters,
  RoutineListResult,
  RoutineMoveConfirmParameters,
  RoutineMoveConfirmResult,
  RoutineMovePreviewParameters,
  RoutineMovePreviewResult,
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunConfirmParameters,
  RoutineRunConfirmResult,
  RoutineRunPreviewResult,
  RoutineRunsParameters,
  RoutineRunsResult,
  RoutineShowParameters,
  RoutineShowResult,
  RoutineTransitionParameters,
  RoutineTriggerCreateConfirmParameters,
  RoutineTriggerCreateConfirmResult,
  RoutineTriggerCreatePreviewParameters,
  RoutineTriggerCreatePreviewResult,
  RoutineTriggerDisableParameters,
  RoutineTriggerDisableResult,
  RoutineTriggerListParameters,
  RoutineTriggerListResult,
  RoutineUpdateConfirmParameters,
  RoutineUpdateConfirmResult,
  RoutineUpdatePreviewParameters,
  RoutineUpdatePreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeRoutineOperations } from "./effect.js";

export type RoutineClient = {
  readonly confirmRoutineCreate: (
    parameters: RoutineCreateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineCreateConfirmResult>;
  readonly confirmRoutineDisable: (
    parameters: RoutineDisableConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineDisableConfirmResult>;
  readonly confirmRoutineMove: (
    parameters: RoutineMoveConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineMoveConfirmResult>;
  readonly confirmRoutineRun: (
    parameters: RoutineRunConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineRunConfirmResult>;
  readonly confirmRoutineTriggerCreate: (
    parameters: RoutineTriggerCreateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineTriggerCreateConfirmResult>;
  readonly confirmRoutineUpdate: (
    parameters: RoutineUpdateConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineUpdateConfirmResult>;
  readonly disableRoutineTrigger: (
    parameters: RoutineTriggerDisableParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineTriggerDisableResult>;
  readonly listRoutineRuns: (
    parameters: RoutineRunsParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineRunsResult>;
  readonly listRoutines: (
    parameters: RoutineListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineListResult>;
  readonly listRoutineTriggers: (
    parameters: RoutineTriggerListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineTriggerListResult>;
  readonly pauseRoutine: (
    parameters: RoutineTransitionParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutinePauseResult>;
  readonly previewRoutineCreate: (
    parameters: RoutineCreatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineCreatePreviewResult>;
  readonly previewRoutineDisable: (
    parameters: RoutineDisablePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineDisablePreviewResult>;
  readonly previewRoutineMove: (
    parameters: RoutineMovePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineMovePreviewResult>;
  readonly previewRoutineRun: (
    parameters: RoutineTransitionParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineRunPreviewResult>;
  readonly previewRoutineTriggerCreate: (
    parameters: RoutineTriggerCreatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineTriggerCreatePreviewResult>;
  readonly previewRoutineUpdate: (
    parameters: RoutineUpdatePreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineUpdatePreviewResult>;
  readonly resumeRoutine: (
    parameters: RoutineTransitionParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineResumeResult>;
  readonly showRoutine: (
    parameters: RoutineShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineShowResult>;
};

export const makeRoutineClient = (request: LocalNodeRequester): RoutineClient =>
  toPromiseClient<RoutineClient>(
    makeRoutineOperations(fromPromiseRequester(request)),
  );

export {
  DEFAULT_ROUTINE_TRIGGER_RATE_PER_MINUTE,
  MAX_LIVE_ROUTINES_PER_PROJECT,
  MAX_ROUTINE_PAGE_SIZE,
  MAX_ROUTINE_PREVIEW_FIRES,
  MAX_ROUTINE_SHOWN_FIRES,
  MIN_ROUTINE_INTERVAL_MINUTES,
  type Routine,
  ROUTINE_ERROR_CODES,
  ROUTINE_FIRE_REASONS,
  type RoutineCreateConfirmParameters,
  routineCreateConfirmParametersSchema,
  type RoutineCreateConfirmResult,
  type RoutineCreatePreviewParameters,
  routineCreatePreviewParametersSchema,
  type RoutineCreatePreviewResult,
  type RoutineCronSchedule,
  routineCronScheduleSchema,
  type RoutineDisableConfirmParameters,
  routineDisableConfirmParametersSchema,
  type RoutineDisableConfirmResult,
  type RoutineDisablePreviewParameters,
  routineDisablePreviewParametersSchema,
  type RoutineDisablePreviewResult,
  type RoutineEventSchedule,
  routineEventScheduleSchema,
  type RoutineFire,
  type RoutineIntervalSchedule,
  routineIntervalScheduleSchema,
  type RoutineListParameters,
  routineListParametersSchema,
  type RoutineListResult,
  type RoutineMoveConfirmParameters,
  routineMoveConfirmParametersSchema,
  type RoutineMoveConfirmResult,
  type RoutineMovePreviewParameters,
  routineMovePreviewParametersSchema,
  type RoutineMovePreviewResult,
  type RoutineOnceSchedule,
  routineOnceScheduleSchema,
  type RoutinePauseResult,
  type RoutineResumeResult,
  type RoutineRunConfirmParameters,
  routineRunConfirmParametersSchema,
  type RoutineRunConfirmResult,
  type RoutineRunPreviewResult,
  type RoutineRunsParameters,
  routineRunsParametersSchema,
  type RoutineRunsResult,
  type RoutineSchedule,
  routineScheduleSchema,
  routineSchema,
  type RoutineShowParameters,
  routineShowParametersSchema,
  type RoutineShowResult,
  type RoutineTemplate,
  type RoutineTransitionParameters,
  routineTransitionParametersSchema,
  type RoutineTrigger,
  type RoutineTriggerCreateConfirmParameters,
  routineTriggerCreateConfirmParametersSchema,
  type RoutineTriggerCreateConfirmResult,
  type RoutineTriggerCreatePreviewParameters,
  routineTriggerCreatePreviewParametersSchema,
  type RoutineTriggerCreatePreviewResult,
  type RoutineTriggerDisableParameters,
  routineTriggerDisableParametersSchema,
  type RoutineTriggerDisableResult,
  type RoutineTriggerFilter,
  type RoutineTriggerListParameters,
  routineTriggerListParametersSchema,
  type RoutineTriggerListResult,
  routineTriggerPath,
  type RoutineUpdateConfirmParameters,
  routineUpdateConfirmParametersSchema,
  type RoutineUpdateConfirmResult,
  type RoutineUpdatePreviewParameters,
  routineUpdatePreviewParametersSchema,
  type RoutineUpdatePreviewResult,
} from "@maiaos/protocol";
