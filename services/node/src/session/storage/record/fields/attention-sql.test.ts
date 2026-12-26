import type { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../../../testing/database/index.js";

import { lastTurnFailedSql } from "./attention-sql.js";

const recordedAt = "2026-12-05T00:00:00.000Z";

/** A running Session; foreign keys off, so a turn needs no command record. */
const runningSession = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(recordedAt);
  seedSessionTestProject(database, "project_attention", { recordedAt });
  database.exec(`
    PRAGMA foreign_keys = OFF;
    INSERT INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      'workspace_attention', 'project_attention', 'attention', 'local-main',
      'ready', 1, '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      'session_attention', 'workspace_attention', 1, 'pi', 'pi-rpc', 'running',
      1, '${recordedAt}', '${recordedAt}'
    );
  `);
  return database;
};

type Turn = {
  readonly failureReason?: string;
  readonly id: string;
  readonly ran: boolean;
  readonly state: "completed" | "failed";
};

const addTurn = (database: DatabaseSync, turn: Turn): void => {
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state,
         input_text, runtime_turn_id, response_text, failure_reason,
         revision, session_revision, created_at, updated_at)
       VALUES (?, 'session_attention', ?, ?, 'Go.', NULLIF(?, ''),
         NULLIF(?, ''), NULLIF(?, ''), 1, 1, ?, ?)`,
    )
    .run(
      turn.id,
      `command_${turn.id}`,
      turn.state,
      turn.ran ? `runtime_${turn.id}` : "",
      turn.state === "completed" ? "Done." : "",
      turn.failureReason ?? "",
      recordedAt,
      recordedAt,
    );
};

const lastTurnFailed = (database: DatabaseSync): boolean =>
  database
    .prepare(`SELECT ${lastTurnFailedSql("'session_attention'")} AS failed`)
    .get()?.failed === 1;

const removed: Turn = {
  failureReason: "turn_rejected",
  id: "turn_removed",
  ran: false,
  state: "failed",
};

describe("turn_failed attention (N2)", () => {
  it("raises nothing when the newest turn was removed from the queue after a turn that completed", () => {
    const database = runningSession();
    addTurn(database, { id: "turn_done", ran: true, state: "completed" });
    addTurn(database, removed);
    expect(lastTurnFailed(database)).toBe(false);
  });

  it("still raises for a failed turn that ran, and for a start the runtime refused, under a removed one", () => {
    const ranAndFailed = runningSession();
    addTurn(ranAndFailed, {
      failureReason: "runtime_failed",
      id: "turn_broke",
      ran: true,
      state: "failed",
    });
    addTurn(ranAndFailed, removed);
    const refused = runningSession();
    addTurn(refused, {
      failureReason: "runtime_failed",
      id: "turn_refused",
      ran: false,
      state: "failed",
    });
    addTurn(refused, removed);
    expect([lastTurnFailed(ranAndFailed), lastTurnFailed(refused)]).toEqual([
      true,
      true,
    ]);
  });
});
