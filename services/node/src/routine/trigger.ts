import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  MAX_ACTIVE_ROUTINE_TRIGGERS,
  MAX_ROUTINE_TRIGGERS_SHOWN,
  ROUTINE_TRIGGER_SCHEMA_VERSION,
  type RoutineTrigger,
  type RoutineTriggerCreatePreviewResult,
  type RoutineTriggerListResult,
  routineTriggerSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  commitCommandInCurrentTransaction,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { parseRoutineResult, type RoutineRequest } from "./contract.js";
import {
  hash,
  issuance,
  retainPreview,
  routineConflict,
  spendProof,
} from "./proof.js";
import { readRoutine, type RoutineStoreContext } from "./record.js";

export const TRIGGER_AGGREGATE_TYPE = "routine_trigger";

export type TriggerPreviewRequest = Extract<
  RoutineRequest,
  { method: "routine.trigger.create.preview" }
>;
export type TriggerConfirmRequest = Extract<
  RoutineRequest,
  { method: "routine.trigger.create.confirm" }
>;
export type TriggerDisableRequest = Extract<
  RoutineRequest,
  { method: "routine.trigger.disable" }
>;
type TriggerCreateInput = (
  TriggerConfirmRequest | TriggerPreviewRequest
)["parameters"];

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

const decodeTriggerRow = Schema.decodeUnknownSync(
  Schema.Struct({
    confirmedBy: Schema.String,
    createdAt: Schema.String,
    filtersJson: Schema.String,
    id: Schema.String,
    ratePerMinute: Schema.BigInt,
    revision: Schema.BigInt,
    routineId: Schema.String,
    state: Schema.String,
    updatedAt: Schema.String,
  }),
);
const decodeFilters = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.Unknown)),
);

const TRIGGER_SELECT = `SELECT trigger_id AS id, routine_id AS routineId, state,
  filters_json AS filtersJson, rate_per_minute AS ratePerMinute,
  confirmed_by AS confirmedBy, revision, created_at AS createdAt,
  updated_at AS updatedAt FROM routine_triggers`;

/** Decodes one `routine_triggers` row; a malformed row fails closed. */
const triggerFromRow = (row: unknown): RoutineTrigger => {
  const value = decodeTriggerRow(row);
  return routineTriggerSchema.parse({
    confirmedBy: value.confirmedBy,
    createdAt: value.createdAt,
    filters: decodeFilters(value.filtersJson),
    id: value.id,
    ratePerMinute: Number(value.ratePerMinute),
    revision: value.revision.toString(),
    routineId: value.routineId,
    schemaVersion: ROUTINE_TRIGGER_SCHEMA_VERSION,
    state: value.state,
    updatedAt: value.updatedAt,
  });
};

/** The trigger a call names, or nothing: the ingress refuses an unknown one without saying so. */
export const findTrigger = (
  database: DatabaseSync,
  triggerId: string,
): RoutineTrigger | undefined => {
  const row = statement(database, `${TRIGGER_SELECT} WHERE trigger_id = ?`).get(
    triggerId,
  );
  return row === undefined ? undefined : triggerFromRow(row);
};

const readTrigger = (
  database: DatabaseSync,
  triggerId: string,
): RoutineTrigger => {
  const trigger = findTrigger(database, triggerId);
  if (trigger === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The routine trigger was not found.",
    );
  return trigger;
};

/** The routine's newest triggers first, active or disabled; a missing routine fails. */
export const listTriggers = (
  database: DatabaseSync,
  routineId: string,
): RoutineTriggerListResult => {
  readRoutine(database, routineId);
  return {
    method: "routine.trigger.list",
    triggers: statement(
      database,
      `${TRIGGER_SELECT} WHERE routine_id = ? ORDER BY sequence DESC LIMIT ?`,
    )
      .all(routineId, MAX_ROUTINE_TRIGGERS_SHOWN)
      .map(triggerFromRow),
  };
};

/** The trigger's identity follows from its create command, so a retry names the same trigger. */
const triggerIdOf = (actorId: string, commandId: string): string =>
  `trigger_${hash(`trigger|${actorId}|${commandId}`).slice(0, 32)}`;

/** Filters in one key order, so a confirmation repeats the exact intent whatever order its client wrote them. */
const normalFilters = (parameters: TriggerCreateInput) =>
  parameters.filters.map(({ equals, path }) => ({ equals, path }));

