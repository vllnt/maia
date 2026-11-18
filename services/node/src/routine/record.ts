import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type Routine,
  ROUTINE_SCHEMA_VERSION,
  type RoutineListResult,
  routineSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import type { RoutineRequest } from "./contract.js";

export const ROUTINE_AGGREGATE_TYPE = "routine";

const statement = (database: DatabaseSync, sql: string): StatementSync => {
  const value = database.prepare(sql);
  value.setReadBigInts(true);
  return value;
};

const nullable = Schema.NullOr(Schema.String);
const decodeRoutineRow = Schema.decodeUnknownSync(
  Schema.Struct({
    agentId: nullable,
    confirmedBy: Schema.String,
    connectionId: nullable,
    createdAt: Schema.String,
    executor: nullable,
    expression: Schema.String,
    id: Schema.String,
    mode: Schema.String,
    model: nullable,
    name: Schema.String,
    nextFireAt: nullable,
    projectId: Schema.String,
    prompt: Schema.String,
    revision: Schema.BigInt,
    sequence: Schema.BigInt,
    state: Schema.String,
    timezone: Schema.String,
    updatedAt: Schema.String,
  }),
);

export const ROUTINE_ROW_SELECT = `SELECT sequence, routine_id AS id, name,
  cron_expression AS expression, time_zone AS timezone, project_id AS projectId,
  agent_id AS agentId, connection_id AS connectionId, executor, mode, model, prompt,
  state, next_fire_at AS nextFireAt, confirmed_by AS confirmedBy, revision,
  created_at AS createdAt, updated_at AS updatedAt FROM routines`;

/** A column holds NULL for an absent field, and the protocol omits that field. */
const present = (key: string, value: null | string) =>
  value === null ? {} : { [key]: value };

/** Decodes one `routines` row; a malformed row fails closed. */
export const routineFromRow = (row: unknown): Routine => {
  const value = decodeRoutineRow(row);
  return routineSchema.parse({
    confirmedBy: value.confirmedBy,
    createdAt: value.createdAt,
    id: value.id,
    name: value.name,
    ...present("nextFireAt", value.nextFireAt),
    revision: value.revision.toString(),
    schedule: { expression: value.expression, timezone: value.timezone },
    schemaVersion: ROUTINE_SCHEMA_VERSION,
    state: value.state,
    template: {
      ...present("agentId", value.agentId),
      ...present("connectionId", value.connectionId),
      ...present("executor", value.executor),
      // The default mode stays unnamed, as an absent mode means new.
      ...(value.mode === "new" ? {} : { mode: value.mode }),
      ...present("model", value.model),
      projectId: value.projectId,
      prompt: value.prompt,
    },
    updatedAt: value.updatedAt,
  });
};

export const readRoutine = (
  database: DatabaseSync,
  routineId: string,
): Routine => {
  const row = statement(
    database,
    `${ROUTINE_ROW_SELECT} WHERE routine_id = ?`,
  ).get(routineId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The routine was not found.",
    );
  return routineFromRow(row);
};

/** Column values in INSERT order; an empty string stands for an absent column that `NULLIF` stores as NULL. */
const insertValues = (routine: Routine): readonly (bigint | string)[] => [
  routine.id,
  routine.name,
  routine.schedule.expression,
  routine.schedule.timezone,
  routine.template.projectId,
  routine.template.agentId ?? "",
  routine.template.connectionId ?? "",
  routine.template.executor ?? "",
  routine.template.mode ?? "new",
  routine.template.model ?? "",
  routine.template.prompt,
  routine.state,
  routine.nextFireAt ?? "",
  routine.confirmedBy,
  BigInt(routine.revision),
  routine.createdAt,
  routine.updatedAt,
];

export const insertRoutine = (
  database: DatabaseSync,
  routine: Routine,
): void => {
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, agent_id, connection_id, executor, mode, model, prompt,
         state, next_fire_at, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?,
         NULLIF(?, ''), ?, ?, NULLIF(?, ''), ?, ?, ?, ?)`,
    )
    .run(...insertValues(routine));
};

/** Compare-and-set from the revision the caller read; a missed row never gets a receipt. */
export const updateRoutineState = (
  database: DatabaseSync,
  routine: Routine,
  expectedRevision: string,
): void => {
  const { id, nextFireAt, revision, state, updatedAt } = routine;
  const { changes } = database
    .prepare(
      `UPDATE routines SET state = ?, next_fire_at = NULLIF(?, ''), revision = ?,
         updated_at = ? WHERE routine_id = ? AND revision = ?`,
    )
    .run(
      state,
      nextFireAt ?? "",
      BigInt(revision),
      updatedAt,
      id,
      BigInt(expectedRevision),
    );
  if (changes !== 1 && changes !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine changed before the change was persisted.",
      true,
    );
};

/** Cursors name the last row's sequence; a malformed cursor fails closed. */
const afterSequence = (cursor: string | undefined): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine list cursor is invalid.",
    );
  return BigInt(match[1]);
};

type ListRequest = Extract<RoutineRequest, { method: "routine.list" }>;

export const listRoutines = (
  database: DatabaseSync,
  request: ListRequest,
): RoutineListResult => {
  const { afterCursor, limit, projectId, state } = request.parameters;
  const rows = statement(
    database,
    `${ROUTINE_ROW_SELECT} WHERE sequence > ?
       AND (? = '' OR project_id = ?) AND (? = '' OR state = ?)
     ORDER BY sequence LIMIT ?`,
  ).all(
    afterSequence(afterCursor),
    projectId ?? "",
    projectId ?? "",
    state ?? "",
    state ?? "",
    limit + 1,
  );
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map(routineFromRow),
    method: "routine.list",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: `cursor_${decodeRoutineRow(last).sequence.toString()}` }
      : {}),
  };
};
