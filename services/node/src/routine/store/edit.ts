import type { DatabaseSync } from "node:sqlite";

import {
  type Routine,
  ROUTINE_AGGREGATE_TYPE,
  type RoutineMovePreviewResult,
  routineMovePreviewResultSchema,
  type RoutineSchedule,
  routineSchema,
  type RoutineUpdatePreviewResult,
  routineUpdatePreviewResultSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../../storage/transaction/index.js";
import type { RoutineRequest } from "../base/index.js";
import {
  hash,
  issuance,
  missing,
  retainPreview,
  routineConflict,
  spendProof,
} from "../base/index.js";
import {
  moveEventCursorToHead,
  readRoutine,
  type RoutineStoreContext,
  updateRoutineDefinition,
} from "../base/index.js";
import {
  admitSchedule,
  requirePrecheckOnTimeSchedule,
  scheduleBinding,
} from "../schedule/index.js";

/**
 * An edit's context: the store's, and the two checks a create applies to where
 * a routine lands, its template's targets and its Project's room. The store
 * hands them over, so an edit runs the create's own checks and this file
 * imports nothing of the create path.
 */
export type EditContext = RoutineStoreContext & {
  readonly requireCapacity: (store: StoreConnection, projectId: string) => void;
  readonly requireTargets: (
    database: DatabaseSync,
    template: Routine["template"],
  ) => void;
};

export type UpdatePreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.update.preview" }
>;
export type UpdateConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.update.confirm" }
>;
export type MovePreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.move.preview" }
>;
export type MoveConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.move.confirm" }
>;
type EditConfirmRequest = MoveConfirmRequest | UpdateConfirmRequest;
type UpdateInput = UpdatePreviewRequest["parameters"];
type MoveInput = MovePreviewRequest["parameters"];

/** The fields an update can name, in the order a receipt lists them. */
const UPDATE_FIELDS = ["agentId", "prompt", "schedule", "sessionId"] as const;

const invalid = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

/** The exact intent an update confirmation must repeat; a field it leaves out binds as left out. */
const updateBinding = (actorId: string, parameters: UpdateInput) => ({
  actorId,
  agentId: parameters.agentId,
  commandId: parameters.commandId,
  expectedRevision: parameters.expectedRevision,
  method: "routine.update.confirm",
  prompt: parameters.prompt,
  routineId: parameters.routineId,
  schedule:
    parameters.schedule === undefined
      ? undefined
      : scheduleBinding(parameters.schedule),
  sessionId: parameters.sessionId,
});

/** The exact intent a move confirmation must repeat. */
const moveBinding = (actorId: string, parameters: MoveInput) => ({
  actorId,
  commandId: parameters.commandId,
  expectedRevision: parameters.expectedRevision,
  method: "routine.move.confirm",
  projectId: parameters.projectId,
  routineId: parameters.routineId,
});

const bindingOf = (actorId: string, request: EditConfirmRequest) =>
  request.method === "routine.update.confirm"
    ? updateBinding(actorId, request.parameters)
    : moveBinding(actorId, request.parameters);

/** Exact replay survives proof consumption and expiry; a replay with another field, digest or proof conflicts. */
export const editIdentity = (actorId: string, request: EditConfirmRequest) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: hash(
    JSON.stringify({
      ...bindingOf(actorId, request),
      inputDigest: request.parameters.inputDigest,
      proof: request.parameters.proof,
    }),
  ),
});

const hasRequestedFire = (store: StoreConnection, routineId: string): boolean =>
  store
    .prepare(
      `SELECT 1 FROM routine_fires WHERE routine_id = ?
         AND trigger_kind IN ('manual', 'webhook') AND claimed_at IS NULL LIMIT 1`,
    )
    .get(routineId) !== undefined;

/**
 * An edit needs the revision the caller read and a clock not behind the
 * routine. A fire that is due, or requested and not yet claimed, reads the
 * routine at its claim, so the edit waits for that claim: the fire runs what
 * its routine held at the request, and a new schedule never drops the due
 * slot. A claimed fire holds its own copy of the template, so a
 * fire that is launching or running never delays an edit.
 */
