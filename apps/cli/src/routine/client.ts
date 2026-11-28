import {
  type LocalNodeRequestOptions,
  routineCreateConfirmParametersSchema,
  routineCreatePreviewParametersSchema,
  routineDisableConfirmParametersSchema,
  routineDisablePreviewParametersSchema,
  routineListParametersSchema,
  routineMoveConfirmParametersSchema,
  routineMovePreviewParametersSchema,
  routineRunConfirmParametersSchema,
  routineRunsParametersSchema,
  routineShowParametersSchema,
  routineTransitionParametersSchema,
  routineTriggerCreateConfirmParametersSchema,
  routineTriggerCreatePreviewParametersSchema,
  routineTriggerDisableParametersSchema,
  routineTriggerListParametersSchema,
  routineUpdateConfirmParametersSchema,
  routineUpdatePreviewParametersSchema,
} from "@maiaos/sdk";
import type { LocalNodeEffectClient } from "@maiaos/sdk/node/effect";
import type * as Effect from "effect/Effect";

import type {
  CliNodeOperations,
  ParameterSchema,
} from "../local-node/index.js";

/** The SDK operation a routine command calls, picked from the client. */
type Pick<TParameters, TValue> = (
  client: LocalNodeEffectClient,
) => (
  parameters: TParameters,
  options: LocalNodeRequestOptions,
) => Effect.Effect<TValue, unknown>;

const read =
  <TParameters, TValue>(
    schema: ParameterSchema<TParameters>,
    pick: Pick<TParameters, TValue>,
  ) =>
  (node: CliNodeOperations) =>
  (input: TParameters) =>
    node.runValidatedNodeOperation(
      input,
      schema,
      (client, parameters, options) => pick(client)(parameters, options),
    );

/** Changes carry their command ID, so an unknown outcome names what to reconcile. */
const change =
  <TParameters extends { readonly commandId: string }, TValue>(
    schema: ParameterSchema<TParameters>,
    pick: Pick<TParameters, TValue>,
  ) =>
  (node: CliNodeOperations) =>
  (input: TParameters) =>
    node.runValidatedNodeOperation(
      input,
      schema,
      (client, parameters, options) => pick(client)(parameters, options),
      { commandId: input.commandId },
    );

const OPERATIONS = {
  confirmRoutineCreate: change(
    routineCreateConfirmParametersSchema,
    (client) => client.confirmRoutineCreate,
  ),
  confirmRoutineDisable: change(
    routineDisableConfirmParametersSchema,
    (client) => client.confirmRoutineDisable,
  ),
  confirmRoutineMove: change(
    routineMoveConfirmParametersSchema,
    (client) => client.confirmRoutineMove,
  ),
  confirmRoutineRun: change(
    routineRunConfirmParametersSchema,
    (client) => client.confirmRoutineRun,
  ),
  confirmRoutineTriggerCreate: change(
    routineTriggerCreateConfirmParametersSchema,
    (client) => client.confirmRoutineTriggerCreate,
  ),
  confirmRoutineUpdate: change(
    routineUpdateConfirmParametersSchema,
    (client) => client.confirmRoutineUpdate,
  ),
  disableRoutineTrigger: change(
    routineTriggerDisableParametersSchema,
    (client) => client.disableRoutineTrigger,
  ),
  listRoutineRuns: read(
    routineRunsParametersSchema,
    (client) => client.listRoutineRuns,
  ),
  listRoutines: read(
    routineListParametersSchema,
    (client) => client.listRoutines,
  ),
  listRoutineTriggers: read(
    routineTriggerListParametersSchema,
    (client) => client.listRoutineTriggers,
  ),
  pauseRoutine: change(
    routineTransitionParametersSchema,
    (client) => client.pauseRoutine,
  ),
  previewRoutineCreate: read(
    routineCreatePreviewParametersSchema,
    (client) => client.previewRoutineCreate,
  ),
  previewRoutineDisable: read(
    routineDisablePreviewParametersSchema,
    (client) => client.previewRoutineDisable,
  ),
  previewRoutineMove: read(
    routineMovePreviewParametersSchema,
    (client) => client.previewRoutineMove,
  ),
  previewRoutineRun: read(
    routineTransitionParametersSchema,
    (client) => client.previewRoutineRun,
  ),
  previewRoutineTriggerCreate: read(
    routineTriggerCreatePreviewParametersSchema,
    (client) => client.previewRoutineTriggerCreate,
  ),
  previewRoutineUpdate: read(
    routineUpdatePreviewParametersSchema,
    (client) => client.previewRoutineUpdate,
  ),
  resumeRoutine: change(
    routineTransitionParametersSchema,
    (client) => client.resumeRoutine,
  ),
  showRoutine: read(
    routineShowParametersSchema,
    (client) => client.showRoutine,
  ),
};

/** Every routine operation goes through the public SDK. */
export const makeRoutineCliClient = (node: CliNodeOperations) => ({
  confirmRoutineCreate: OPERATIONS.confirmRoutineCreate(node),
  confirmRoutineDisable: OPERATIONS.confirmRoutineDisable(node),
  confirmRoutineMove: OPERATIONS.confirmRoutineMove(node),
  confirmRoutineRun: OPERATIONS.confirmRoutineRun(node),
  confirmRoutineTriggerCreate: OPERATIONS.confirmRoutineTriggerCreate(node),
  confirmRoutineUpdate: OPERATIONS.confirmRoutineUpdate(node),
  disableRoutineTrigger: OPERATIONS.disableRoutineTrigger(node),
  listRoutineRuns: OPERATIONS.listRoutineRuns(node),
  listRoutines: OPERATIONS.listRoutines(node),
  listRoutineTriggers: OPERATIONS.listRoutineTriggers(node),
  pauseRoutine: OPERATIONS.pauseRoutine(node),
  previewRoutineCreate: OPERATIONS.previewRoutineCreate(node),
  previewRoutineDisable: OPERATIONS.previewRoutineDisable(node),
  previewRoutineMove: OPERATIONS.previewRoutineMove(node),
  previewRoutineRun: OPERATIONS.previewRoutineRun(node),
  previewRoutineTriggerCreate: OPERATIONS.previewRoutineTriggerCreate(node),
  previewRoutineUpdate: OPERATIONS.previewRoutineUpdate(node),
  resumeRoutine: OPERATIONS.resumeRoutine(node),
  showRoutine: OPERATIONS.showRoutine(node),
});

export type RoutineCliDependencies = ReturnType<typeof makeRoutineCliClient>;
