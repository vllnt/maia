import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 121;
const now = "2026-11-29T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insert = (
  database: DatabaseSync,
  row: {
    readonly endpointHost?: string;
    readonly executor: string;
    readonly id: string;
    readonly managed?: boolean;
  },
) =>
  database
    .prepare(
      `INSERT INTO connections(connection_id, name, executor, config_root_kind,
        config_root_path, state, max_concurrent_sessions, revision, created_at,
        updated_at${row.endpointHost === undefined ? "" : ", endpoint_host"})
       VALUES (?, ?, ?, ?, ?, 'enabled', 2, 1, ?, ?${row.endpointHost === undefined ? "" : ", ?"})`,
    )
    .run(
      row.id,
      row.id.replaceAll("_", "-"),
      row.executor,
      row.managed === true ? "maia-managed" : "system-default",
      row.managed === true ? `/private/accounts/${row.id}` : nil,
      now,
      now,
      ...(row.endpointHost === undefined ? [] : [row.endpointHost]),
    );

describe(`migration ${String(VERSION)} (system account endpoint host)`, () => {
  it("keeps every earlier account with no endpoint", () => {
    const database = openAt(VERSION - 1);
    insert(database, { executor: "claude-code", id: "connection_claude" });
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT connection_id AS id, endpoint_host AS host FROM connections",
        )
        .all(),
    ).toEqual([{ host: nil, id: "connection_claude" }]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("takes a host and port on a system-default account, IPv6 included", () => {
    const database = openAt(VERSION);
    insert(database, {
      endpointHost: "proxy.example.test:8317",
      executor: "claude-code",
      id: "connection_claude",
    });
    insert(database, {
      endpointHost: "[::1]:8317",
      executor: "codex-cli",
      id: "connection_codex",
    });
    expect(
      database
        .prepare(
          "SELECT endpoint_host AS host FROM connections ORDER BY sequence",
        )
        .all(),
    ).toEqual([{ host: "proxy.example.test:8317" }, { host: "[::1]:8317" }]);
  });

  it("refuses a host on a Maia-managed account, a URL or a command", () => {
    const database = openAt(VERSION);
    expect(() => {
      insert(database, {
        endpointHost: "proxy.example.test",
        executor: "codex-cli",
        id: "connection_managed",
        managed: true,
      });
    }).toThrow(/CHECK/u);
    [
      "https://proxy.example.test",
      "proxy.example.test/v1",
      "$(print-key)",
      "",
    ].forEach((endpointHost, index) => {
      expect(() => {
        insert(database, {
          endpointHost,
          executor: index % 2 === 0 ? "claude-code" : "codex-cli",
          id: `connection_${String(index)}`,
        });
      }).toThrow(/CHECK/u);
    });
  });

  it("refuses to migrate back one version and leaves the store as it was", () => {
    const database = openAt(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
