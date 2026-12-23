import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 136;
const now = "2026-12-05T10:00:00.000Z";

/** A store at `version`, foreign keys off so a Session row needs no Workspace. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertSession = (database: DatabaseSync) =>
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision,
        runtime, profile, state, revision, created_at, updated_at)
      VALUES ('session_x', 'workspace_x', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?)`,
    )
    .run(now, now);

const settings = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT executor_model AS model, executor_effort AS effort FROM sessions",
    )
    .all();

const nil = JSON.parse("null") as null;

describe(`migration ${String(VERSION)} Session executor settings`, () => {
  it("keeps every Session with no model or effort of its own", () => {
    const database = openAt(VERSION - 1);
    insertSession(database);
    applyMigrations(database, VERSION, now);
    expect(settings(database)).toEqual([{ effort: nil, model: nil }]);
  });

  it("takes a model and a known effort, and refuses an empty model or another effort", () => {
    const database = openAt(VERSION);
    insertSession(database);
    const set =
      (model: string | typeof nil, effort: string | typeof nil) => () =>
        database
          .prepare(
            "UPDATE sessions SET executor_model = ?, executor_effort = ?",
          )
          .run(model, effort);
    expect(set("sonnet", "ultra")).not.toThrow();
    expect(settings(database)).toEqual([{ effort: "ultra", model: "sonnet" }]);
    expect(set(nil, nil)).not.toThrow();
    expect(set("", nil)).toThrow(/CHECK constraint failed/u);
    expect(set(nil, "huge")).toThrow(/CHECK constraint failed/u);
  });
});
