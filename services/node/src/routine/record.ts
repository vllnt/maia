import type { DatabaseSync } from "node:sqlite";

import {
  type Routine,
  ROUTINE_SCHEMA_VERSION,
  type RoutineListResult,
  type RoutineSchedule,
  routineSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { journalHead } from "../events/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  type StoreConnection,
  storeConnection,
} from "../storage/transaction/index.js";

import type { RoutineRequest } from "./contract.js";
import { parseJsonObject } from "./proof.js";

/**
 * The Node's connection, as the journal, events, holds, Agents and
 * Connections take it. A routine statement or transaction runs on its store
 * connection instead (`storeConnection`).
 */
export type NodeConnection = DatabaseSync;

/** What one routine store request runs with: its actor, the Node's connection and the clock it read. */
export type RoutineStoreContext = {
  readonly actorId: string;
  readonly database: NodeConnection;
  readonly now: string;
  /** The digest of a create's precheck script files, read in its Workspace before this request runs. */
  readonly precheckDigest?: string;
};

const nullable = Schema.NullOr(Schema.String);
const decodeRoutineRow = Schema.decodeUnknownSync(
  Schema.Struct({
    agentId: nullable,
    confirmedBy: Schema.String,
    connectionId: nullable,
    createdAt: Schema.String,
    eventKind: nullable,
    executor: nullable,
    expression: nullable,
    id: Schema.String,
    intervalMinutes: Schema.NullOr(Schema.BigInt),
    intervalStart: nullable,
    mode: Schema.String,
    model: nullable,
    name: Schema.String,
    nextFireAt: nullable,
    onceAt: nullable,
    precheckJson: nullable,
    projectId: Schema.String,
    prompt: Schema.String,
    revision: Schema.BigInt,
    sequence: Schema.BigInt,
    sessionId: nullable,
    state: Schema.String,
    timezone: nullable,
    updatedAt: Schema.String,
  }),
);

export const ROUTINE_ROW_SELECT = `SELECT sequence, routine_id AS id, name,
  cron_expression AS expression, time_zone AS timezone, project_id AS projectId,
  event_kind AS eventKind, once_at AS onceAt, interval_minutes AS intervalMinutes,
  interval_start AS intervalStart, agent_id AS agentId,
  connection_id AS connectionId, executor, mode, model, prompt, state,
  next_fire_at AS nextFireAt, confirmed_by AS confirmedBy, revision,
  precheck_json AS precheckJson, session_id AS sessionId,
  created_at AS createdAt, updated_at AS updatedAt FROM routines`;

/** A column holds NULL for an absent field, and the protocol omits that field. */
const present = (key: string, value: null | string) =>
  value === null ? {} : { [key]: value };

/** The schedule a row's columns hold; a row with no kind reads as a cron schedule and fails closed. */
const scheduleOfRow = (value: ReturnType<typeof decodeRoutineRow>) => {
  if (value.eventKind !== null) return { event: value.eventKind };
  if (value.onceAt !== null) return { at: value.onceAt };
  if (value.intervalMinutes !== null)
    return {
      everyMinutes: Number(value.intervalMinutes),
      startsAt: value.intervalStart,
    };
  return { expression: value.expression, timezone: value.timezone };
};

/** Decodes one `routines` row; a malformed row fails closed. */
export const routineFromRow = (row: unknown): Routine => {
  const value = decodeRoutineRow(row);
  return routineSchema.parse({
    confirmedBy: value.confirmedBy,
    createdAt: value.createdAt,
    id: value.id,
    name: value.name,
    ...present("nextFireAt", value.nextFireAt),
    ...(value.precheckJson === null
      ? {}
      : { precheck: parseJsonObject(value.precheckJson) }),
    revision: value.revision.toString(),
    schedule: scheduleOfRow(value),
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
      ...present("sessionId", value.sessionId),
    },
    updatedAt: value.updatedAt,
  });
};

export const readRoutine = (
  store: StoreConnection,
  routineId: string,
): Routine => {
  const row = store
    .prepare(`${ROUTINE_ROW_SELECT} WHERE routine_id = ?`)
    .get(routineId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The routine was not found.",
    );
  return routineFromRow(row);
};

/** The schedule's columns, in INSERT order. */
type ScheduleValues = readonly [
  expression: string,
  timezone: string,
  eventKind: string,
  eventCursor: bigint,
  onceAt: string,
  intervalMinutes: bigint,
  intervalStart: string,
];

/**
 * The schedule's columns: cron expression, time zone, event kind and event
 * cursor, the instant of a once schedule, and the step and start of an
 * interval schedule. An event routine starts at the journal's head, so the
 * history before its create never fires it. An empty string, -1 for the cursor
 * and 0 for the step stand for an absent column.
 */
const scheduleValues = (
  database: NodeConnection,
  schedule: RoutineSchedule,
): ScheduleValues => {
  if ("event" in schedule)
    return ["", "", schedule.event, journalHead(database), "", 0n, ""];
  if ("at" in schedule) return ["", "", "", -1n, schedule.at, 0n, ""];
  if ("everyMinutes" in schedule)
    return [
      "",
      "",
      "",
      -1n,
      "",
      BigInt(schedule.everyMinutes),
      schedule.startsAt,
    ];
  return [schedule.expression, schedule.timezone, "", -1n, "", 0n, ""];
};