/** The exact intent a create confirmation must repeat; the signing secret is never part of it. */
const createBinding = (
  actorId: string,
  parameters: TriggerCreateInput,
  triggerId: string,
) => ({
  actorId,
  commandId: parameters.commandId,
  filters: normalFilters(parameters),
  method: "routine.trigger.create.confirm",
  ratePerMinute: parameters.ratePerMinute,
  routineId: parameters.routineId,
  triggerId,
});

/** A disabled routine never runs again, so it gains no ingress; a paused one may, for its resume. */
const requireTriggerable = (
  database: DatabaseSync,
  routineId: string,
): void => {
  const routine = readRoutine(database, routineId);
  if (routine.state === "disabled")
    throw makeNodeRuntimeError(
      "routine_not_active",
      `Routine ${routine.id} is disabled; a disabled routine takes no trigger.`,
    );
};

/** Active triggers count; a disabled one frees its slot. */
const requireTriggerCapacity = (
  database: DatabaseSync,
  routineId: string,
): void => {
  const row = Schema.decodeUnknownSync(Schema.Struct({ live: Schema.Number }))(
    database
      .prepare(
        "SELECT COUNT(*) AS live FROM routine_triggers WHERE routine_id = ? AND state = 'active'",
      )
      .get(routineId),
  );
  if (row.live >= MAX_ACTIVE_ROUTINE_TRIGGERS)
    throw makeNodeRuntimeError(
      "routine_trigger_limit_reached",
      `Routine ${routineId} already has ${String(MAX_ACTIVE_ROUTINE_TRIGGERS)} active triggers; disable one first.`,
    );
};

export const previewTriggerCreate = (
  context: RoutineStoreContext,
  request: TriggerPreviewRequest,
): RoutineTriggerCreatePreviewResult =>
  inImmediateTransaction(context.database, () => {
    const { parameters } = request;
    requireTriggerable(context.database, parameters.routineId);
    requireTriggerCapacity(context.database, parameters.routineId);
    const triggerId = triggerIdOf(context.actorId, parameters.commandId);
    const value = parseRoutineResult({
      ...parameters,
      ...issuance(
        context,
        createBinding(context.actorId, parameters, triggerId),
      ),
      method: "routine.trigger.create.preview",
      triggerId,
    });
    if (value.method !== "routine.trigger.create.preview")
      throw routineConflict("The routine trigger preview is invalid.");
    retainPreview(context.database, value);
    return value;
  });

/** Exact replay survives proof consumption and expiry, so it binds the request alone, never the secret. */
export const triggerCreateIdentity = (
  actorId: string,
  request: TriggerConfirmRequest,
) => {
  const { method, parameters } = request;
  return {
    actorId,
    commandId: parameters.commandId,
    method,
    requestDigest: hash(
      JSON.stringify({
        actorId,
        commandId: parameters.commandId,
        filters: normalFilters(parameters),
        inputDigest: parameters.inputDigest,
        proof: parameters.proof,
        ratePerMinute: parameters.ratePerMinute,
        routineId: parameters.routineId,
      }),
    ),
  };
};

