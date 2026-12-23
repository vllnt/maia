import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

describe("migration 143 default Session effort", () => {
  it("preserves existing settings and constrains the explicit default marker", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    const now = "2026-12-07T12:00:00.000Z";
    applyMigrations(database, 142, now);
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
      runtime, profile, state, revision, created_at, updated_at, executor_effort)
      VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, 'high')`,
      )
      .run(now, now);
    applyMigrations(database, 143, now);
    expect(
      database
        .prepare(
          "SELECT executor_effort AS effort, executor_effort_default AS usesDefault FROM sessions",
        )
        .get(),
    ).toEqual({ effort: "high", usesDefault: 0 });
    database.exec("UPDATE sessions SET executor_effort_default = 1");
    expect(() => {
      database.exec("UPDATE sessions SET executor_effort_default = 2");
    }).toThrow(/CHECK constraint/u);
    applyMigrations(database, 143, now);
    expect(
      database
        .prepare("SELECT executor_effort_default AS usesDefault FROM sessions")
        .get(),
    ).toEqual({ usesDefault: 1 });
    database.close();
  });
});
