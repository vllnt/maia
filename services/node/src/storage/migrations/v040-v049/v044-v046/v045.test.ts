import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertConnection = (
  database: DatabaseSync,
  id: string,
  rootKind: "maia-managed" | "system-default",
): void => {
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
       VALUES (?, ?, 'codex-cli', ?, ?, 'enabled', 2, 1, ?, ?)`,
    )
    .run(
      id,
      id.replaceAll("_", "-"),
      rootKind,
      rootKind === "maia-managed" ? `/private/accounts/${id}` : nil,
      now,
      now,
    );
};

const markGateway = (database: DatabaseSync, id: string, baseUrl: string) =>
  database
    .prepare(
      "INSERT INTO connection_gateways(connection_id, base_url, created_at) VALUES (?, ?, ?)",
    )
    .run(id, baseUrl, now);

describe("v45 gateway Connections", () => {
  it("keeps v44 accounts and marks a Maia-managed row as a gateway", () => {
    const database = openAt(44);
    insertConnection(database, "connection_vendor", "maia-managed");
    applyMigrations(database, 45, now);
    expect(
      database.prepare("SELECT connection_id AS id FROM connections").all(),
    ).toEqual([{ id: "connection_vendor" }]);
    insertConnection(database, "connection_gw", "maia-managed");
    markGateway(database, "connection_gw", "https://gateway.example.com");
    expect(
      database.prepare("SELECT base_url AS url FROM connection_gateways").all(),
    ).toEqual([{ url: "https://gateway.example.com" }]);
    database.close();
  });

  it("accepts the base URLs the protocol accepts", () => {
    const database = openAt(45);
    [
      "https://gateway.example.com",
      "https://openrouter.ai/api",
      "https://gateway.example.com:8443/team/@scope",
      "http://localhost",
      "http://localhost:8317",
      "http://127.0.0.1:8317",
      "http://127.10.0.1",
      "http://[::1]:4000",
    ].forEach((baseUrl, index) => {
      const id = `connection_ok${String(index)}`;
      insertConnection(database, id, "maia-managed");
      expect(() => markGateway(database, id, baseUrl)).not.toThrow();
    });
    database.close();
  });

  it("refuses a system-default marker, other schemes, and any change or deletion", () => {
    const database = openAt(45);
    insertConnection(database, "connection_system", "system-default");
    expect(() =>
      markGateway(database, "connection_system", "https://gateway.example.com"),
    ).toThrow(/placeholder/u);
    insertConnection(database, "connection_gw", "maia-managed");
    [
      "ftp://gateway.example.com",
      "http://gateway.example.com",
      "http://localhost.evil.example",
      "http://127.0.0.1.evil.example",
      "http://localhost:x@evil.example",
      "http://localhost:80@evil.example",
      "http://[::1]@evil.example",
      "http://127.0.0.1@evil.example",
      "https://user@gateway.example.com",
      "https://?x",
      "https://",
      "https://gateway.example.com/a b",
      "https://gateway.example.com/",
      "https://gateway.example.com/v1",
    ].forEach((baseUrl) => {
      expect(() => markGateway(database, "connection_gw", baseUrl)).toThrow();
    });
    markGateway(database, "connection_gw", "https://gateway.example.com");
    expect(() => {
      database.exec(
        "UPDATE connection_gateways SET base_url = 'https://other.example.com'",
      );
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM connection_gateways");
    }).toThrow(/never deleted/u);
    database.close();
  });

  it("binds a vendor account only to its own executor without a model, and a gateway to either with one", () => {
    const database = openAt(45);
    insertConnection(database, "connection_vendor", "maia-managed");
    insertConnection(database, "connection_gw", "maia-managed");
    markGateway(database, "connection_gw", "https://gateway.example.com");
    const bind = (
      session: string,
      binding: readonly [string, string, null | string],
    ) =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id, model, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(session, ...binding, now);
    database.exec("BEGIN");
    expect(() =>
      bind("session_a", ["codex-cli", "connection_vendor", nil]),
    ).not.toThrow();
    expect(() =>
      bind("session_b", ["claude-code", "connection_vendor", nil]),
    ).toThrow(/does not match/u);
    expect(() =>
      bind("session_c", ["codex-cli", "connection_vendor", "gpt-5"]),
    ).toThrow(/does not match/u);
    expect(() =>
      bind("session_d", [
        "claude-code",
        "connection_gw",
        "anthropic/claude-sonnet-4.5",
      ]),
    ).not.toThrow();
    expect(() =>
      bind("session_e", ["codex-cli", "connection_gw", "bad model"]),
    ).toThrow();
    database.exec("ROLLBACK");
    database.close();
  });
});
