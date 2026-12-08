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
import {
  commitMove,
  commitUpdate,
  type EditContext,
  editIdentity,
  type MoveConfirmRequest,
  previewMove,
  previewUpdate,
  type UpdateConfirmRequest,
} from "./edit.js";
import {
  listFires,
  manualFireIdOf,
  recentFires,
  recordRequestedFire,
} from "./fires.js";
import {
  type CreateConfirmRequest,
  previewCreate,
  requireLiveCapacity,
  requireTemplateTargets,
} from "./preview.js";
import { parseJsonObject, type RoutineStoreContext } from "./proof.js";
import { listRoutines, readRoutine } from "./record.js";
import {
  commitTriggerCreate,
  commitTriggerDisable,
  listTriggers,
  previewTriggerCreate,
  type TriggerConfirmRequest,
  triggerCreateIdentity,
  triggerDisableIdentity,
  type TriggerDisableRequest,
} from "./trigger.js";

/** The store's read of the executor a template names, for the check before a preview. */
export {
  fireExecutor,
  requireRoutineCreate,
  templateExecutor,
} from "./preview.js";

type ShowRequest = Extract<RoutineRequest, { method: "routine.show" }>;

/** A run's receipt targets its fire, so the routine's own revision never moves. */
const FIRE_TARGET = "routine_fire";

/** Spends the run's proof, then records its manual fire against the routine's previewed revision. */
const recordRunFire = (
  context: RoutineStoreContext,
  request: RunConfirmRequest,
) => {
  const { actorId, database, now } = context;
  const { commandId, expectedRevision, routineId } = request.parameters;
  spendConfirmationProof(context, request);
  return recordRequestedFire(database, {
    expectedRevision,
    fireId: manualFireIdOf(actorId, commandId),
    kind: "manual",
    now,
    routine: readRoutine(database, routineId),
  });
};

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
    const fire = recordRunFire(context, request);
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

/** A retried update or move returns its first receipt and writes nothing again. */
const confirmEdit = (
  context: EditContext,
  request: MoveConfirmRequest | UpdateConfirmRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      editIdentity(context.actorId, request),
    ) ??
      (request.method === "routine.update.confirm"
        ? commitUpdate(context, request)
        : commitMove(context, request)),
  );

const confirmTriggerCreate = (
  context: RoutineStoreContext,
  request: TriggerConfirmRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      triggerCreateIdentity(context.actorId, request),
    ) ?? commitTriggerCreate(context, request),
  );

const disableTrigger = (
  context: RoutineStoreContext,
  request: TriggerDisableRequest,
): RoutineResult =>
  resultFromCommand(
    request.parameters.commandId,
    findPersistedCommand(
      context.database,
      triggerDisableIdentity(context.actorId, request),
    ) ?? commitTriggerDisable(context, request),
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

type TriggerRequest = Extract<
  RoutineRequest,
  { method: `routine.trigger.${string}` }
>;

const executeTriggerRequest = (
  context: RoutineStoreContext,
  request: TriggerRequest,
): RoutineResult => {
  switch (request.method) {
    case "routine.trigger.list":
      return parseRoutineResult(
        listTriggers(context.database, request.parameters.routineId),
      );
    case "routine.trigger.create.preview":
      return previewTriggerCreate(context, request);
    case "routine.trigger.create.confirm":
      return confirmTriggerCreate(context, request);
    case "routine.trigger.disable":
      return disableTrigger(context, request);
  }
};

type ReadRequest = Extract<
  RoutineRequest,
  { method: "routine.list" | "routine.runs" | "routine.show" }
>;

const executeReadRequest = (
  context: RoutineStoreContext,
  request: ReadRequest,
): RoutineResult => {
  switch (request.method) {
    case "routine.list":
      return parseRoutineResult(listRoutines(context.database, request));
    case "routine.runs":
      return parseRoutineResult(listFires(context.database, request));
    case "routine.show":
      return parseRoutineResult(showRoutine(context, request));
  }
};

type EditRequest = Extract<
  RoutineRequest,
  { method: `routine.move.${string}` | `routine.update.${string}` }
>;

const isEditRequest = (request: RoutineRequest): request is EditRequest =>
  /^routine\.(?:move|update)\./u.test(request.method);

/** An edit applies the create's own checks to where the routine lands. */
const executeEditRequest = (
  context: RoutineStoreContext,
  request: EditRequest,
): RoutineResult => {
  const edit = {
    ...context,
    requireCapacity: requireLiveCapacity,
    requireTargets: requireTemplateTargets,
  };
  switch (request.method) {
    case "routine.update.preview":
      return previewUpdate(edit, request);
    case "routine.move.preview":
      return previewMove(edit, request);
    case "routine.update.confirm":
    case "routine.move.confirm":
      return confirmEdit(edit, request);
  }
};

const executeParsedRequest = (
  context: RoutineStoreContext,
  request: RoutineRequest,
): RoutineResult => {
  if (isEditRequest(request)) return executeEditRequest(context, request);
  switch (request.method) {
    case "routine.list":
    case "routine.runs":
    case "routine.show":
      return executeReadRequest(context, request);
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
    case "routine.trigger.list":
    case "routine.trigger.create.preview":
    case "routine.trigger.create.confirm":
    case "routine.trigger.disable":
      return executeTriggerRequest(context, request);
  }
};

export const executeRoutineStoreRequest = (
  context: RoutineStoreContext,
  raw: RoutineRequest,
): RoutineResult => executeParsedRequest(context, parseRoutineRequest(raw));