const requireEditable = (
  context: RoutineStoreContext,
  current: Routine,
  expectedRevision: string,
): void => {
  if (current.revision !== expectedRevision || context.now < current.updatedAt)
    throw routineConflict("The routine cannot change at that revision.");
  if (
    (current.nextFireAt !== undefined && current.nextFireAt <= context.now) ||
    hasRequestedFire(storeConnection(context.database), current.id)
  )
    throw makeNodeRuntimeError(
      "routine_busy",
      `Routine ${current.id} has a fire waiting to start; change it after that fire starts.`,
      true,
    );
};

const sameSchedule = (left: RoutineSchedule, right: RoutineSchedule) =>
  JSON.stringify(scheduleBinding(left)) ===
  JSON.stringify(scheduleBinding(right));

/**
 * Each field an update names differs from what the routine holds, so a
 * confirmed update always changes it and an unchanged schedule never re-arms.
 * A routine that runs on a Connection or an executor has no Agent to replace,
 * and a routine that targets no Session has no target to replace.
 */
const requireChange = (current: Routine, parameters: UpdateInput): void => {
  const { agentId, prompt, schedule, sessionId } = parameters;
  const { id, template } = current;
  if (agentId !== undefined && template.agentId === undefined)
    throw invalid(
      `Routine ${id} runs no Agent; create a routine for the Agent instead.`,
    );
  if (sessionId !== undefined && template.sessionId === undefined)
    throw invalid(
      `Routine ${id} targets no Session; create a routine that targets the Session instead.`,
    );
  if (
    (agentId !== undefined && agentId === template.agentId) ||
    prompt === template.prompt ||
    (sessionId !== undefined && sessionId === template.sessionId) ||
    (schedule !== undefined && sameSchedule(schedule, current.schedule))
  )
    throw invalid(
      `Routine ${id} already holds a value the update names; name only what changes.`,
    );
};

/**
 * The next fire after an update. An unchanged schedule keeps its armed slot.
 * A new schedule arms its first slot after now on an active routine, and none
 * for an event schedule or a paused or disabled routine.
 */
const armedAfter = (
  context: RoutineStoreContext,
  current: Routine,
  schedule: RoutineSchedule | undefined,
): string | undefined => {
  if (schedule === undefined) return current.nextFireAt;
  requirePrecheckOnTimeSchedule({ precheck: current.precheck, schedule });
  const [first] = admitSchedule(schedule, context.now, 1);
  return current.state === "active" ? first : undefined;
};

type UpdateChanges = RoutineUpdatePreviewResult["changes"];

const changesOf = (
  current: Routine,
  parameters: UpdateInput,
  nextFireAt: string | undefined,
): UpdateChanges => {
  const { agentId, prompt, schedule, sessionId } = parameters;
  const { template } = current;
  return {
    ...(sessionId === undefined || template.sessionId === undefined
      ? {}
      : { sessionId: { after: sessionId, before: template.sessionId } }),
    ...(agentId === undefined || template.agentId === undefined
      ? {}
      : { agentId: { after: agentId, before: template.agentId } }),
    ...(prompt === undefined
      ? {}
      : { prompt: { after: prompt, before: template.prompt } }),
    ...(schedule === undefined
      ? {}
      : {
          schedule: {
            after: schedule,
            before: current.schedule,
            ...(nextFireAt === undefined ? {} : { nextFireAt }),
          },
        }),
  };
};

const nextRevision = (current: Routine): string =>
  advanceSignedSqliteInteger(BigInt(current.revision)).toString();

/** The template an update leaves: each field it names replaces the routine's own. */
const templateAfter = (
  { template }: Routine,
  { agentId, prompt, sessionId }: UpdateInput,
): Routine["template"] => ({
  ...template,
  ...(agentId === undefined ? {} : { agentId }),
  ...(prompt === undefined ? {} : { prompt }),
  ...(sessionId === undefined ? {} : { sessionId }),
});

/**
 * The routine an update leaves and what it changes. The state stays: an update
 * never resumes or enables a routine. A new Agent is one the routine's own
 * Project holds and a Session can start, and a new target is a live Session
 * of that Project, as a create requires.
 */
