import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 84;
const now = "2026-11-09T10:00:00.000Z";
const later = "2026-11-09T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const otherRoutineId = `routine_${"d".repeat(32)}`;
const agentId = `agent_${"e".repeat(32)}`;
const otherAgentId = `agent_${"f".repeat(32)}`;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const withProject = (version: number): DatabaseSync => {
  const database = openAt(version);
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
  return database;
};

const insertAgent = (database: DatabaseSync, id: string) =>
  database
    .prepare(
      "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, 'project_1', ?)",
    )
    .run(id, now);

/**
 * An empty string stands for an absent column, which `NULLIF` stores as NULL.
 * Without `agentId` the insert leaves the column out, as before this migration.
 */
const insertRoutine = (
  database: DatabaseSync,
  values: Partial<
    Record<
      "agentId" | "executor" | "model" | "routineId" | "state",
      string | undefined
    >
  > = {},
) => {
  const row = {
    executor: "codex-cli",
    model: "",
    routineId,
    state: "active",
    ...values,
  };
  const agent = row.agentId;
  return database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, ${agent === undefined ? "" : "agent_id,"} executor, model,
         prompt, state, next_fire_at, confirmed_by, revision, created_at,
         updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1',
         ${agent === undefined ? "" : "NULLIF(?, ''),"} NULLIF(?, ''),
         NULLIF(?, ''), 'Go.', ?, CASE ? WHEN 'active' THEN ? END, 'actor_1', 1,
         ?, ?)`,
    )
    .run(
      row.routineId,
      ...(agent === undefined ? [] : [agent]),
      row.executor,
      row.model,
      row.state,
      row.state,
      later,
      now,
      now,
    );
};

const insertFire = (
  database: DatabaseSync,
  fire: {
    readonly fireId: string;
    readonly outcome: string;
    readonly reason?: string;
    readonly routineId?: string;
    readonly scheduledAt?: string;
    readonly sessionId?: string;
    readonly trigger?: "cron" | "manual";
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, trigger_kind, scheduled_at,
         outcome, reason, session_id, turn_id, recorded_at, claimed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), ?,
         CASE WHEN ? = 'manual' AND ? <> 'launching' THEN ? END, ?)`,
    )
    .run(
      fire.fireId,
      fire.routineId ?? routineId,
      fire.trigger ?? "cron",
      fire.scheduledAt ?? now,
      fire.outcome,
      fire.reason ?? "",
      fire.sessionId ?? "",
      fire.sessionId === undefined ? "" : "turn_1",
      now,
      fire.trigger ?? "cron",
      fire.outcome,
      later,
      now,
    );

const routineColumns = `sequence, routine_id, name, cron_expression, time_zone,
  project_id, connection_id, executor, model, prompt, state, next_fire_at,
  confirmed_by, revision, created_at, updated_at`;

/** Every row, index, trigger and sequence the rebuild must put back. */
const snapshot = (database: DatabaseSync) => ({
  fires: database
    .prepare("SELECT * FROM routine_fires ORDER BY sequence")
    .all(),
  objects: database
    .prepare(
      // Each index and trigger comes back with its definition, except the two
      // tables and the trigger that now guards `agent_id`.
      `SELECT type, name, tbl_name,
         CASE WHEN name IN ('routines', 'routine_fires', 'routines_definition_immutable')
           THEN NULL ELSE sql END AS sql
       FROM sqlite_master
       WHERE tbl_name IN ('routines', 'routine_fires') AND sql IS NOT NULL
       ORDER BY type, name`,
    )
    .all(),
  routines: database
    .prepare(`SELECT ${routineColumns} FROM routines ORDER BY sequence`)
    .all(),
  sequences: database
    .prepare(
      `SELECT name, seq FROM sqlite_sequence
       WHERE name IN ('routines', 'routine_fires') ORDER BY name`,
    )
    .all(),
});

