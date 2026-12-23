import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 107;
const now = "2026-11-26T10:00:00.000Z";
const later = "2026-11-26T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const eventRoutineId = `routine_${"b".repeat(32)}`;
const triggerId = `trigger_${"c".repeat(32)}`;
const fireOf = (letter: string) => `fire_${letter.repeat(32)}`;
const precheck = JSON.stringify({
  command: ["/bin/sh", "precheck.sh"],
  digest: `sha256:${"d".repeat(64)}`,
  timeoutSeconds: 30,
});

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database
    .prepare(
      `INSERT INTO containers(container_id, name, revision, created_at, updated_at)
       VALUES ('container_1', 'Container', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO projects(project_id, name, container_id, revision, created_at, updated_at)
       VALUES ('project_1', 'Project', 'container_1', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, executor, prompt, state, next_fire_at, confirmed_by,
         revision, created_at, updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
         'Go.', 'active', ?, 'actor_1', 1, ?, ?)`,
    )
    .run(routineId, later, now, now);
  return database;
};

const insertFire = (
  database: DatabaseSync,
  fire: {
    readonly id: string;
    readonly outcome: string;
    readonly reason: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
         reason, recorded_at, updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(fire.id, routineId, fire.id, fire.outcome, fire.reason, now, now);

/** A routine fired by a signed call, its trigger and the call, as the schema before stores them. */
const seedTriggerCall = (database: DatabaseSync) => {
  insertFire(database, {
    id: fireOf("e"),
    outcome: "skipped",
    reason: "overlap",
  });
  database
    .prepare(
      `INSERT INTO routine_triggers(trigger_id, routine_id, state, filters_json,
         rate_per_minute, confirmed_by, revision, created_at, updated_at)
       VALUES (?, ?, 'active', '[]', 6, 'actor_1', 1, ?, ?)`,
    )
    .run(triggerId, routineId, now, now);
  database
    .prepare(
      `INSERT INTO routine_trigger_calls(trigger_id, signature_digest, outcome,
         fire_id, received_at) VALUES (?, ?, 'fired', ?, ?)`,
    )
    .run(triggerId, "f".repeat(64), fireOf("e"), now);
};

const rows = (database: DatabaseSync, sql: string) =>
  database.prepare(sql).all();

describe(`migration ${String(VERSION)} (routine precheck)`, () => {
  it("keeps every fire and trigger call with its sequence across the rebuild", () => {
    const database = openAt(VERSION - 1);
    seedTriggerCall(database);
    const fires = rows(database, "SELECT * FROM routine_fires");
    const calls = rows(database, "SELECT * FROM routine_trigger_calls");
    applyMigrations(database, VERSION, now);
    expect(rows(database, "SELECT * FROM routine_fires")).toEqual(fires);
    expect(rows(database, "SELECT * FROM routine_trigger_calls")).toEqual(
      calls,
    );
    expect(
      rows(database, "SELECT precheck_json IS NULL AS absent FROM routines"),
    ).toEqual([{ absent: 1 }]);
    expect(rows(database, "PRAGMA foreign_key_check")).toEqual([]);
  });

  it("records a fire the precheck skipped, and each precheck failure, only with the right outcome", () => {
    const database = openAt(VERSION);
    insertFire(database, {
      id: fireOf("1"),
      outcome: "skipped",
      reason: "precheck_skipped",
    });
    insertFire(database, {
      id: fireOf("2"),
      outcome: "failed",
      reason: "precheck_failed",
    });
    insertFire(database, {
      id: fireOf("3"),
      outcome: "failed",
      reason: "precheck_timeout",
    });
    insertFire(database, {
      id: fireOf("4"),
      outcome: "failed",
      reason: "precheck_unconfirmed",
    });
    expect(() =>
      insertFire(database, {
        id: fireOf("5"),
        outcome: "failed",
        reason: "precheck_skipped",
      }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      insertFire(database, {
        id: fireOf("6"),
        outcome: "skipped",
        reason: "precheck_timeout",
      }),
    ).toThrow(/CHECK constraint failed/u);
    expect(rows(database, "SELECT count(*) AS n FROM routine_fires")).toEqual([
      { n: 4 },
    ]);
  });

  it("keeps a precheck as immutable as the definition, and refuses one on an event routine", () => {
    const database = openAt(VERSION);
    expect(() =>
      database
        .prepare("UPDATE routines SET precheck_json = ? WHERE routine_id = ?")
        .run(precheck, routineId),
    ).toThrow(/A routine definition is immutable/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO routines(routine_id, name, event_kind, event_cursor,
             project_id, executor, prompt, state, confirmed_by, revision,
             created_at, updated_at, precheck_json)
           VALUES (?, 'Events', 'session.status.changed', 0, 'project_1',
             'codex-cli', 'Go.', 'active', 'actor_1', 1, ?, ?, ?)`,
        )
        .run(eventRoutineId, now, now, precheck),
    ).toThrow(/An event routine has no precheck/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
             project_id, executor, prompt, state, next_fire_at, confirmed_by,
             revision, created_at, updated_at, precheck_json)
           VALUES (?, 'Bad', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
             'Go.', 'active', ?, 'actor_1', 1, ?, ?, 'not json')`,
        )
        .run(eventRoutineId, later, now, now),
    ).toThrow(/CHECK constraint failed/u);
  });
});