const updated = (
  context: EditContext,
  current: Routine,
  parameters: UpdateInput,
): { readonly changes: UpdateChanges; readonly routine: Routine } => {
  const { agentId, expectedRevision, schedule, sessionId } = parameters;
  const { nextFireAt: _previous, ...rest } = current;
  requireEditable(context, current, expectedRevision);
  requireChange(current, parameters);
  const nextFireAt = armedAfter(context, current, schedule);
  const template = templateAfter(current, parameters);
  if (agentId !== undefined || sessionId !== undefined)
    context.requireTargets(context.database, template);
  return {
    changes: changesOf(current, parameters, nextFireAt),
    routine: routineSchema.parse({
      ...rest,
      ...(nextFireAt === undefined ? {} : { nextFireAt }),
      revision: nextRevision(current),
      schedule: schedule ?? current.schedule,
      template,
      updatedAt: context.now,
    }),
  };
};

/** A person previews the before and after of each field an update names; the preview changes nothing. */
export const previewUpdate = (
  context: EditContext,
  request: UpdatePreviewRequest,
): RoutineUpdatePreviewResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const { method, parameters } = request;
    const current = readRoutine(
      storeConnection(context.database),
      parameters.routineId,
    );
    const value = routineUpdatePreviewResultSchema.parse({
      ...parameters,
      ...issuance(context, updateBinding(context.actorId, parameters)),
      changes: updated(context, current, parameters).changes,
      method,
      name: current.name,
    });
    retainPreview(context.database, value);
    return value;
  });

/** The journal entry of an edit: its receipt names the routine and the actor, never the prompt. */
const editCommand = (
  context: RoutineStoreContext,
  request: EditConfirmRequest,
  entry: {
    readonly event: Record<string, unknown>;
    readonly eventType: string;
    readonly result: Record<string, unknown>;
    readonly routine: Routine;
  },
) => {
  const { event, eventType, result, routine } = entry;
  return {
    ...editIdentity(context.actorId, request),
    aggregateId: routine.id,
    aggregateType: ROUTINE_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({ ...event, routineId: routine.id }),
    eventType,
    resultJson: JSON.stringify({ ...result, method: request.method, routine }),
    targetId: routine.id,
    targetType: ROUTINE_AGGREGATE_TYPE,
  };
};

/** Spends an update's proof, then checks the update again as its preview did. */
const provenUpdate = (
  context: EditContext,
  parameters: UpdateConfirmRequest["parameters"],
): Routine => {
  const { actorId, database } = context;
  spendProof(context, {
    binding: updateBinding(actorId, parameters),
    method: "routine.update.preview",
    parameters,
  });
  const current = readRoutine(storeConnection(database), parameters.routineId);
  return updated(context, current, parameters).routine;
};

/**
 * One transaction spends the proof, checks the update again as its preview
 * did, compare-and-sets the routine and records the receipt and the
 * `routine.updated` event. A routine that takes a new event schedule starts
 * reading the journal after that event.
 */
export const commitUpdate = (
  context: EditContext,
  request: UpdateConfirmRequest,
): PersistedCommandResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const { database, now } = context;
    const { parameters } = request;
    const routine = provenUpdate(context, parameters);
    const changed = UPDATE_FIELDS.filter(
      (field) => parameters[field] !== undefined,
    );
    updateRoutineDefinition(database, routine, parameters.expectedRevision);
    const committed = commitCommandInCurrentTransaction(
      database,
      editCommand(context, request, {
        event: { changed },
        eventType: "routine.updated",
        result: { changed },
        routine,
      }),
      now,
    );
    if (parameters.schedule !== undefined)
      moveEventCursorToHead(database, routine.id);
    return committed;
  });

const decodeContainer = Schema.decodeUnknownSync(
  Schema.Struct({ containerId: Schema.String }),
);

/** The container a Project belongs to, or nothing for an unknown Project. */
const containerOf = (
  store: StoreConnection,
  projectId: string,
): string | undefined => {
  const row = store
    .prepare(
      "SELECT container_id AS containerId FROM projects WHERE project_id = ?",
    )
    .get(projectId);
  return row === undefined ? undefined : decodeContainer(row).containerId;
};

