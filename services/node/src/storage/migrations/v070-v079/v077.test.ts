import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { insertSession } from "../../../testing/port-lease-database.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../schema/index.js";

const now = "2026-11-01T10:00:00.000Z";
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

const turn = (database: DatabaseSync, sessionId: string, state: string) => {
  database
    .prepare(
      `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest, result_json, event_cursor, created_at, actor_id, target_type, target_id)
       VALUES (?, ?, 'test.command', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
    )
    .run(`command_${sessionId}`, `receipt_${sessionId}`, now, sessionId);
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text, runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'input', NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      `turn_${sessionId}`,
      sessionId,
      `command_${sessionId}`,
      state,
      state === "queued" ? "" : "runtime_turn",
      state === "completed" ? "output" : "",
      now,
      now,
    );
};

const checkpoints = (database: DatabaseSync): readonly string[] =>
  database
    .prepare(
      "SELECT session_id AS id, activity, activity_approval_id AS approval FROM sessions ORDER BY session_id",
    )
    .all()
    .map(
      (row) =>
        `${String(row.id)}=${String(row.activity)}${row.approval === null ? "" : `:${String(row.approval)}`}`,
    );

describe("migration 77", () => {
  it("gives each existing Session its live activity and writes no event", () => {
    const database = openAt(76);
    seed(database, "s_failed", "failed");
    seed(database, "s_stopped_waits", "stopped");
    approve(database, ["a_ignored", "s_stopped_waits", "command", FAR, now]);
    seed(database, "s_waiting", "running");
    approve(database, [
      "a_late",
      "s_waiting",
      "command",
      FAR,
      "2026-11-01T10:00:02.000Z",
    ]);
    approve(database, [
      "a_front",
      "s_waiting",
      "tool",
      FAR,
      "2026-11-01T10:00:01.000Z",
    ]);
    approve(database, [
      "a_question",
      "s_waiting",
      "question",
      FAR,
      "2026-11-01T09:00:00.000Z",
    ]);
    approve(database, [
      "a_expired",
      "s_waiting",
      "command",
      PAST,
      "2026-11-01T08:00:00.000Z",
    ]);
    seed(database, "s_working", "running");
    turn(database, "s_working", "queued");
    seed(database, "s_idle", "idle");
    turn(database, "s_idle", "completed");
    const events = database
      .prepare("SELECT count(*) AS n FROM domain_events")
      .get()?.n;

    applyMigrations(database, LATEST_SCHEMA_VERSION, now);

    expect(checkpoints(database)).toEqual([
      "s_failed=stopped",
      "s_idle=idle",
      "s_stopped_waits=stopped",
      "s_waiting=waiting_approval:a_front",
      "s_working=working",
    ]);
    expect(
      database.prepare("SELECT count(*) AS n FROM domain_events").get()?.n,
    ).toBe(events);
  });

  it("rejects an activity outside the four values", () => {
    const database = openAt(LATEST_SCHEMA_VERSION);
    seed(database, "s_one", "idle");
    expect(() => {
      database.exec("UPDATE sessions SET activity = 'busy'");
    }).toThrow();
  });

  it("judges expiry by the migration's timestamp, not the wall clock", () => {
    const database = openAt(76);
    seed(database, "s_a", "running");
    approve(database, [
      "a_open",
      "s_a",
      "command",
      "2026-11-01T11:00:00.000Z",
      now,
    ]);
    seed(database, "s_b", "running");
    approve(database, [
      "a_closed",
      "s_b",
      "command",
      "2026-11-01T09:30:00.000Z",
      "2026-11-01T09:00:00.000Z",
    ]);

    applyMigrations(database, LATEST_SCHEMA_VERSION, now);

    expect(checkpoints(database)).toEqual([
      "s_a=waiting_approval:a_open",
      "s_b=idle",
    ]);
  });
});
