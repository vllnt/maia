import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../../testing/processes/index.js";
import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 156;
const now = "2026-12-15T10:00:00.000Z";
const terminalId = "terminal_01";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 2n,
    workspaceId: "workspace_01",
  });
  seedRunningLiveTerminal(database, terminalId);
  return database;
};

const storeFailure = (database: DatabaseSync, value: string) =>
  database
    .prepare(
      `UPDATE terminal_live_sessions SET cleanup_failure = ?
       WHERE terminal_id = ?`,
    )
    .run(value, terminalId);

const storedFailure = (database: DatabaseSync) =>
  database
    .prepare(
      `SELECT cleanup_failure AS failure FROM terminal_live_sessions
       WHERE terminal_id = ?`,
    )
    .get(terminalId);

describe(`migration ${String(VERSION)} Terminal cleanup failure`, () => {
  it("keeps every stored Terminal without a failure", () => {
    using database = openAt(VERSION - 1);
    expect(storageCompatibilityOf(database).verdict).toBe("migrates");
    applyMigrations(database, VERSION, now);
    expect(storageCompatibilityOf(database).schemaVersion).toBe(VERSION);
    expect(storedFailure(database)).toEqual({ failure: JSON.parse("null") });
  });

  it("takes a failure object and refuses anything else", () => {
    using database = openAt(VERSION);
    const failure = JSON.stringify({ message: "words", step: "launch" });
    storeFailure(database, failure);
    expect(storedFailure(database)).toEqual({ failure });
    expect(() => storeFailure(database, "not json")).toThrow(/CHECK/u);
    expect(() => storeFailure(database, "[]")).toThrow(/CHECK/u);
    expect(() =>
      storeFailure(database, JSON.stringify({ message: "x".repeat(4096) })),
    ).toThrow(/CHECK/u);
  });
});