/** A routine moves to a Project that exists and shares its container. */
const requireSameContainer = (
  store: StoreConnection,
  from: string,
  to: string,
): void => {
  const destination = containerOf(store, to);
  if (destination === undefined) throw missing(`Project ${to}`);
  if (destination !== containerOf(store, from))
    throw invalid(
      `Project ${to} belongs to another container; a routine moves inside its own.`,
    );
};

/**
 * The routine a move leaves in its destination. The destination is another
 * Project of the same container that passes what a create checks there: the
 * Project exists, the template's Agent or Connection serves it, and it has
 * room for one more live routine. A precheck names script files of its own
 * Project's Workspace, so a routine with one stays. The state, the schedule
 * and the armed slot stay as they are.
 */
const moved = (
  context: EditContext,
  current: Routine,
  parameters: MoveInput,
): Routine => {
  const { database, now, requireCapacity, requireTargets } = context;
  const { expectedRevision, projectId } = parameters;
  const from = current.template.projectId;
  const template = { ...current.template, projectId };
  requireEditable(context, current, expectedRevision);
  if (projectId === from)
    throw invalid(`Routine ${current.id} is already in Project ${projectId}.`);
  requireSameContainer(storeConnection(database), from, projectId);
  if (current.precheck !== undefined)
    throw invalid(
      `Routine ${current.id} has a precheck, which names script files of Project ${from}; it stays there.`,
    );
  requireTargets(database, template);
  if (current.state !== "disabled")
    requireCapacity(storeConnection(database), projectId);
  return routineSchema.parse({
    ...current,
    revision: nextRevision(current),
    template,
    updatedAt: now,
  });
};

const decodeCount = Schema.decodeUnknownSync(
  Schema.Struct({ value: Schema.BigInt }),
);

const countOf = (store: StoreConnection, sql: string, routineId: string) =>
  Number(decodeCount(store.prepare(sql).get(routineId)).value);

/** What stays attached to a moved routine: its recorded fires and its active triggers. */
const attachedTo = (store: StoreConnection, routineId: string) => ({
  fires: countOf(
    store,
    "SELECT COUNT(*) AS value FROM routine_fires WHERE routine_id = ?",
    routineId,
  ),
  triggers: countOf(
    store,
    "SELECT COUNT(*) AS value FROM routine_triggers WHERE routine_id = ? AND state = 'active'",
    routineId,
  ),
});

/**
 * A person previews the Project a routine leaves, the one it goes to and what
 * stays attached to it: its active triggers and the fires of its run history,
 * which name the routine and no Project. The preview changes nothing.
 */
export const previewMove = (
  context: EditContext,
  request: MovePreviewRequest,
): RoutineMovePreviewResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const { actorId, database } = context;
    const { method, parameters } = request;
    const current = readRoutine(
      storeConnection(database),
      parameters.routineId,
    );
    moved(context, current, parameters);
    const value = routineMovePreviewResultSchema.parse({
      ...parameters,
      ...issuance(context, moveBinding(actorId, parameters)),
      fromProjectId: current.template.projectId,
      method,
      moves: attachedTo(storeConnection(database), current.id),
      name: current.name,
    });
    retainPreview(database, value);
    return value;
  });

/**
 * One transaction spends the proof, checks the move again as its preview did,
 * compare-and-sets the routine's Project and records the receipt and the
 * `routine.moved` event.
 */
export const commitMove = (
  context: EditContext,
  request: MoveConfirmRequest,
): PersistedCommandResult =>
  storeConnection(context.database).inImmediateTransaction(() => {
    const { actorId, database, now } = context;
    const { parameters } = request;
    spendProof(context, {
      binding: moveBinding(actorId, parameters),
      method: "routine.move.preview",
      parameters,
    });
    const current = readRoutine(
      storeConnection(database),
      parameters.routineId,
    );
    const fromProjectId = current.template.projectId;
    const routine = moved(context, current, parameters);
    updateRoutineDefinition(database, routine, parameters.expectedRevision);
    return commitCommandInCurrentTransaction(
      database,
      editCommand(context, request, {
        event: { fromProjectId, toProjectId: parameters.projectId },
        eventType: "routine.moved",
        result: { fromProjectId },
        routine,
      }),
      now,
    );
  });