/** Column values in INSERT order; an empty string stands for an absent column that `NULLIF` stores as NULL. */
const insertValues = (
  database: NodeConnection,
  routine: Routine,
): readonly (bigint | string)[] => [
  routine.id,
  routine.name,
  ...scheduleValues(database, routine.schedule),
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
  routine.precheck === undefined
    ? ""
    : JSON.stringify({
        command: routine.precheck.command,
        digest: routine.precheck.digest,
        timeoutSeconds: routine.precheck.timeoutSeconds,
      }),
  routine.template.sessionId ?? "",
];

export const insertRoutine = (
  database: NodeConnection,
  routine: Routine,
): void => {
  storeConnection(database)
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         event_kind, event_cursor, once_at, interval_minutes, interval_start,
         project_id, agent_id, connection_id, executor, mode, model, prompt,
         state, next_fire_at, confirmed_by, revision, created_at, updated_at,
         precheck_json, session_id)
       VALUES (?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, -1),
         NULLIF(?, ''), NULLIF(?, 0), NULLIF(?, ''), ?, NULLIF(?, ''),
         NULLIF(?, ''), NULLIF(?, ''), ?, NULLIF(?, ''), ?, ?, NULLIF(?, ''),
         ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''))`,
    )
    .run(...insertValues(database, routine));
};

/** A resume moves an event routine to the journal's head, so the events of its pause never fire it. */
export const moveEventCursorToHead = (
  database: NodeConnection,
  routineId: string,
): void => {
  storeConnection(database)
    .prepare(
      "UPDATE routines SET event_cursor = ? WHERE routine_id = ? AND event_kind IS NOT NULL",
    )
    .run(journalHead(database), routineId);
};

const requireOneRoutineSet = (changes: bigint | number): void => {
  if (changes !== 1 && changes !== 1n)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine changed before the change was persisted.",
      true,
    );
};

/** Compare-and-set from the revision the caller read; a missed row never gets a receipt. */
export const updateRoutineState = (
  store: StoreConnection,
  routine: Routine,
  expectedRevision: string,
): void => {
  const { id, nextFireAt, revision, state, updatedAt } = routine;
  const { changes } = store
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
  requireOneRoutineSet(changes);
};

const UPDATE_DEFINITION = `UPDATE routines SET cron_expression = NULLIF(?1, ''),
    time_zone = NULLIF(?2, ''),
    event_cursor = CASE WHEN event_kind IS NULLIF(?3, '')
      THEN event_cursor ELSE NULLIF(?4, -1) END,
    event_kind = NULLIF(?3, ''), once_at = NULLIF(?5, ''),
    interval_minutes = NULLIF(?6, 0), interval_start = NULLIF(?7, ''),
    project_id = ?8, agent_id = NULLIF(?9, ''), prompt = ?10,
    next_fire_at = NULLIF(?11, ''), revision = ?12, updated_at = ?13,
    session_id = NULLIF(?16, '')
  WHERE routine_id = ?14 AND revision = ?15`;

/**
 * Writes a routine's edited definition, compare-and-set from the revision the
 * caller read: its schedule, Project, Agent, prompt, target Session and next
 * fire. An event
 * routine whose kind stays keeps its place in the journal; a new event kind
 * starts at the journal's head.
 */
export const updateRoutineDefinition = (
  database: NodeConnection,
  routine: Routine,
  expectedRevision: string,
): void => {
  const { id, nextFireAt, revision, schedule, template, updatedAt } = routine;
  requireOneRoutineSet(
    storeConnection(database)
      .prepare(UPDATE_DEFINITION)
      .run(
        ...scheduleValues(database, schedule),
        template.projectId,
        template.agentId ?? "",
        template.prompt,
        nextFireAt ?? "",
        BigInt(revision),
        updatedAt,
        id,
        BigInt(expectedRevision),
        template.sessionId ?? "",
      ).changes,
  );
};

/** Cursors name the last row's sequence; a malformed cursor fails closed. */
export const sequenceOfCursor = (cursor: string): bigint => {
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The routine list cursor is invalid.",
    );
  return BigInt(match[1]);
};

const afterSequence = (cursor: string | undefined): bigint =>
  cursor === undefined ? 0n : sequenceOfCursor(cursor);

type ListRequest = Extract<RoutineRequest, { method: "routine.list" }>;

export const listRoutines = (
  store: StoreConnection,
  request: ListRequest,
): RoutineListResult => {
  const { afterCursor, limit, projectId, state } = request.parameters;
  const rows = store
    .prepare(
      `${ROUTINE_ROW_SELECT} WHERE sequence > ?
       AND (? = '' OR project_id = ?) AND (? = '' OR state = ?)
     ORDER BY sequence LIMIT ?`,
    )
    .all(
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
