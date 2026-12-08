import type { DatabaseSync } from "node:sqlite";

import {
  TRIGGER_AGGREGATE_TYPE,
  TRIGGER_STATES,
  type TriggerState,
  type TriggerTopic,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { markSessionActivity } from "../../session/activity/index.js";
import { appendDerivedEvent } from "../../storage/journal/index.js";

/** Appends one `trigger.*` event on the Session's trigger stream, in the caller's open transaction. */
export const appendTriggerEvent = (
  database: DatabaseSync,
  event: {
    readonly commandId?: string;
    readonly kind: "trigger.expired" | "trigger.failed" | "trigger.fired";
    readonly recordedAt: string;
    readonly sessionId: string;
    readonly state: TriggerState;
    readonly topic?: TriggerTopic;
    readonly triggerIds: readonly string[];
  },
): void => {
  appendDerivedEvent(database, {
    aggregateId: event.sessionId,
    aggregateType: TRIGGER_AGGREGATE_TYPE,
    kind: event.kind,
    payloadJson: JSON.stringify({
      sessionId: event.sessionId,
      state: event.state,
      ...(event.topic === undefined ? {} : { topic: event.topic }),
      triggerIds: event.triggerIds,
    }),
    recordedAt: event.recordedAt,
  });
};

const stateRowSchema = Schema.Struct({
  state: Schema.Literals(TRIGGER_STATES),
});
const decodeStateRow = Schema.decodeUnknownSync(stateRowSchema);

/** One event an armed trigger matched. */
export type TriggerFireInput = {
  /** Ids and enums of the event alone; never upstream text. */
  readonly detailJson?: string;
  /** The event's stable key: the trigger fires once per key. */
  readonly eventKey: string;
  /** For a repeating `time` trigger, its next slot; absent otherwise. */
  readonly nextDueAt?: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
  readonly sessionId: string;
  readonly topic: TriggerTopic;
  readonly triggerId: string;
};

const INSERT_FIRE_SQL = `INSERT INTO trigger_fires(trigger_id, event_key,
    session_id, topic, detail_json, occurred_at, outcome, created_at,
    updated_at)
  VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, 'pending', ?, ?)
  ON CONFLICT DO NOTHING`;

/** Writes the `pending` fire row; false when the trigger already fired for this event. */
const insertFire = (database: DatabaseSync, input: TriggerFireInput) => {
  const { detailJson = "", eventKey, occurredAt, recordedAt } = input;
  const { sessionId, topic, triggerId } = input;
  return (
    database
      .prepare(INSERT_FIRE_SQL)
      .run(
        triggerId,
        eventKey,
        sessionId,
        topic,
        detailJson,
        occurredAt,
        recordedAt,
        recordedAt,
      ).changes > 0
  );
};

const USE_FIRE_SQL = `UPDATE triggers SET fires_used = fires_used + 1,
    state = CASE WHEN fires_used + 1 >= max_fires THEN 'fired' ELSE 'armed' END,
    next_due_at = NULLIF(?, ''), updated_at = ?
  WHERE trigger_id = ? AND state = 'armed' AND origin <> 'default'
  RETURNING state`;

/**
 * Records one fire of an armed person's or agent's trigger in the caller's
 * open transaction: a `pending` fire row, one more fire used, `fired` once
 * it used its last, a `trigger.fired` event and a settle of its Session's
 * status. The fire's key is the row's key with the trigger, so an event the
 * Node sees twice (a retry, a restart, a second pass) fires nothing more;
 * the function then returns false.
 */
export const recordTriggerFire = (
  database: DatabaseSync,
  input: TriggerFireInput,
): boolean => {
  if (!insertFire(database, input)) return false;
  const { nextDueAt = "", recordedAt, sessionId, topic, triggerId } = input;
  const { state } = decodeStateRow(
    database.prepare(USE_FIRE_SQL).get(nextDueAt, recordedAt, triggerId),
  );
  appendTriggerEvent(database, {
    kind: "trigger.fired",
    recordedAt,
    sessionId,
    state,
    topic,
    triggerIds: [triggerId],
  });
  markSessionActivity(database, sessionId, recordedAt);
  return true;
};

const armedRowSchema = Schema.Struct({
  sessionId: Schema.String,
  triggerId: Schema.String,
});
const decodeArmedRow = Schema.decodeUnknownSync(armedRowSchema);

const ARMED_TARGET_TRIGGERS_SQL = `SELECT trigger_id AS triggerId,
    session_id AS sessionId
  FROM triggers
  WHERE source = ? AND target_key = ? AND state = 'armed'
    AND origin <> 'default' AND expires_at > ? AND created_at <= ?
    AND EXISTS (SELECT 1 FROM json_each(topics_json) WHERE value = ?)
  ORDER BY rowid`;

/** The sources whose triggers watch one target, named by its key. */
export type TargetTriggerSource = "pull_request" | "session";

/** One event of a target, which every armed trigger on it that names its topic fires for. */
export type TargetEvent = {
  readonly detailJson: string;
  readonly eventKey: string;
  readonly recordedAt: string;
  readonly source: TargetTriggerSource;
  readonly targetKey: string;
  readonly topic: TriggerTopic;
  /** When a person wrote the event; a trigger armed after it does not fire for it. */
  readonly writtenAt?: string;
};

/**
 * Fires every armed, unexpired trigger a person or an agent set on a target
 * for one of its events, in the transaction that records the event. The
 * event's key fires a trigger once, so an event seen again fires nothing.
 */
export const recordTargetTriggerFires = (
  database: DatabaseSync,
  input: TargetEvent,
): void => {
  const { detailJson, eventKey, recordedAt, source, targetKey, topic } = input;
  const { writtenAt = recordedAt } = input;
  database
    .prepare(ARMED_TARGET_TRIGGERS_SQL)
    .all(source, targetKey, recordedAt, writtenAt, topic)
    .map((row) => decodeArmedRow(row))
    .forEach(({ sessionId, triggerId }) => {
      recordTriggerFire(database, {
        detailJson,
        eventKey,
        occurredAt: recordedAt,
        recordedAt,
        sessionId,
        topic,
        triggerId,
      });
    });
};

/**
 * Fires every armed, unexpired `session` trigger a person or an agent set on
 * a Session of this Node for one of its events, in the transaction that
 * records the event. The turn or the request keys the fire.
 */
export const recordSessionTriggerFires = (
  database: DatabaseSync,
  input: {
    readonly detailJson: string;
    readonly eventKey: string;
    readonly recordedAt: string;
    readonly targetSessionId: string;
    readonly topic: "approval" | TriggerTopic;
  },
): void => {
  const { targetSessionId, topic, ...event } = input;
  if (topic === "approval") return;
  recordTargetTriggerFires(database, {
    ...event,
    source: "session",
    targetKey: targetSessionId,
    topic,
  });
};

const END_TARGET_TRIGGERS_SQL = `UPDATE triggers SET state = ?,
    state_reason = ?, next_due_at = NULL, updated_at = ?
  WHERE source = ? AND target_key = ? AND state = 'armed'
    AND origin <> 'default'
  RETURNING trigger_id AS triggerId, session_id AS sessionId`;

/**
 * Ends every armed trigger a person or an agent set on a target, in the
 * caller's open transaction: `fired` when the target reports nothing more
 * (a merged pull request), `failed` when the Node can no longer read it.
 * Each gets the reason, a `trigger.fired` or `trigger.failed` event and a
 * settle of its Session's status. Fires already recorded still reach the
 * Session. Returns the count it ended.
 */
export const endTargetTriggers = (
  database: DatabaseSync,
  input: {
    readonly reason: string;
    readonly recordedAt: string;
    readonly source: TargetTriggerSource;
    readonly state: "failed" | "fired";
    readonly targetKey: string;
  },
): number => {
  const { reason, recordedAt, source, state, targetKey } = input;
  const kind = state === "fired" ? "trigger.fired" : "trigger.failed";
  return database
    .prepare(END_TARGET_TRIGGERS_SQL)
    .all(state, reason, recordedAt, source, targetKey)
    .map((row) => decodeArmedRow(row))
    .map(({ sessionId, triggerId }) => {
      appendTriggerEvent(database, {
        kind,
        recordedAt,
        sessionId,
        state,
        triggerIds: [triggerId],
      });
      markSessionActivity(database, sessionId, recordedAt);
      return triggerId;
    }).length;
};
