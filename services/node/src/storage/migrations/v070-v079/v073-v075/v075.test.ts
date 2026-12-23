import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-02T00:00:00.000Z";
const insert = (db: DatabaseSync, id: string, cap: number) =>
  db
    .prepare(
      `
  INSERT INTO connections(connection_id, name, executor, config_root_kind, state,
    max_concurrent_sessions, revision, created_at, updated_at)
  VALUES (?, ?, 'codex-cli', 'system-default', 'enabled', ?, 1, ?, ?)
`,
    )
    .run(id, id, cap, now, now);

describe("migration 75 account capacity", () => {
  it("preserves identities, revisions and limits while widening to 64", () => {
    const db = new DatabaseSync(":memory:");
    try {
      configureDatabase(db);
      applyMigrations(db, 74, now);
      expect(() => insert(db, "account", 64)).toThrow();
      insert(db, "account", 16);
      db.prepare(
        `INSERT INTO connection_grants(grant_id, connection_id, scope_kind, scope_id, state, revision, created_at, updated_at)
        VALUES (?, 'account', 'workspace', 'workspace_test', 'active', 1, ?, ?)`,
      ).run(`grant_${"a".repeat(32)}`, now, now);
      const grant = db.prepare("SELECT * FROM connection_grants").get();
      const before = db.prepare("SELECT * FROM connections").get();
      applyMigrations(db, 75, now);
      expect(db.prepare("SELECT * FROM connections").get()).toEqual(before);
      expect(db.prepare("SELECT * FROM connection_grants").get()).toEqual(
        grant,
      );
      db.prepare(
        "UPDATE connections SET max_concurrent_sessions = 64, revision = 2",
      ).run();
      expect(
        db
          .prepare("SELECT max_concurrent_sessions AS cap FROM connections")
          .get()?.cap,
      ).toBe(64);
      expect(() => {
        db.exec(
          "UPDATE connections SET max_concurrent_sessions = 65, revision = 3",
        );
      }).toThrow();
      expect(() => {
        db.exec("UPDATE connections SET max_concurrent_sessions = 1");
      }).toThrow();
      expect(() => {
        db.exec("DELETE FROM connections");
      }).toThrow();
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
      applyMigrations(db, 75, now);
    } finally {
      db.close();
    }
  });
});