const insertTrigger = (database: DatabaseSync, trigger: RoutineTrigger) => {
  database
    .prepare(
      `INSERT INTO routine_triggers(trigger_id, routine_id, state, filters_json,
         rate_per_minute, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      trigger.id,
      trigger.routineId,
      trigger.state,
      JSON.stringify(trigger.filters),
      trigger.ratePerMinute,
      trigger.confirmedBy,
      BigInt(trigger.revision),
      trigger.createdAt,
      trigger.updatedAt,
    );
};

/** The trigger a confirmation creates: active at revision 1, with the intent its spent proof bound. */
const newTrigger = (
  { actorId, now }: Pick<RoutineStoreContext, "actorId" | "now">,
  parameters: TriggerConfirmRequest["parameters"],
): RoutineTrigger =>
  routineTriggerSchema.parse({
    confirmedBy: actorId,
    createdAt: now,
    filters: normalFilters(parameters),
    id: triggerIdOf(actorId, parameters.commandId),
    ratePerMinute: parameters.ratePerMinute,
    revision: "1",
    routineId: parameters.routineId,
    schemaVersion: ROUTINE_TRIGGER_SCHEMA_VERSION,
    state: "active",
    updatedAt: now,
  });

/** The journal entry of a create: its receipt carries the trigger and never the signing secret. */
const createCommand = (
  actorId: string,
  request: TriggerConfirmRequest,
  trigger: RoutineTrigger,
): Omit<PersistedCommand, "expectedRevision"> => {
  const { method, parameters } = request;
  return {
    ...triggerCreateIdentity(actorId, request),
    aggregateId: trigger.id,
    aggregateType: TRIGGER_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      routineId: trigger.routineId,
      triggerId: trigger.id,
    }),
    eventType: "routine.trigger.created",
    resultJson: JSON.stringify({
      actorId,
      commandId: parameters.commandId,
      inputDigest: parameters.inputDigest,
      method,
      trigger,
    }),
    targetId: trigger.id,
    targetType: TRIGGER_AGGREGATE_TYPE,
  };
};

/**
 * Inside the kernel's transaction, after its lookup misses: checks the
 * confirmation against its stored preview and spends the one-time proof. The
 * preview bound the routine, filters, rate and trigger id, so the create that
 * follows reads them from the request.
 */
export const spendTriggerCreateProof = (
  context: RoutineStoreContext,
  { parameters }: TriggerConfirmRequest,
): void => {
  spendProof(context, {
    binding: createBinding(
      context.actorId,
      parameters,
      triggerIdOf(context.actorId, parameters.commandId),
    ),
    method: "routine.trigger.create.preview",
    parameters,
  });
};

/**
 * Inside the kernel's transaction, after it spent the proof: stores the
 * trigger and records its receipt and event. A refusal rolls the proof back
 * with the rest, so a retry before it expires may reuse it.
 */
export const commitTriggerCreate = (
  context: RoutineStoreContext,
  request: TriggerConfirmRequest,
): PersistedCommandResult => {
  const { actorId, database, now } = context;
  const { parameters } = request;
  requireTriggerable(database, parameters.routineId);
  requireTriggerCapacity(database, parameters.routineId);
  const trigger = newTrigger(context, parameters);
  insertTrigger(database, trigger);
  return commitCommandInCurrentTransaction(
    database,
    createCommand(actorId, request, trigger),
    now,
  );
};

export const triggerDisableIdentity = (
  actorId: string,
  request: TriggerDisableRequest,
) => {
  const { method, parameters } = request;
  return {
    actorId,
    commandId: parameters.commandId,
    method,
    requestDigest: hash(
      JSON.stringify({
        actorId,
        commandId: parameters.commandId,
        expectedRevision: parameters.expectedRevision,
        method,
        triggerId: parameters.triggerId,
      }),
    ),
  };
};

/** Compare-and-set from the revision the caller read; a missed row never gets a receipt. */
const updateTriggerState = (
  database: DatabaseSync,
  trigger: RoutineTrigger,
  expectedRevision: string,
): void => {
  const { changes } = database
    .prepare(
      `UPDATE routine_triggers SET state = ?, revision = ?, updated_at = ?
       WHERE trigger_id = ? AND revision = ?`,
    )
    .run(
      trigger.state,
      BigInt(trigger.revision),
      trigger.updatedAt,
      trigger.id,
      BigInt(expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw routineConflict(
      "The routine trigger changed before the change was persisted.",
    );
};

/** The disabled trigger: the one revision the caller read, advanced once; anything else conflicts. */
const disabledTrigger = (
  current: RoutineTrigger,
  expectedRevision: string,
  now: string,
): RoutineTrigger => {
  if (
    current.revision !== expectedRevision ||
    current.state !== "active" ||
    now < current.updatedAt
  )
    throw routineConflict(
      "The routine trigger cannot be disabled at that revision.",
    );
  return routineTriggerSchema.parse({
    ...current,
    revision: advanceSignedSqliteInteger(BigInt(current.revision)).toString(),
    state: "disabled",
    updatedAt: now,
  });
};

/**
 * A disable closes the ingress for good: the signing secret is never reused,
 * so a new trigger takes its place. It runs inside the kernel's write
 * transaction.
 */
export const commitTriggerDisable = (
  context: RoutineStoreContext,
  request: TriggerDisableRequest,
): PersistedCommandResult => {
  const { actorId, database, now } = context;
  const { method, parameters } = request;
  const trigger = disabledTrigger(
    readTrigger(database, parameters.triggerId),
    parameters.expectedRevision,
    now,
  );
  updateTriggerState(database, trigger, parameters.expectedRevision);
  const command: Omit<PersistedCommand, "expectedRevision"> = {
    ...triggerDisableIdentity(actorId, request),
    aggregateId: trigger.id,
    aggregateType: TRIGGER_AGGREGATE_TYPE,
    eventPayloadJson: JSON.stringify({
      routineId: trigger.routineId,
      triggerId: trigger.id,
    }),
    eventType: "routine.trigger.disabled",
    resultJson: JSON.stringify({ method, trigger }),
    targetId: trigger.id,
    targetType: TRIGGER_AGGREGATE_TYPE,
  };
  return commitCommandInCurrentTransaction(database, command, now);
};
