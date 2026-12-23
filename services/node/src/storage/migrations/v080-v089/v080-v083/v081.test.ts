import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { insertSession } from "../../../../testing/port-lease-database.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../schema/index.js";

const now = "2026-11-03T10:00:00.000Z";
const FAR = "2999-01-01T00:00:00.000Z";
const PAST = "2000-01-01T00:00:00.000Z";

const openAt = (version: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, version, now);
  return database;
};

const seed = (database: DatabaseSync, sessionId: string, state: string) => {
  insertSession(database, sessionId);
  database
    .prepare("UPDATE sessions SET state = ? WHERE session_id = ?")
    .run(state, sessionId);
};

const approve = (
  database: DatabaseSync,
  [id, sessionId, kind, expiresAt, createdAt]: readonly [
    string,
    string,
    string,
    string,
    string,
  ],
) => {
  database
    .prepare(
      `INSERT INTO session_approvals(approval_id, session_id, turn_id, kind, status, record_json, created_at, expires_at)
       VALUES (?, ?, 'turn_x', ?, 'pending', '{}', ?, ?)`,
    )
    .run(id, sessionId, kind, createdAt, expiresAt);
};

const turn = (
  database: DatabaseSync,
  [sessionId, state, ran, reason = "runtime_failed"]: readonly [
    string,
    string,
    boolean,
    string?,
  ],
) => {
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, 'test.command', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
    )
    .run(`command_${sessionId}`, `receipt_${sessionId}`, now, sessionId);
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text, runtime_turn_id, response_text, failure_reason, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'input', NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      `turn_${sessionId}`,
      sessionId,
      `command_${sessionId}`,
      state,
      ran ? "runtime_turn" : "",
      state === "completed" ? "output" : "",
      state === "failed" ? reason : "",
      now,
      now,
    );
};

const checkpoints = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      "SELECT session_id AS id, status, status_approval_id AS approval FROM sessions ORDER BY session_id",
    )
    .all()
    .map(
      (row) =>
        `${String(row.id)}=${String(row.status)}${row.approval === null ? "" : `:${String(row.approval)}`}`,
    );

describe("migration 81", () => {
  it("gives each existing Session its stored status and writes no event", () => {
    const database = openAt(80);
    seed(database, "s_ended", "stopped");
    seed(database, "s_failed", "failed");
    seed(database, "s_recovering", "recovering");
    seed(database, "s_asking", "running");
    approve(database, [
      "a_late",
      "s_asking",
      "command",
      FAR,
      "2026-11-03T10:00:02.000Z",
    ]);
    approve(database, [
      "a_ask",
      "s_asking",
      "question",
      FAR,
      "2026-11-03T10:00:01.000Z",
    ]);
    approve(database, [
      "a_gone",
      "s_asking",
      "command",
      PAST,
      "2026-11-03T08:00:00.000Z",
    ]);
    seed(database, "s_approval", "waiting-approval");
    approve(database, ["a_tool", "s_approval", "tool", FAR, now]);
    seed(database, "s_stopped_waits", "stopped");
    approve(database, ["a_ignored", "s_stopped_waits", "question", FAR, now]);
    seed(database, "s_working", "running");
    turn(database, ["s_working", "queued", false]);
    seed(database, "s_done", "idle");
    turn(database, ["s_done", "completed", true]);
    seed(database, "s_error", "idle");
    turn(database, ["s_error", "failed", true]);
    seed(database, "s_unran", "idle");
    turn(database, ["s_unran", "failed", false]);
    seed(database, "s_withdrawn", "idle");
    turn(database, ["s_withdrawn", "failed", false, "turn_rejected"]);
    seed(database, "s_interrupted", "idle");
    turn(database, ["s_interrupted", "interrupted", true]);
    seed(database, "s_new", "idle");
    const events = database
      .prepare("SELECT count(*) AS n FROM domain_events")
      .get()?.n;

    applyMigrations(database, LATEST_SCHEMA_VERSION, now);

    expect(checkpoints(database)).toEqual([
      "s_approval=approval:a_tool",
      "s_asking=question:a_ask",
      "s_done=done",
      "s_ended=ended",
      "s_error=error",
      "s_failed=error",
      "s_interrupted=idle",
      "s_new=idle",
      "s_recovering=starting",
      "s_stopped_waits=ended",
      "s_unran=error",
      "s_withdrawn=idle",
      "s_working=working",
    ]);
    expect(
      database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n,
    ).toBe(events);
    database.close();
  });
});
