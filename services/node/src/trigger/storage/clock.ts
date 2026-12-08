import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { markSessionActivity } from "../../session/activity/index.js";

import { appendTriggerEvent, recordTriggerFire } from "./fire.js";

/** The most due `time` triggers one pass fires; the next pass takes the rest. */
export const TRIGGER_CLOCK_BATCH = 64;
/** How long a trigger that ended stays readable, with its fires, before the Node prunes it. */
export const TRIGGER_RETENTION_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

const MINUTE = 60_000;

const scheduleSchema = Schema.Union([
  Schema.Struct({ at: Schema.String }),
  Schema.Struct({ everyMinutes: Schema.Number }),
]);
const decodeSchedule = Schema.decodeUnknownSync(
  Schema.fromJsonString(scheduleSchema),
);

const dueRowSchema = Schema.Struct({
  expiresAt: Schema.String,
  nextDueAt: Schema.String,
  scheduleJson: Schema.String,
  sessionId: Schema.String,
  triggerId: Schema.String,
});
const decodeDueRow = Schema.decodeUnknownSync(dueRowSchema);

const iso = (milliseconds: number): string =>
  new Date(milliseconds).toISOString();

/**
 * The slot a due trigger fires for, and the next one. A one-shot trigger
 * fires for its instant. A repeating one fires once for the latest slot
 * before both `now` and its expiry, so a Node that was down across slots fires
 * one, never one per missed slot; the next slot follows it.
 */
const slotsOf = (
  row: typeof dueRowSchema.Type,
  now: number,
): { readonly next?: string; readonly slot: string } => {
  const schedule = decodeSchedule(row.scheduleJson);
  if ("at" in schedule) return { slot: row.nextDueAt };
  const every = schedule.everyMinutes * MINUTE;
  const start = Date.parse(row.nextDueAt);
  const last = Math.min(now, Date.parse(row.expiresAt) - 1);
  const slot = start + Math.floor((last - start) / every) * every;
  return { next: iso(slot + every), slot: iso(slot) };
};

/**
 * Fires the armed `time` triggers due at `now` that are due before their
 * expiry, oldest first, at most `TRIGGER_CLOCK_BATCH`; returns the count
 * fired. The slot keys each fire (`due:<slot>`), so a pass repeated after a
 * crash or a restart fires nothing twice.
 */
export const fireDueTimeTriggers = (
  database: DatabaseSync,
  now: string,
): number =>
  database
    .prepare(
      `SELECT trigger_id AS triggerId, session_id AS sessionId,
        next_due_at AS nextDueAt, schedule_json AS scheduleJson,
        expires_at AS expiresAt
      FROM triggers
      WHERE state = 'armed' AND source = 'time' AND origin <> 'default'
        AND next_due_at <= ? AND next_due_at < expires_at
      ORDER BY next_due_at, rowid LIMIT ?`,
    )
    .all(now, TRIGGER_CLOCK_BATCH)
    .map((value) => decodeDueRow(value))
    .filter((row) => {
      const { next, slot } = slotsOf(row, Date.parse(now));
      return recordTriggerFire(database, {
        eventKey: `due:${slot}`,
        ...(next === undefined ? {} : { nextDueAt: next }),
        occurredAt: slot,
        recordedAt: now,
        sessionId: row.sessionId,
        topic: "due",
        triggerId: row.triggerId,
      });
    }).length;

const expiredRowSchema = Schema.Struct({
  sessionId: Schema.String,
  triggerId: Schema.String,
});
const decodeExpiredRow = Schema.decodeUnknownSync(expiredRowSchema);

/** Moves every armed trigger past its expiry to `expired`, with its event and a settle of its Session; returns the count. */
export const expireTriggers = (database: DatabaseSync, now: string): number =>
  database
    .prepare(
      `UPDATE triggers SET state = 'expired', next_due_at = NULL, updated_at = ?
      WHERE state = 'armed' AND origin <> 'default' AND expires_at <= ?
      RETURNING trigger_id AS triggerId, session_id AS sessionId`,
    )
    .all(now, now)
    .map((value) => decodeExpiredRow(value))
    .map(({ sessionId, triggerId }) => {
      appendTriggerEvent(database, {
        kind: "trigger.expired",
        recordedAt: now,
        sessionId,
        state: "expired",
        triggerIds: [triggerId],
      });
      markSessionActivity(database, sessionId, now);
      return triggerId;
    }).length;

/**
 * Deletes the person's and agents' triggers that ended over a week ago,
 * with their fires; returns the count of triggers. A trigger with a fire
 * that still waits stays, so a wake held through a long stop still reaches
 * its Session.
 */
export const pruneEndedTriggers = (
  database: DatabaseSync,
  now: string,
): number => {
  const before = iso(Date.parse(now) - TRIGGER_RETENTION_MILLISECONDS);
  const ended = `SELECT trigger_id FROM triggers
    WHERE state <> 'armed' AND origin <> 'default' AND updated_at < ?
      AND NOT EXISTS (SELECT 1 FROM trigger_fires f
        WHERE f.trigger_id = triggers.trigger_id AND f.outcome = 'pending')`;
  database
    .prepare(`DELETE FROM trigger_fires WHERE trigger_id IN (${ended})`)
    .run(before);
  return Number(
    database
      .prepare(`DELETE FROM triggers WHERE trigger_id IN (${ended})`)
      .run(before).changes,
  );
};
