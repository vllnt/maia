import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-03T10:00:00.000Z";
const routineId = `routine_${"a".repeat(32)}`;
const fireId = `fire_${"b".repeat(32)}`;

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

/** An empty string stands for an absent column, which `NULLIF` stores as NULL. */
const insertRoutine = (
  database: DatabaseSync,
  values: Partial<
    Record<"executor" | "nextFireAt" | "routineId" | "state", string>
  > = {},
) => {
  const row = {
    executor: "codex-cli",
    nextFireAt: "2026-10-03T10:15:00.000Z",
    routineId,
    state: "active",
    ...values,
  };
  return database
    .prepare(
      `INSERT INTO routines(routine_id, name, cron_expression, time_zone,
         project_id, executor, prompt, state, next_fire_at, confirmed_by,
         revision, created_at, updated_at)
       VALUES (?, 'Triage', '*/15 * * * *', 'UTC', 'project_1', NULLIF(?, ''),
         'Go.', ?, NULLIF(?, ''), 'actor_1', 1, ?, ?)`,
    )
    .run(row.routineId, row.executor, row.state, row.nextFireAt, now, now);
};

const insertFire = (
  database: DatabaseSync,
  fire: {
    readonly outcome: string;
    readonly reason: string;
    readonly scheduledAt?: string;
  },
) =>
  database
    .prepare(
      `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
         reason, recorded_at, updated_at) VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, ?)`,
    )
    .run(
      fireId,
      routineId,
      fire.scheduledAt ?? now,
      fire.outcome,
      fire.reason,
      now,
      now,
    );

describe("migration 64: scheduled Sessions", () => {
  it("adds the routine tables and leaves every earlier table", () => {
    const before = openAt(63);
    const names = () =>
      before
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'routine%' ORDER BY name",
        )
        .all()
        .map((row) => String(row.name));
    expect(names()).toEqual([]);
    applyMigrations(before, 64, now);
    expect(names()).toEqual(["routine_fires", "routine_previews", "routines"]);
  });

  it("admits a routine only with a next fire while active and a Session source", () => {
    const database = withProject(64);
    expect(() => insertRoutine(database, { nextFireAt: "" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertRoutine(database, { state: "paused" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => insertRoutine(database, { executor: "" })).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() =>
      insertRoutine(database, { routineId: "routine_short" }),
    ).toThrow(/CHECK constraint failed/u);
    insertRoutine(database);
    expect(() => insertRoutine(database)).toThrow(/UNIQUE constraint failed/u);
  });

  it("refuses a routine for a missing Project", () => {
    const database = openAt(64);
    expect(() => insertRoutine(database)).toThrow(
      /FOREIGN KEY constraint failed/u,
    );
  });

  it("keeps the definition immutable, disabling final and rows retained", () => {
    const database = withProject(64);
    insertRoutine(database);
    expect(() => {
      database.exec("UPDATE routines SET prompt = 'Other'");
    }).toThrow(/definition is immutable/u);
    database.exec(
      "UPDATE routines SET state = 'disabled', next_fire_at = NULL, revision = 2",
    );
    expect(() => {
      database.exec(
        "UPDATE routines SET state = 'paused', next_fire_at = NULL, revision = 3",
      );
    }).toThrow(/stays disabled/u);
    expect(() => {
      database.exec("DELETE FROM routines");
    }).toThrow(/never deleted/u);
  });

  it("types every fire outcome with its reason and settles it once", () => {
    const database = withProject(64);
    insertRoutine(database);
    expect(() =>
      insertFire(database, { outcome: "failed", reason: "" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      insertFire(database, { outcome: "skipped", reason: "held" }),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      insertFire(database, { outcome: "started", reason: "" }),
    ).toThrow(/CHECK constraint failed/u);
    insertFire(database, { outcome: "launching", reason: "" });
    database.exec(
      "UPDATE routine_fires SET outcome = 'failed', reason = 'held'",
    );
    expect(() => {
      database.exec("UPDATE routine_fires SET reason = 'launch_failed'");
    }).toThrow(/is final/u);
    expect(() => {
      database.exec("DELETE FROM routine_fires");
    }).toThrow(/never deleted/u);
  });

  it("allows one fire per routine slot", () => {
    const database = withProject(64);
    insertRoutine(database);
    insertFire(database, { outcome: "launching", reason: "" });
    expect(() =>
      database
        .prepare(
          `INSERT INTO routine_fires(fire_id, routine_id, scheduled_at, outcome,
             recorded_at, updated_at) VALUES (?, ?, ?, 'launching', ?, ?)`,
        )
        .run(`fire_${"c".repeat(32)}`, routineId, now, now, now),
    ).toThrow(/UNIQUE constraint failed/u);
  });

  it("finds the fire of a Session through an index", () => {
    const database = withProject(64);
    const plan = database
      .prepare(
        "EXPLAIN QUERY PLAN SELECT fire_id FROM routine_fires WHERE session_id = 'session_1'",
      )
      .all()
      .map((row) => String(row.detail));
    expect(plan.join(" ")).toContain("routine_fires_session");
  });
});
