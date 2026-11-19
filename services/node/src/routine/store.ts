import { MAX_ROUTINE_SHOWN_FIRES } from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import {
  commitCreate,
  commitTransition,
  createIdentity,
  previewConfirmed,
  type RunConfirmRequest,
  spendConfirmationProof,
  transitionIdentity,
  type TransitionRequest,
} from "./confirm.js";
import {
  parseRoutineRequest,
  parseRoutineResult,
  type RoutineRequest,
  type RoutineResult,
} from "./contract.js";
import { manualFireIdOf, recentFires, recordManualFire } from "./fires.js";
import {
  type CreateConfirmRequest,
  parseJsonObject,
  previewCreate,
  type RoutineStoreContext,
} from "./preview.js";
import { listRoutines, readRoutine } from "./record.js";

/** The store's read of the executor a template names, for the check before a preview. */
export { templateExecutor } from "./preview.js";

type ShowRequest = Extract<RoutineRequest, { method: "routine.show" }>;

/** A run's receipt targets its fire, so the routine's own revision never moves. */
const FIRE_TARGET = "routine_fire";

/**
 * One transaction spends the run's preview proof, reads the routine at the
 * previewed revision, records its manual fire under the verdict a cron fire
 * would get now, and the receipt. A refusal writes nothing and keeps the
 * proof, so a retry before it expires may reuse it.
 */
const commitRun = (
  context: RoutineStoreContext,
  request: RunConfirmRequest,
): PersistedCommandResult =>
  inImmediateTransaction(context.database, () => {
    const { actorId, database, now } = context;
    const { commandId, expectedRevision, routineId } = request.parameters;
    spendConfirmationProof(context, request);
    const fire = recordManualFire(database, {
      expectedRevision,
      fireId: manualFireIdOf(actorId, commandId),
      now,
      routine: readRoutine(database, routineId),
    });
    const event = { fireId: fire.id, routineId: fire.routineId };
    return commitCommandInCurrentTransaction(
      database,
      {
        ...transitionIdentity(actorId, request),
        aggregateId: fire.id,
        aggregateType: FIRE_TARGET,
        eventPayloadJson: JSON.stringify({ ...event, triggerKind: "manual" }),
        eventType: "routine.fire.recorded",
        resultJson: JSON.stringify({ fire, method: request.method }),
        targetId: fire.id,
        targetType: FIRE_TARGET,
      },
      now,
    );
  });

const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): RoutineResult =>
  parseRoutineResult({
    ...parseJsonObject(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });

const confirmCreate = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      createIdentity(context.actorId, request),
    ) ?? commitCreate(context, request),
  );

const transition = (
  context: RoutineStoreContext,
  request: TransitionRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      transitionIdentity(context.actorId, request),
    ) ?? commitTransition(context, request),
  );

const run = (
  context: RoutineStoreContext,
  request: RunConfirmRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      transitionIdentity(context.actorId, request),
    ) ?? commitRun(context, request),
  );

const showRoutine = (
  context: RoutineStoreContext,
  request: ShowRequest,
): RoutineResult => ({
  fires: recentFires(
    context.database,
    request.parameters.routineId,
    MAX_ROUTINE_SHOWN_FIRES,
  ),
  method: "routine.show",
  routine: readRoutine(context.database, request.parameters.routineId),
});

export const executeRoutineStoreRequest = (
  context: RoutineStoreContext,
  raw: RoutineRequest,
): RoutineResult => {
  const request = parseRoutineRequest(raw);
  switch (request.method) {
    case "routine.list":
      return parseRoutineResult(listRoutines(context.database, request));
    case "routine.show":
      return parseRoutineResult(showRoutine(context, request));
    case "routine.create.preview":
      return previewCreate(context, request);
    case "routine.create.confirm":
      return confirmCreate(context, request);
    case "routine.disable.preview":
    case "routine.run.preview":
      return previewConfirmed(context, request);
    case "routine.disable.confirm":
    case "routine.pause":
    case "routine.resume":
      return transition(context, request);
    case "routine.run.confirm":
      return run(context, request);
  }
};
