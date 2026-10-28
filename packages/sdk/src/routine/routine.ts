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
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunConfirmParameters,
  RoutineRunConfirmResult,
  RoutineRunPreviewResult,
  RoutineShowParameters,
  RoutineShowResult,
  RoutineTransitionParameters,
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
  readonly confirmRoutineRun: (
    parameters: RoutineRunConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineRunConfirmResult>;
  readonly listRoutines: (
    parameters: RoutineListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineListResult>;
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
  readonly previewRoutineRun: (
    parameters: RoutineTransitionParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<RoutineRunPreviewResult>;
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
  type RoutineDisableConfirmParameters,
  routineDisableConfirmParametersSchema,
  type RoutineDisableConfirmResult,
  type RoutineDisablePreviewParameters,
  routineDisablePreviewParametersSchema,
  type RoutineDisablePreviewResult,
  type RoutineFire,
  type RoutineListParameters,
  routineListParametersSchema,
  type RoutineListResult,
  type RoutinePauseResult,
  type RoutineResumeResult,
  type RoutineRunConfirmParameters,
  routineRunConfirmParametersSchema,
  type RoutineRunConfirmResult,
  type RoutineRunPreviewResult,
  type RoutineSchedule,
  routineSchema,
  type RoutineShowParameters,
  routineShowParametersSchema,
  type RoutineShowResult,
  type RoutineTemplate,
  type RoutineTransitionParameters,
  routineTransitionParametersSchema,
} from "@maiaos/protocol";
