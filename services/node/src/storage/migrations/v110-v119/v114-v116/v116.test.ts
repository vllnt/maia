import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const VERSION = 116;
const now = "2026-11-28T10:00:00.000Z";
const NATIVE = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** A v115 store with one adopted Session, as a Node left it. */
const withClaim = (): DatabaseSync => {
  const database = migrated(VERSION - 1);
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO session_adoptions(executor, native_id, session_id,
         working_directory_origin, command_id, created_at)
       VALUES ('codex-cli', ?, 'session_a', 'original', 'command_adopt', ?)`,
    )
    .run(NATIVE, now);
  return database;
};

const claims = (database: DatabaseSync) =>
  database
    .prepare(
      "SELECT native_id AS nativeId, session_id AS sessionId, writer FROM session_adoptions ORDER BY native_id",
    )
    .all();

const claim =
  (database: DatabaseSync, nativeId: string, writer: string) => () =>
    database
      .prepare(
        `INSERT INTO session_adoptions(executor, native_id, session_id,
           working_directory_origin, command_id, created_at, writer)
         VALUES ('claude-code', ?, ?, 'original', ?, ?, ?)`,
      )
      .run(nativeId, `session_${nativeId}`, `command_${nativeId}`, now, writer);

const detach =
  (database: DatabaseSync, sessionId = "session_a") =>
  () =>
    database
      .prepare(
        `INSERT INTO session_detachments(session_id, executor, native_id,
           writer, attached_by, command_id, detached_at)
         VALUES (?, 'codex-cli', ?, 'maia', 'command_adopt', 'command_detach', ?)`,
      )
      .run(sessionId, NATIVE, now);

const release = (database: DatabaseSync) => () =>
  database
    .prepare("DELETE FROM session_adoptions WHERE session_id = 'session_a'")
    .run();

describe(`migration ${String(VERSION)} (the claim's writer and its release)`, () => {
  it("keeps an earlier claim and names Maia its writer", () => {
    const database = withClaim();
    applyMigrations(database, VERSION, now);
    expect(claims(database)).toEqual([
      { nativeId: NATIVE, sessionId: "session_a", writer: "maia" },
    ]);
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });

  it("admits a claim another driver writes and no other writer", () => {
    const database = withClaim();
    applyMigrations(database, VERSION, now);
    expect(claim(database, "native-b", "external")).not.toThrow();
    expect(claim(database, "native-c", "someone")).toThrow(/CHECK/u);
    expect(claims(database).map(({ writer }) => writer)).toEqual([
      "maia",
      "external",
    ]);
  });

  it("releases a claim only after its detachment, and never changes one", () => {
    const database = withClaim();
    applyMigrations(database, VERSION, now);
    expect(() =>
      database
        .prepare("UPDATE session_adoptions SET writer = 'external'")
        .run(),
    ).toThrow(/immutable/u);
    expect(release(database)).toThrow(/released by a detachment alone/u);
    expect(detach(database)).not.toThrow();
    expect(release(database)).not.toThrow();
    expect(claims(database)).toEqual([]);
    expect(claim(database, NATIVE, "maia")).not.toThrow();
  });

  it("keeps one detachment for a Session's life", () => {
    const database = withClaim();
    applyMigrations(database, VERSION, now);
    detach(database)();
    expect(detach(database)).toThrow(/UNIQUE|PRIMARY/u);
    expect(() =>
      database
        .prepare("UPDATE session_detachments SET writer = 'external'")
        .run(),
    ).toThrow(/immutable/u);
    expect(() =>
      database.prepare("DELETE FROM session_detachments").run(),
    ).toThrow(/immutable/u);
  });

  it("refuses to migrate a v116 store back to v115 and leaves it as it was", () => {
    const database = migrated(VERSION);
    expect(() => {
      applyMigrations(database, VERSION - 1, now);
    }).toThrow();
    expect(database.prepare("PRAGMA user_version").get()?.user_version).toBe(
      VERSION,
    );
  });
});
