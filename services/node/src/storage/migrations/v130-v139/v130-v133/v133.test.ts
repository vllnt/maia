import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 133;
const now = "2026-12-05T10:00:00.000Z";
const DIGEST = `sha256:${"a".repeat(64)}`;
const nil = JSON.parse("null") as null;

/** A store at `version`, foreign keys off so a row needs no Session. */
const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  database.exec("PRAGMA foreign_keys = OFF");
  return database;
};

const insertGoal = (
  database: DatabaseSync,
  sessionId: string,
  text: string | typeof nil,
) =>
  database
    .prepare(
      `INSERT INTO session_goals(session_id, revision, text, digest, set_at, updated_at, dod_json)
       VALUES (?, 3, ?, ?, ?, ?, ?)`,
    )
    .run(
      sessionId,
      text,
      text === nil ? nil : DIGEST,
      text === nil ? nil : now,
      now,
      text === nil
        ? "[]"
        : JSON.stringify([
            {
              done: { at: now, by: "actor_a", evidence: "ci" },
              line: 1,
              text: "Tests pass.",
            },
            { done: nil, line: 2, text: "Docs updated." },
          ]),
    );

describe(`migration ${String(VERSION)} goal versions`, () => {
  it("makes each goal version 1 and keeps it, its lines without their marks and no actor", () => {
    const database = openAt(VERSION - 1);
    insertGoal(database, "session_a", "Ship the slice.");
    insertGoal(database, "session_b", nil);
    applyMigrations(database, VERSION, now);
    expect(
      database
        .prepare(
          "SELECT session_id AS sessionId, version FROM session_goals ORDER BY session_id",
        )
        .all(),
    ).toEqual([
      { sessionId: "session_a", version: 1 },
      { sessionId: "session_b", version: 1 },
    ]);
    expect(
      database
        .prepare(
          `SELECT session_id AS sessionId, version, text, digest, dod_json AS dod,
             set_at AS setAt, set_by AS setBy FROM session_goal_versions`,
        )
        .all(),
    ).toEqual([
      {
        digest: DIGEST,
        dod: '[{"text":"Tests pass."},{"text":"Docs updated."}]',
        sessionId: "session_a",
        setAt: now,
        setBy: nil,
        text: "Ship the slice.",
        version: 1,
      },
    ]);
    database.close();
  });

  it("refuses a version below 1, a second row of one version and an empty actor", () => {
    const database = openAt(VERSION);
    const insert = (version: number, setBy: string | typeof nil) => () =>
      database
        .prepare(
          `INSERT INTO session_goal_versions(session_id, version, text, digest, dod_json, set_at, set_by)
           VALUES ('session_a', ?, 'Ship.', ?, '[]', ?, ?)`,
        )
        .run(version, DIGEST, now, setBy);
    expect(insert(0, "actor_a")).toThrow(/constraint failed/u);
    expect(insert(1, "")).toThrow(/constraint failed/u);
    insert(1, "actor_a")();
    expect(insert(1, "actor_a")).toThrow(/constraint failed/u);
    database.close();
  });
});
