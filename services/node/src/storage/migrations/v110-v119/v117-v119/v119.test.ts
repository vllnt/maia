import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 119;
const now = "2026-11-30T10:00:00.000Z";
const nil = JSON.parse("null") as null;
const MISMATCH = /does not match its connection/u;

/** A store at `version` with a codex-cli account and a gateway, foreign keys off so a binding needs no Session row. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  ["connection_vendor", "connection_gw"].forEach((id) =>
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES (?, ?, 'codex-cli', 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
      )
      .run(id, id.slice(11), `/private/${id}`, now, now),
  );
  database
    .prepare(
      "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES ('connection_gw', 'https://gateway.example.com', ?)",
    )
    .run(now);
  return database;
};

/** One binding row: Session, executor, Connection and model. */
type Binding = readonly [string, string, string, null | string];

const bind = (database: DatabaseSync, binding: Binding) => () =>
  database
    .prepare(
      `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(...binding, now);

describe(`migration ${String(VERSION)} vendor Session models`, () => {
  it("refused a model on a vendor account before it", () => {
    const database = openAt(VERSION - 1);
    expect(
      bind(database, ["session_a", "codex-cli", "connection_vendor", "gpt-5"]),
    ).toThrow(MISMATCH);
    database.close();
  });

  it("binds a vendor account to its own executor with or without a model, and a gateway to any", () => {
    const database = openAt(VERSION);
    const admitted: readonly Binding[] = [
      ["session_a", "codex-cli", "connection_vendor", "gpt-5"],
      ["session_b", "codex-cli", "connection_vendor", nil],
      ["session_d", "claude-code", "connection_gw", "m-1"],
    ];
    admitted.forEach((binding) => {
      expect(bind(database, binding)).not.toThrow();
    });
    expect(
      bind(database, ["session_c", "claude-code", "connection_vendor", "x"]),
    ).toThrow(MISMATCH);
    expect(
      bind(database, [
        "session_e",
        "codex-cli",
        "connection_vendor",
        "bad model",
      ]),
    ).toThrow();
    database.close();
  });
});
