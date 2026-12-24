import {
  type Routine,
  ROUTINE_AGGREGATE_TYPE,
  ROUTINE_SCHEMA_VERSION,
  type RoutineCreatePreviewResult,
  routineSchema,
} from "@maiaos/protocol";

import { requireActiveProject } from "../../hold/index.js";
import {
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import {
  consumePreview,
  hash,
  insertRoutine,
  readPreview,
  requireFreshProof,
  type RoutineStoreContext,
} from "../base/index.js";
import { admitSchedule } from "../schedule/index.js";

import {
  createBinding,
  type CreateConfirmRequest,
  requireLiveCapacity,
  requireTemplateTargets,
} from "./preview.js";

/** Exact replay survives proof consumption and expiry, so it binds the request alone. */
export const createIdentity = (
  actorId: string,
  request: CreateConfirmRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      actorId,
      commandId: request.parameters.commandId,
      inputDigest: request.parameters.inputDigest,
      name: request.parameters.name,
      paused: request.parameters.paused === true,
      precheck: request.parameters.precheck,
      proof: request.parameters.proof,
      schedule: request.parameters.schedule,
      template: request.parameters.template,
    }),
  ),
});

const requireCreateProof = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
) => {
  const preview = readPreview(
    context.database,
    request.parameters.proof,
    "routine.create.preview",
  );
  requireFreshProof({
    binding: createBinding(context, request.parameters, preview.routineId),
    context,
    preview,
    request: request.parameters,
  });
  return preview;
};

const createdCommand = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
  routine: Routine,
): Omit<PersistedCommand, "expectedRevision"> => ({
  ...createIdentity(context.actorId, request),
  aggregateId: routine.id,
  aggregateType: ROUTINE_AGGREGATE_TYPE,
  eventPayloadJson: JSON.stringify({
    routineId: routine.id,
    schedule: routine.schedule,
    template: routine.template,
  }),
  eventType: "routine.created",
  resultJson: JSON.stringify({
    actorId: context.actorId,
    commandId: request.parameters.commandId,
    inputDigest: request.parameters.inputDigest,
    method: request.method,
    routine,
  }),
  targetId: routine.id,
  targetType: ROUTINE_AGGREGATE_TYPE,
});

/**
 * A routine created paused has no next fire until a resume schedules one, and
 * an event routine never has one: `firstSlot` is the cron schedule's first slot,
 * absent for an event schedule. Its template omits the mode unless the routine
 * continues, as every later read does.
 */
const newRoutine = (
  context: RoutineStoreContext,
  preview: RoutineCreatePreviewResult,
  firstSlot: string | undefined,
): Routine => {
  const paused = preview.paused === true;
  const { mode, ...template } = preview.template;
  return routineSchema.parse({
    confirmedBy: context.actorId,
    createdAt: context.now,
    id: preview.routineId,
    name: preview.name,
    ...(paused || firstSlot === undefined ? {} : { nextFireAt: firstSlot }),
    ...(preview.precheck === undefined
      ? {}
      : { precheck: { ...preview.precheck, digest: preview.precheckDigest } }),
    revision: "1",
    schedule: preview.schedule,
    schemaVersion: ROUTINE_SCHEMA_VERSION,
    state: paused ? "paused" : "active",
    template: mode === "continue" ? { ...template, mode } : template,
    updatedAt: context.now,
  });
};

/**
 * One transaction stores the routine, spends the proof and records the receipt
 * and event. The routine goes in after its own `routine.created` event, so an
 * event routine starts reading after it.
 */
export const commitCreate = (
  context: RoutineStoreContext,
  request: CreateConfirmRequest,
): PersistedCommandResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const preview = requireCreateProof(context, request);
    const [firstSlot] = admitSchedule(preview.schedule, context.now, 1);
    requireTemplateTargets(context.database, preview.template);
    requireActiveProject(context.database, preview.template.projectId);
    requireLiveCapacity(
      storeConnection(context.database),
      preview.template.projectId,
    );
    const routine = newRoutine(context, preview, firstSlot);
    consumePreview(context.database, request.parameters.proof);
    const committed = commitCommandInCurrentTransaction(
      context.database,
      createdCommand(context, request, routine),
      context.now,
    );
    insertRoutine(context.database, routine);
    return committed;
  });