const seedExecutorHistory = (database: DatabaseSync) => {
  insertRoutine(database);
  insertRoutine(database, { routineId: otherRoutineId, state: "paused" });
  insertFire(database, {
    fireId: `fire_${"1".repeat(32)}`,
    outcome: "started",
    sessionId: "session_1",
  });
  insertFire(database, {
    fireId: `fire_${"2".repeat(32)}`,
    outcome: "failed",
    reason: "held",
    scheduledAt: later,
  });
  insertFire(database, {
    fireId: `fire_${"3".repeat(32)}`,
    outcome: "launching",
    trigger: "manual",
  });
  insertFire(database, {
    fireId: `fire_${"4".repeat(32)}`,
    outcome: "started",
    sessionId: "session_2",
    trigger: "manual",
  });
};

describe(`migration ${String(VERSION)}: a routine runs an Agent`, () => {
  it("keeps every executor routine, fire, index, trigger and sequence", () => {
    const database = withProject(VERSION - 1);
    seedExecutorHistory(database);
    const before = snapshot(database);
    expect(before.fires).toHaveLength(4);

    applyMigrations(database, VERSION, now);

    expect(snapshot(database)).toEqual(before);
    expect(
      database
        .prepare(
          "SELECT agent_id AS agentId FROM routines WHERE agent_id IS NOT NULL",
        )
        .all(),
    ).toEqual([]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE '%held%' OR name LIKE '%_v84'",
        )
        .all(),
    ).toEqual([]);
    insertFire(database, {
      fireId: `fire_${"5".repeat(32)}`,
      outcome: "launching",
      scheduledAt: "2026-11-09T11:00:00.000Z",
    });
    expect(
      database
        .prepare("SELECT MAX(sequence) AS latest FROM routine_fires")
        .get(),
    ).toEqual({ latest: 5 });
  });

  it("stores a routine that names an Agent and no other route", () => {
    const database = withProject(VERSION);
    insertAgent(database, agentId);
    insertRoutine(database, { agentId, executor: "" });
    expect(
      database
        .prepare(
          "SELECT agent_id AS agentId FROM routines WHERE executor IS NULL AND model IS NULL",
        )
        .all(),
    ).toEqual([{ agentId }]);
  });

  it("refuses a routine with both routes or with neither", () => {
    const database = withProject(VERSION);
    insertAgent(database, agentId);
    expect(() => insertRoutine(database, { agentId })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() =>
      insertRoutine(database, { agentId, executor: "", model: "gpt-x" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() => insertRoutine(database, { executor: "" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertRoutine(database, { model: "gpt-x" })).toThrow(
      /CHECK constraint failed/u,
    );
  });

  it("refuses a routine for a missing Agent", () => {
    const database = withProject(VERSION);
    expect(() => insertRoutine(database, { agentId, executor: "" })).toThrow(
      /FOREIGN KEY constraint failed/u,
    );
  });

  it("keeps the Agent of a routine immutable", () => {
    const database = withProject(VERSION);
    insertAgent(database, agentId);
    insertAgent(database, otherAgentId);
    insertRoutine(database, { agentId, executor: "" });
    expect(() => {
      database.prepare("UPDATE routines SET agent_id = ?").run(otherAgentId);
    }).toThrow(/definition is immutable/u);
    expect(() => {
      database.exec("DELETE FROM routines");
    }).toThrow(/never deleted/u);
  });

  it("records a fire a disabled Agent failed", () => {
    const database = withProject(VERSION);
    insertAgent(database, agentId);
    insertRoutine(database, { agentId, executor: "" });
    insertFire(database, {
      fireId: `fire_${"6".repeat(32)}`,
      outcome: "failed",
      reason: "agent_disabled",
    });
    expect(database.prepare("SELECT reason FROM routine_fires").all()).toEqual([
      { reason: "agent_disabled" },
    ]);
    expect(() =>
      insertFire(database, {
        fireId: `fire_${"7".repeat(32)}`,
        outcome: "failed",
        reason: "agent_missing",
        scheduledAt: later,
      }),
    ).toThrow(/CHECK constraint failed/u);
  });
});
