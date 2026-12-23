import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-10-31T10:00:00.000Z";

const openAt = (version: number, path = ":memory:"): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const nodeId = (database: DatabaseSync): unknown =>
  database.prepare("SELECT node_id AS id FROM event_journal_meta").get()?.id;

describe("migration 71, the event journal node ID", () => {
  it("gives an existing journal a random node ID once", () => {
    const database = openAt(69);
    expect(
      database
        .prepare("PRAGMA table_info(event_journal_meta)")
        .all()
        .map(({ name }) => name),
    ).not.toContain("node_id");
    applyMigrations(database, 71, now);
    expect(nodeId(database)).toMatch(/^node_[0-9a-f]{32}$/u);
    const other = openAt(71);
    expect(nodeId(other)).not.toBe(nodeId(database));
  });

  it("keeps the ID across a restart and refuses to change it", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-v071-"));
    const path = join(directory, "node.sqlite");
    const first = openAt(71, path);
    const before = nodeId(first);
    first.close();
    const database = openAt(71, path);
    expect(nodeId(database)).toBe(before);
    expect(() => {
      database.exec("UPDATE event_journal_meta SET node_id = 'node_other'");
    }).toThrow(/never changes/u);
    database.exec(
      "UPDATE event_journal_meta SET epoch = lower(hex(randomblob(16)))",
    );
    expect(nodeId(database)).toBe(before);
    database.close();
    rmSync(directory, { force: true, recursive: true });
  });
});
