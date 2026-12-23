import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

describe("migration 147 turn resumes", () => {
  it("adds an empty resume text to existing turns and bounds a new one", () => {
    const database = new DatabaseSync(":memory:");
    configureDatabase(database);
    const now = "2026-12-07T12:00:00.000Z";
    applyMigrations(database, 146, now);
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state,
         input_text, revision, session_revision, created_at, updated_at)
         VALUES ('turn_x', 'session_x', 'command_x', 'queued', 'Go on.', 1, 1, ?, ?)`,
      )
      .run(now, now);
    applyMigrations(database, 147, now);
    expect(
      database.prepare("SELECT resume_text AS text FROM session_turns").get()
        ?.text,
    ).toBeNull();
    database.exec("UPDATE session_turns SET resume_text = 'Continue.'");
    expect(() => {
      database.exec("UPDATE session_turns SET resume_text = ''");
    }).toThrow(/CHECK constraint/u);
    expect(() => {
      database.exec(
        `UPDATE session_turns SET resume_text = '${"x".repeat(16_385)}'`,
      );
    }).toThrow(/CHECK constraint/u);
    database
      .prepare(
        "INSERT INTO session_turn_resumes(turn_id, session_id, resumed_at) VALUES ('turn_x', 'session_x', ?)",
      )
      .run(now);
    expect(() => {
      database
        .prepare(
          "INSERT INTO session_turn_resumes(turn_id, session_id, resumed_at) VALUES ('turn_x', 'session_x', ?)",
        )
        .run(now);
    }).toThrow(/UNIQUE constraint/u);
    database.close();
  });
});
