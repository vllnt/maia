import { DatabaseSync } from "node:sqlite";

import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 130;
const sqlNull = Option.getOrNull(Option.none());
const now = "2026-12-04T10:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

/** Rows a Node that predates the index already holds; the foreign keys are off, as in the other migration tests. */
const seed = (database: DatabaseSync): void => {
  database.exec("PRAGMA foreign_keys = OFF");
  const insertSession = database.prepare(
    `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile,
       state, revision, created_at, updated_at, title)
     VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'idle', 1, ?, ?, ?)`,
  );
  insertSession.run("session_titled", now, now, "Deploy the node");
  insertSession.run("session_untitled", now, now, sqlNull);
  const insertTurn = database.prepare(
    `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
       runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
  );
  insertTurn.run(
    "turn_done",
    "session_untitled",
    "command_done",
    "completed",
    "please run the staging rollout",
    "runtime_done",
    "The rollout finished.",
    now,
    now,
  );
  insertTurn.run(
    "turn_queued",
    "session_untitled",
    "command_queued",
    "queued",
    "then archive the logs",
    sqlNull,
    sqlNull,
    now,
    now,
  );
};

const titleHits = (database: DatabaseSync, word: string) =>
  database
    .prepare(
      `SELECT sessions.session_id AS id FROM session_title_index
         JOIN sessions ON sessions.sequence = session_title_index.rowid
        WHERE session_title_index MATCH ? ORDER BY sessions.sequence`,
    )
    .all(word);

const turnHits = (database: DatabaseSync, word: string) =>
  database
    .prepare(
      `SELECT session_turns.turn_id AS id FROM session_turn_index
         JOIN session_turns ON session_turns.sequence = session_turn_index.rowid
        WHERE session_turn_index MATCH ? ORDER BY session_turns.sequence`,
    )
    .all(word);

describe(`migration v${String(VERSION)}`, () => {
  it("indexes the titles and turns a Node already holds, so a search finds them", () => {
    const database = openAt(VERSION - 1);
    seed(database);
    applyMigrations(database, VERSION, now);
    expect(titleHits(database, "deploy")).toEqual([{ id: "session_titled" }]);
    expect(turnHits(database, "staging")).toEqual([{ id: "turn_done" }]);
    expect(turnHits(database, "finished")).toEqual([{ id: "turn_done" }]);
    expect(turnHits(database, "logs")).toEqual([{ id: "turn_queued" }]);
    database.exec(
      "INSERT INTO session_title_index(session_title_index, rank) VALUES('integrity-check', 1)",
    );
    database.exec(
      "INSERT INTO session_turn_index(session_turn_index, rank) VALUES('integrity-check', 1)",
    );
  });

  it("keeps the index in step with each insert, update and delete after it", () => {
    const database = openAt(VERSION);
    seed(database);
    expect(titleHits(database, "deploy")).toEqual([{ id: "session_titled" }]);
    database.exec(
      "UPDATE sessions SET title = 'Ship the docs' WHERE session_id = 'session_titled'",
    );
    expect(titleHits(database, "deploy")).toEqual([]);
    expect(titleHits(database, "docs")).toEqual([{ id: "session_titled" }]);
    database.exec(
      "UPDATE sessions SET title = 'Named later' WHERE session_id = 'session_untitled'",
    );
    expect(titleHits(database, "later")).toEqual([{ id: "session_untitled" }]);
    database.exec(
      "UPDATE session_turns SET input_text = 'run production', sequence = -sequence WHERE turn_id = 'turn_done'",
    );
    expect(turnHits(database, "staging")).toEqual([]);
    expect(turnHits(database, "production")).toEqual([{ id: "turn_done" }]);
    database.exec("DELETE FROM session_turns WHERE turn_id = 'turn_done'");
    expect(turnHits(database, "production")).toEqual([]);
    expect(turnHits(database, "finished")).toEqual([]);
    database.exec("DELETE FROM sessions WHERE session_id = 'session_titled'");
    expect(titleHits(database, "docs")).toEqual([]);
    database.exec(
      "INSERT INTO session_title_index(session_title_index, rank) VALUES('integrity-check', 1)",
    );
    database.exec(
      "INSERT INTO session_turn_index(session_turn_index, rank) VALUES('integrity-check', 1)",
    );
  });
});
