import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const fire = (letter: string) => `fire_${letter.repeat(32)}`;

/** A database at `version` with one Project and one active routine. */
const withRoutine = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec(`
    INSERT INTO containers(container_id, name, revision, created_at, updated_at)
    VALUES ('container_1', 'Container', 1, '${now}', '${now}');
    INSERT INTO projects(project_id, name, container_id, revision, created_at, updated_at)
    VALUES ('project_1', 'Project', 'container_1', 1, '${now}', '${now}');
    INSERT INTO routines(routine_id, name, cron_expression, time_zone, project_id,
      executor, prompt, state, next_fire_at, confirmed_by, revision, created_at, updated_at)
    VALUES ('${routineId}', 'Triage', '*/15 * * * *', 'UTC', 'project_1', 'codex-cli',
      'Go.', 'active', '${now}', 'actor_1', 1, '${now}', '${now}');`);
  return database;
};

/** An empty string stands for an absent column, which `NULLIF` stores as NULL. */
const insertFire = (
  database: DatabaseSync,
  row: {
    readonly claimedAt?: string;
    readonly id: string;
    readonly kind: "cron" | "manual";
    readonly missed?: number;
    readonly sessionId?: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         missed, outcome, session_id, recorded_at, claimed_at, updated_at)
       VALUES (?, ?, ?, ?, NULLIF(?, 0), 'launching', NULLIF(?, ''), ?, NULLIF(?, ''), ?)`,
    )
    .run(
      row.id,
      routineId,
      row.kind,
      now,
      row.missed ?? 0,
      row.sessionId ?? "",
      now,
      row.claimedAt ?? "",
      now,
    );

describe("migration 65: manual routine fires", () => {
  it("keeps every fire as a cron fire with its sequence, with foreign keys on", () => {
    const database = withRoutine(64);
    database.exec(`
      INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome, reason,
        recorded_at, updated_at)
      VALUES ('${fire("b")}', '${routineId}', '${now}', 'skipped', 'overlap', '${now}', '${now}');`);
    const referencing = database.prepare(
      `SELECT m.name FROM sqlite_schema m, pragma_foreign_key_list(m.name) f
       WHERE m.type = 'table' AND f."table" = 'routine_fires'`,
    );
    expect(
      database
        .prepare("SELECT foreign_keys AS enabled FROM pragma_foreign_keys")
        .get(),
    ).toEqual({ enabled: 1 });
    expect(referencing.all()).toEqual([]);
    applyMigrations(database, 65, now);
    expect(referencing.all()).toEqual([]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT sequence, trigger_kind AS kind, claimed_at IS NULL AS unclaimed, reason FROM routine_fires",
        )
        .all(),
    ).toEqual([{ kind: "cron", reason: "overlap", sequence: 1, unclaimed: 1 }]);
    insertFire(database, { id: fire("c"), kind: "manual" });
    expect(
      database
        .prepare("SELECT MAX(sequence) AS value FROM routine_fires")
        .get(),
    ).toEqual({ value: 2 });
  });

  it("keeps one cron fire per slot and lets a manual fire share its instant", () => {
    const database = withRoutine(65);
    insertFire(database, { id: fire("b"), kind: "cron" });
    insertFire(database, { id: fire("c"), kind: "manual" });
    expect(() => {
      insertFire(database, { id: fire("d"), kind: "cron" });
    }).toThrow(/UNIQUE constraint failed/u);
  });

  it("holds a manual fire unclaimed only while it launches, claims it once and keeps its kind", () => {
    const database = withRoutine(65);
    expect(() => {
      insertFire(database, { id: fire("b"), kind: "manual", missed: 2 });
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      insertFire(database, { claimedAt: now, id: fire("b"), kind: "cron" });
    }).toThrow(/CHECK constraint failed/u);
    expect(() => {
      insertFire(database, {
        id: fire("b"),
        kind: "manual",
        sessionId: "session_1",
      });
    }).toThrow(/CHECK constraint failed/u);
    insertFire(database, { id: fire("b"), kind: "manual" });
    expect(() => {
      database.exec(
        "UPDATE routine_fires SET outcome = 'failed', reason = 'launch_failed'",
      );
    }).toThrow(/CHECK constraint failed/u);
    database.exec(`UPDATE routine_fires SET claimed_at = '${now}'`);
    expect(() => {
      database.exec(`UPDATE routine_fires SET claimed_at = '${now}'`);
    }).toThrow(/claimed once/u);
    expect(() => {
      database.exec("UPDATE routine_fires SET trigger_kind = 'cron'");
    }).toThrow(/identity is immutable/u);
    expect(() => {
      database.exec("DELETE FROM routine_fires");
    }).toThrow(/never deleted/u);
  });

  it("finds the unclaimed manual fires through an index", () => {
    const database = withRoutine(65);
    const plan = database
      .prepare(
        `EXPLAIN QUERY PLAN SELECT fire_id FROM routine_fires
         WHERE trigger_kind = 'manual' AND claimed_at IS NULL ORDER BY sequence`,
      )
      .all()
      .map((row) => String(row.detail));
    expect(plan.join(" ")).toContain("routine_fires_unclaimed");
  });
});
