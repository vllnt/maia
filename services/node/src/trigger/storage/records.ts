import type { DatabaseSync } from "node:sqlite";

import {
  DEFAULT_TRIGGER_LIST,
  PULL_REQUEST_TRIGGER_TOPICS,
  SESSION_TRIGGER_TOPICS,
  TIME_TRIGGER_TOPICS,
  type Trigger,
  TRIGGER_DELIVERIES,
  TRIGGER_FIRE_OUTCOMES,
  TRIGGER_SHOW_FIRES,
  TRIGGER_STATES,
  type TriggerFire,
  type TriggerListParameters,
  triggerSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const jsonColumn = Schema.fromJsonString(Schema.Unknown);

const rowSchema = Schema.Struct({
  createdAt: Schema.String,
  createdBy: Schema.String,
  delivery: Schema.Literals(TRIGGER_DELIVERIES),
  expiresAt: Schema.String,
  firesUsed: Schema.Number,
  maxFires: Schema.Number,
  nextDueAt: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  origin: Schema.Literals(["agent", "person"]),
  projectId: Schema.NullOr(Schema.String),
  scheduleJson: Schema.NullOr(jsonColumn),
  sessionId: Schema.String,
  source: Schema.String,
  state: Schema.Literals(TRIGGER_STATES),
  stateReason: Schema.NullOr(Schema.String),
  targetJson: Schema.NullOr(jsonColumn),
  topicsJson: jsonColumn,
  triggerId: Schema.String,
  updatedAt: Schema.String,
});
const decodeRow = Schema.decodeUnknownOption(rowSchema);

/**
 * The columns of a person's or an agent's trigger. A default trigger (a
 * parent's wake on its child) is the Node's own and no read returns it.
 */
export const TRIGGER_COLUMNS = `trigger_id AS triggerId, session_id AS sessionId,
  project_id AS projectId, source, target_json AS targetJson,
  topics_json AS topicsJson, schedule_json AS scheduleJson, delivery, origin,
  created_by AS createdBy, note, max_fires AS maxFires,
  fires_used AS firesUsed, expires_at AS expiresAt, next_due_at AS nextDueAt,
  state, state_reason AS stateReason, created_at AS createdAt,
  updated_at AS updatedAt`;

const corrupt = () =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "A stored trigger no longer matches the trigger contract.",
  );

/** The fields that hold a value; a NULL column names no field. */
const presentFields = (fields: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) => value !== null && value !== undefined,
    ),
  );

/** A stored trigger as the protocol reads it; a row that no longer matches fails as corrupt storage. */
export const triggerOfRow = (value: unknown): Trigger => {
  const decoded = decodeRow(value);
  if (decoded._tag === "None") throw corrupt();
  const { nextDueAt, scheduleJson, targetJson, topicsJson, ...row } =
    decoded.value;
  const parsed = triggerSchema.safeParse(
    presentFields({
      ...row,
      nextDueAt: row.state === "armed" ? nextDueAt : undefined,
      schedule: scheduleJson,
      target: targetJson,
      topics: topicsJson,
    }),
  );
  if (!parsed.success) throw corrupt();
  return parsed.data;
};

/** A person's or an agent's trigger, or none. */
export const readTrigger = (
  database: DatabaseSync,
  triggerId: string,
): Trigger | undefined => {
  const row = database
    .prepare(
      `SELECT ${TRIGGER_COLUMNS} FROM triggers
      WHERE trigger_id = ? AND origin <> 'default'`,
    )
    .get(triggerId);
  return row === undefined ? undefined : triggerOfRow(row);
};

export const requireTrigger = (
  database: DatabaseSync,
  triggerId: string,
): Trigger => {
  const trigger = readTrigger(database, triggerId);
  if (trigger === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      `No trigger ${triggerId} exists on this Node.`,
    );
  return trigger;
};

/** The triggers of one Session, one Project or the Node, newest first. */
export const listTriggers = (
  database: DatabaseSync,
  parameters: TriggerListParameters,
): readonly Trigger[] => {
  const filters = [
    { sql: "session_id = ?", value: parameters.sessionId },
    { sql: "project_id = ?", value: parameters.projectId },
    { sql: "state = ?", value: parameters.state },
  ].filter(
    (filter): filter is { readonly sql: string; readonly value: string } =>
      filter.value !== undefined,
  );
  const where = ["origin <> 'default'", ...filters.map(({ sql }) => sql)];
  return database
    .prepare(
      `SELECT ${TRIGGER_COLUMNS} FROM triggers WHERE ${where.join(" AND ")}
      ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(
      ...filters.map(({ value }) => value),
      parameters.limit ?? DEFAULT_TRIGGER_LIST,
    )
    .map((row) => triggerOfRow(row));
};

const fireRowSchema = Schema.Struct({
  eventKey: Schema.String,
  occurredAt: Schema.String,
  outcome: Schema.Literals(TRIGGER_FIRE_OUTCOMES),
  refusalCode: Schema.NullOr(Schema.String),
  topic: Schema.Literals([
    ...SESSION_TRIGGER_TOPICS,
    ...TIME_TRIGGER_TOPICS,
    ...PULL_REQUEST_TRIGGER_TOPICS,
  ]),
});
const decodeFireRow = Schema.decodeUnknownSync(fireRowSchema);

/** The newest fires of a trigger, newest first. */
export const listTriggerFires = (
  database: DatabaseSync,
  triggerId: string,
): readonly TriggerFire[] =>
  database
    .prepare(
      `SELECT event_key AS eventKey, occurred_at AS occurredAt, outcome,
        refusal_code AS refusalCode, topic
      FROM trigger_fires WHERE trigger_id = ?
      ORDER BY rowid DESC LIMIT ?`,
    )
    .all(triggerId, TRIGGER_SHOW_FIRES)
    .map((value) => {
      const { refusalCode, ...fire } = decodeFireRow(value);
      return refusalCode === null ? fire : { ...fire, refusalCode };
    });
