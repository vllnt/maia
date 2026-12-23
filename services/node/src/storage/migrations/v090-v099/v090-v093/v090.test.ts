import { DatabaseSync } from "node:sqlite";

import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const now = "2026-11-22T10:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const sqlNull = Option.getOrNull(Option.none());

const migrated = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const insertSession = (database: DatabaseSync, sessionId: string): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
    )
    .run(sessionId, now, now);
  database.exec("PRAGMA foreign_keys = ON");
};

const insertGoal = (
  database: DatabaseSync,
  values: {
    readonly digest?: null | string;
    readonly revision?: number;
    readonly sessionId?: string;
    readonly setAt?: null | string;
    readonly text?: null | string;
  } = {},
): void => {
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.sessionId ?? "session_a",
      values.revision ?? 1,
      values.text === undefined ? "ship the slice" : values.text,
      values.digest === undefined ? digest : values.digest,
      values.setAt === undefined ? now : values.setAt,
      now,
    );
};

describe("migration 90", () => {
  it("adds the empty goal table and leaves the earlier schema alone", () => {
    const before = migrated(89);
    const names = () =>
      before
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((table) => String(table.name));
    expect(names()).not.toContain("session_goals");
    applyMigrations(before, 90, now);
    expect(names()).toContain("session_goals");
    expect(
      before.prepare("SELECT count(*) AS n FROM session_goals").get(),
    ).toEqual({ n: 0 });
  });

  it("keeps one goal row per Session and refuses a Session that does not exist", () => {
    const database = migrated(90);
    expect(() => {
      insertGoal(database);
    }).toThrow(/FOREIGN KEY/u);
    insertSession(database, "session_a");
    insertGoal(database);
    expect(() => {
      insertGoal(database, { revision: 2 });
    }).toThrow(/UNIQUE|PRIMARY/u);
  });

  it("holds a cleared goal as a row with no text, digest or time, and never half of one", () => {
    const database = migrated(90);
    insertSession(database, "session_a");
    insertGoal(database, { digest: sqlNull, setAt: sqlNull, text: sqlNull });
    expect(
      database.prepare("SELECT revision, text FROM session_goals").get(),
    ).toEqual({ revision: 1, text: sqlNull });
    insertSession(database, "session_b");
    expect(() => {
      insertGoal(database, { digest: sqlNull, sessionId: "session_b" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertGoal(database, { sessionId: "session_b", setAt: sqlNull });
    }).toThrow(/CHECK/u);
  });

  it("refuses a revision below one, an empty or oversized text and a malformed digest", () => {
    const database = migrated(90);
    insertSession(database, "session_a");
    expect(() => {
      insertGoal(database, { revision: 0 });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertGoal(database, { text: "" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertGoal(database, { text: "x".repeat(131_073) });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertGoal(database, { digest: "sha256:XYZ" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertGoal(database, { text: "x".repeat(131_072) });
    }).not.toThrow();
  });
});
