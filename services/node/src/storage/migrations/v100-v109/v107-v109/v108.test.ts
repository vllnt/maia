import { DatabaseSync } from "node:sqlite";

import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 108;
const now = "2026-11-26T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const sqlNull = Option.getOrNull(Option.none());

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A Session with a goal written the way the Node wrote one before this migration. */
const withGoal = (database: DatabaseSync): DatabaseSync => {
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES ('session_a', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(now, now);
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at)
       VALUES ('session_a', 1, 'Ship the slice.', ?, ?, ?)`,
    )
    .run(digest, now, now);
  return database;
};

const update = (database: DatabaseSync, assignments: string) => () =>
  database
    .prepare(
      `UPDATE session_goals SET ${assignments} WHERE session_id = 'session_a'`,
    )
    .run();

describe(`migration ${String(VERSION)} (goal definition of done)`, () => {
  it("reads a goal set before it as active, with no line and no budget", () => {
    const database = withGoal(migrated(VERSION - 1));
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT state, dod_json AS dod, budget_unit AS unit, budget_limit AS lim, budget_used AS used FROM session_goals",
        )
        .all(),
    ).toEqual([
      { dod: "[]", lim: sqlNull, state: "active", unit: sqlNull, used: 0 },
    ]);
  });

  it("holds only the seven states, a JSON array of at most 32 lines and a budget in turns", () => {
    const database = withGoal(migrated(VERSION));
    [
      "paused",
      "blocked",
      "done",
      "failed",
      "cancelled",
      "budget",
      "active",
    ].forEach((state) => {
      expect(update(database, `state = '${state}'`)).not.toThrow();
    });
    expect(update(database, "state = 'archived'")).toThrow(/CHECK/u);
    expect(update(database, "dod_json = '{}'")).toThrow(/CHECK/u);
    expect(update(database, "dod_json = 'not json'")).toThrow(/CHECK/u);
    expect(
      update(
        database,
        `dod_json = '[${Array.from({ length: 33 }).fill("{}").join(",")}]'`,
      ),
    ).toThrow(/CHECK/u);
    expect(
      update(database, "budget_unit = 'tokens', budget_limit = 5"),
    ).toThrow(/CHECK/u);
    expect(update(database, "budget_unit = 'turns'")).toThrow(/CHECK/u);
    expect(update(database, "budget_unit = 'turns', budget_limit = 0")).toThrow(
      /CHECK/u,
    );
    expect(
      update(database, "budget_unit = 'turns', budget_limit = 10001"),
    ).toThrow(/CHECK/u);
    expect(
      update(
        database,
        "budget_unit = 'turns', budget_limit = 2, budget_used = 2",
      ),
    ).not.toThrow();
    expect(update(database, "budget_used = 3")).toThrow(/CHECK/u);
    expect(update(database, "budget_used = -1")).toThrow(/CHECK/u);
  });
});
