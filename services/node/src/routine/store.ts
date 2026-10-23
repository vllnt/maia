import { MAX_ROUTINE_SHOWN_FIRES } from "@maiaos/protocol";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import {
  commitCreate,
  commitTransition,
  createIdentity,
  previewDisable,
  transitionIdentity,
  type TransitionRequest,
} from "./confirm.js";
import {
  parseRoutineRequest,
  parseRoutineResult,
  type RoutineRequest,
  type RoutineResult,
} from "./contract.js";
import { recentFires } from "./fires.js";
import {
  type CreateConfirmRequest,
  parseJsonObject,
  previewCreate,
  type RoutineStoreContext,
} from "./preview.js";
import { listRoutines, readRoutine } from "./record.js";

type ShowRequest = Extract<RoutineRequest, { method: "routine.show" }>;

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
      return previewDisable(context, request);
    case "routine.disable.confirm":
    case "routine.pause":
    case "routine.resume":
      return transition(context, request);
  }
};
