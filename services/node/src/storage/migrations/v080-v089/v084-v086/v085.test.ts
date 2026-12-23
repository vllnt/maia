import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 85;
const now = "2026-11-09T10:00:00.000Z";
const later = "2026-11-09T10:15:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const otherRoutineId = `routine_${"d".repeat(32)}`;
const agentId = `agent_${"e".repeat(32)}`;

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
  database
    .prepare(
      "INSERT INTO agents(agent_id, project_id, created_at) VALUES (?, 'project_1', ?)",
    )
    .run(agentId, now);
  return database;
};

/**
 * An empty string stands for an absent column, which `NULLIF` stores as NULL.
 * Without `mode` the insert leaves the column out, as before this migration.
 */
const insertRoutine = (
  database: DatabaseSync,
  values: Partial<
    Record<
      "agentId" | "executor" | "mode" | "routineId" | "state",
      string | undefined
    >
  > = {},
) => {
  const {
    agentId,
    executor,
    mode,
    routineId: id,
    state,
  } = {
    executor: "codex-cli",
    routineId,
    state: "active",
    ...values,
  };
  return database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, agent_id, ${mode === undefined ? "" : "mode,"} executor,
         prompt, state, next_fire_at, confirmed_by, revision, created_at,
         updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', NULLIF(?, ''),
         ${mode === undefined ? "" : "?,"} NULLIF(?, ''), 'Go.', ?,
         CASE ? WHEN 'active' THEN ? END, 'actor_1', 1, ?, ?)`,
    )
    .run(
      id,
      agentId ?? "",
      ...(mode === undefined ? [] : [mode]),
      executor,
      state,
      state,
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
  project_id, agent_id, connection_id, executor, model, prompt, state,
  next_fire_at, confirmed_by, revision, created_at, updated_at`;

/** A trigger's definition with its whitespace collapsed, so a comparison reads its words, not its layout. */
const triggerSql = (database: DatabaseSync, name: string): string =>
  database
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?",
    )
    .all(name)
    .flatMap((row) => Object.values(row))
    .join("")
    .replaceAll(/\s+/gu, " ");

/** Every row, index, trigger and sequence the rebuild must put back. */
const snapshot = (database: DatabaseSync) => ({
  fires: database
    .prepare("SELECT * FROM routine_fires ORDER BY sequence")
    .all(),
  objects: database
    .prepare(
      // Each index and trigger comes back with its definition, except the two
      // tables and the trigger that now guards `mode`, which a test pins itself.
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

const seedHistory = (database: DatabaseSync) => {
  insertRoutine(database);
  insertRoutine(database, {
    agentId,
    executor: "",
    routineId: otherRoutineId,
    state: "paused",
  });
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
    outcome: "failed",
    reason: "agent_disabled",
    routineId: otherRoutineId,
  });
  insertFire(database, {
    fireId: `fire_${"5".repeat(32)}`,
    outcome: "started",
    sessionId: "session_2",
    trigger: "manual",
  });
};

describe(`migration ${String(VERSION)}: a routine continues an Agent's home Session`, () => {
  it("keeps every routine, fire, index, trigger and sequence, and makes each routine new", () => {
    const database = withProject(VERSION - 1);
    seedHistory(database);
    const before = snapshot(database);
    expect(before.fires).toHaveLength(5);
    const guarded = triggerSql(database, "routines_definition_immutable");
    expect(guarded).toContain("executor, model");

    applyMigrations(database, VERSION, now);

    expect(snapshot(database)).toEqual(before);
    expect(triggerSql(database, "routines_definition_immutable")).toBe(
      guarded.replace("executor, model", "executor, mode, model"),
    );
    expect(
      database.prepare("SELECT DISTINCT mode FROM routines").all(),
    ).toEqual([{ mode: "new" }]);
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          "SELECT name FROM sqlite_master WHERE name LIKE '%held%' OR name LIKE '%_v85'",
        )
        .all(),
    ).toEqual([]);
    insertFire(database, {
      fireId: `fire_${"6".repeat(32)}`,
      outcome: "launching",
      scheduledAt: "2026-11-09T11:00:00.000Z",
    });
    expect(
      database
        .prepare("SELECT MAX(sequence) AS latest FROM routine_fires")
        .get(),
    ).toEqual({ latest: 6 });
  });

  it("stores a routine that names an Agent and continues, and a routine of either mode that does not", () => {
    const database = withProject(VERSION);
    insertRoutine(database, { agentId, executor: "", mode: "continue" });
    insertRoutine(database, {
      agentId,
      executor: "",
      mode: "new",
      routineId: otherRoutineId,
    });
    insertRoutine(database, {
      routineId: `routine_${"b".repeat(32)}`,
    });
    expect(
      database.prepare("SELECT mode FROM routines ORDER BY sequence").all(),
    ).toEqual([{ mode: "continue" }, { mode: "new" }, { mode: "new" }]);
  });

  it("refuses a routine that continues without an Agent, and a mode that is neither", () => {
    const database = withProject(VERSION);
    expect(() => insertRoutine(database, { mode: "continue" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() =>
      insertRoutine(database, { agentId, executor: "", mode: "resume" }),
    ).toThrow(/CHECK constraint failed/u);
  });

  it("keeps the mode of a routine immutable", () => {
    const database = withProject(VERSION);
    insertRoutine(database, { agentId, executor: "", mode: "continue" });
    insertRoutine(database, {
      agentId,
      executor: "",
      routineId: otherRoutineId,
    });
    expect(() => {
      database
        .prepare("UPDATE routines SET mode = 'new' WHERE routine_id = ?")
        .run(routineId);
    }).toThrow(/definition is immutable/u);
    expect(() => {
      database
        .prepare("UPDATE routines SET mode = 'continue' WHERE routine_id = ?")
        .run(otherRoutineId);
    }).toThrow(/definition is immutable/u);
  });

  it("records a fire whose home Session was unavailable", () => {
    const database = withProject(VERSION);
    insertRoutine(database, { agentId, executor: "", mode: "continue" });
    insertFire(database, {
      fireId: `fire_${"7".repeat(32)}`,
      outcome: "failed",
      reason: "home_session_unavailable",
    });
    expect(database.prepare("SELECT reason FROM routine_fires").all()).toEqual([
      { reason: "home_session_unavailable" },
    ]);
    expect(() =>
      insertFire(database, {
        fireId: `fire_${"8".repeat(32)}`,
        outcome: "failed",
        reason: "home_session_missing",
        scheduledAt: later,
      }),
    ).toThrow(/CHECK constraint failed/u);
  });
});
