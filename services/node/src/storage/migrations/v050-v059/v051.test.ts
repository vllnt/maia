import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../schema/index.js";

const now = "2026-10-02T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertNode = (
  database: DatabaseSync,
  values: Readonly<Record<string, string>>,
) =>
  database
    .prepare(
      `INSERT INTO remote_nodes(name, host, root, profile, state, revision,
         job_command_id, record_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 'command_01', '{}', ?, ?)`,
    )
    .run(
      values.name ?? "vps",
      values.host ?? "vps-master",
      values.root ?? "/home/u/.maia",
      "default",
      values.state ?? "ready",
      now,
      now,
    );

describe("migration 51: remote Nodes", () => {
  it("adds the registry on top of migration 50 and refuses unsafe names and hosts", () => {
    const database = openAt(51);
    insertNode(database, {});
    expect(() => insertNode(database, { name: "-vps" })).toThrow();
    expect(() => insertNode(database, { name: "Vps" })).toThrow();
    expect(() =>
      insertNode(database, { host: "-oProxyCommand=x", name: "b" }),
    ).toThrow();
    expect(() =>
      insertNode(database, { name: "c", root: "relative" }),
    ).toThrow();
    expect(() => insertNode(database, { name: "d", state: "gone" })).toThrow();
  });

  it("keeps one live name per host, root and profile", () => {
    const database = openAt(51);
    insertNode(database, { state: "removed" });
    insertNode(database, { name: "again" });
    expect(() => insertNode(database, { name: "third" })).toThrow();
  });
});
