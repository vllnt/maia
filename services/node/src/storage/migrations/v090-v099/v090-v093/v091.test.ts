import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-22T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertGateway = (
  database: DatabaseSync,
  id: string,
  keyEnvironment: null | string,
): void => {
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, 'codex-cli', 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
    )
    .run(id, id.replaceAll("_", "-"), `/private/accounts/${id}`, now, now);
  database
    .prepare(
      `INSERT INTO connection_gateways(connection_id, base_url, key_env, created_at)
       VALUES (?, 'https://gateway.example.com', ?, ?)`,
    )
    .run(id, keyEnvironment, now);
};

describe("migration 91", () => {
  it("keeps an earlier gateway with no variable name", () => {
    const database = openAt(90);
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
          config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES ('connection_gw', 'gw', 'codex-cli', 'maia-managed', '/private/accounts/connection_gw', 'enabled', 2, 1, ?, ?)`,
      )
      .run(now, now);
    database
      .prepare(
        `INSERT INTO connection_gateways(connection_id, base_url, created_at)
         VALUES ('connection_gw', 'https://gateway.example.com', ?)`,
      )
      .run(now);
    applyMigrations(database, 91, now);
    expect(
      database
        .prepare(
          "SELECT base_url AS url, key_env AS keyEnv FROM connection_gateways",
        )
        .all(),
    ).toEqual([{ keyEnv: nil, url: "https://gateway.example.com" }]);
    database.close();
  });

  it("stores the name of the variable that holds a gateway key, and only that", () => {
    const database = openAt(91);
    [
      "MAIA_GATEWAY_API_KEY",
      "MAIA_GATEWAY_API_KEY_TEAM_B",
      "MAIA_GATEWAY_API_KEY_2",
    ].forEach((name, index) => {
      expect(() => {
        insertGateway(database, `connection_ok${String(index)}`, name);
      }).not.toThrow();
    });
    [
      "PATH",
      "MAIA_NODE_TOKEN",
      "MAIA_GATEWAY_API_KEYS",
      "MAIA_GATEWAY_API_KEY-B",
      "MAIA_GATEWAY_API_KEY_b",
      `MAIA_GATEWAY_API_KEY_${"A".repeat(44)}`,
    ].forEach((name, index) => {
      expect(() => {
        insertGateway(database, `connection_bad${String(index)}`, name);
      }).toThrow(/CHECK/u);
    });
    database.close();
  });

  it("keeps a gateway's base URL and reference immutable", () => {
    const database = openAt(91);
    insertGateway(database, "connection_gw", "MAIA_GATEWAY_API_KEY");
    expect(() =>
      database
        .prepare(
          "UPDATE connection_gateways SET key_env = 'MAIA_GATEWAY_API_KEY_B'",
        )
        .run(),
    ).toThrow(/immutable/u);
    database.close();
  });
});
