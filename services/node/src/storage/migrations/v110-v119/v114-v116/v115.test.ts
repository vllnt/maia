import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 115;
const now = "2026-11-28T10:00:00.000Z";
const later = "2026-11-28T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const checkedId = `routine_${"b".repeat(32)}`;
const precheck = JSON.stringify({
  command: ["/bin/sh", "precheck.sh"],
  digest: `sha256:${"d".repeat(64)}`,
  timeoutSeconds: 30,
});
const IMMUTABLE = /A routine definition is immutable/u;

/** A store at `version` with two Projects and two cron routines, one of them with a precheck. */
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
  ["project_1", "project_2"].forEach((projectId) => {
    database
      .prepare(
        `INSERT INTO projects(project_id, name, container_id, revision, created_at, updated_at)
         VALUES (?, ?, 'container_1', 1, ?, ?)`,
      )
      .run(projectId, projectId, now, now);
  });
  [
    [routineId, ""],
    [checkedId, precheck],
  ].forEach(([id, script]) => {
    database
      .prepare(
        `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
           project_id, executor, prompt, state, next_fire_at, confirmed_by,
           revision, created_at, updated_at, precheck_json)
         VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
           'Go.', 'active', ?, 'actor_1', 1, ?, ?, NULLIF(?, ''))`,
      )
      .run(id ?? "", later, now, now, script ?? "");
  });
  return database;
};

const set = (database: DatabaseSync, assignment: string, id = routineId) =>
  database
    .prepare(`UPDATE routines SET ${assignment} WHERE routine_id = ?`)
    .run(id);

const ROUTINES = "SELECT * FROM routines ORDER BY sequence";
const EDITS = [
  "prompt = 'Go twice.'",
  "project_id = 'project_2'",
  "cron_expression = '0 * * * *', time_zone = 'Europe/Paris'",
  "cron_expression = NULL, time_zone = NULL, interval_minutes = 30, interval_start = '2026-11-28T10:00:00.000Z'",
];

describe(`migration ${String(VERSION)} (routine definition edit)`, () => {
  it("refuses every definition change one version back", () => {
    const database = openAt(VERSION - 1);
    EDITS.forEach((assignment) => {
      expect(() => set(database, assignment)).toThrow(IMMUTABLE);
    });
  });

  it("keeps every routine and then takes a new prompt, schedule and Project", () => {
    const database = openAt(VERSION - 1);
    const before = database.prepare(ROUTINES).all();
    applyMigrations(database, VERSION, now);
    expect(database.prepare(ROUTINES).all()).toEqual(before);
    EDITS.forEach((assignment) => {
      expect(() => set(database, assignment)).not.toThrow();
    });
    expect(
      database
        .prepare(
          "SELECT prompt, project_id AS project, interval_minutes AS step FROM routines WHERE routine_id = ?",
        )
        .get(routineId),
    ).toEqual({ project: "project_2", prompt: "Go twice.", step: 30 });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("still freezes the identity, name, route, mode, confirmer and precheck", () => {
    const database = openAt(VERSION);
    [
      `routine_id = 'routine_${"c".repeat(32)}'`,
      "name = 'Renamed'",
      "executor = 'claude-code'",
      "connection_id = NULL",
      "mode = 'new'",
      "model = NULL",
      "confirmed_by = 'actor_2'",
      "created_at = '2026-11-28T11:00:00.000Z'",
      "precheck_json = NULL",
    ].forEach((assignment) => {
      expect(() => set(database, assignment)).toThrow(IMMUTABLE);
    });
  });

  it("holds a row to one schedule kind and keeps a precheck off an event schedule", () => {
    const database = openAt(VERSION);
    const toEvent =
      "cron_expression = NULL, time_zone = NULL, next_fire_at = NULL, event_kind = 'session.status.changed', event_cursor = 0";
    expect(() =>
      set(database, "event_kind = 'session.status.changed'"),
    ).toThrow(/CHECK/u);
    expect(() => set(database, "project_id = 'project_9'")).toThrow(
      /FOREIGN KEY/u,
    );
    expect(() => set(database, toEvent, checkedId)).toThrow(
      /An event routine has no precheck/u,
    );
    expect(() => set(database, toEvent)).not.toThrow();
  });

  it("refuses to migrate back one version and leaves the store as it was", () => {
    const database = openAt(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
