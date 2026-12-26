import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { seedInteractionFixtureDatabase } from "../../../../testing/storage/index.js";

const at = "2026-10-02T12:00:00.000Z";

let database: DatabaseSync;

const run = (sql: string, ...values: readonly (number | string)[]) =>
  database.prepare(sql).run(...values);

const insertTurn = (turnId: string, sessionId: string, sequence: number) =>
  run(
    `INSERT INTO session_turns(
       sequence, turn_id, session_id, command_id, state, input_text, revision,
       session_revision, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'queued', 'Brief.', 1, 2, ?, ?)`,
    sequence,
    turnId,
    sessionId,
    `command_${turnId}`,
    at,
    at,
  );

const insertDispatch = (dispatch: {
  readonly id: string;
  readonly ordinal: number;
  readonly sessionId: string;
  readonly taskId?: string;
  readonly turnId: string;
}) =>
  run(
    `INSERT INTO run_ledger_dispatches(
       dispatch_id, run_id, task_id, ordinal, session_id, turn_id, state,
       created_at, updated_at
     ) VALUES (?, 'run_01', ?, ?, ?, ?, 'active', ?, ?)`,
    dispatch.id,
    dispatch.taskId ?? "task_a",
    dispatch.ordinal,
    dispatch.sessionId,
    dispatch.turnId,
    at,
    at,
  );

const settle = (
  dispatchId: string,
  state: "failed" | "succeeded",
  settledTurnId: string,
) =>
  run(
    `UPDATE run_ledger_dispatches
     SET state = ?, settled_turn_id = ?, evidence = 'Evidence.'
     WHERE dispatch_id = ?`,
    state,
    settledTurnId,
    dispatchId,
  );

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  seedInteractionFixtureDatabase(database);
  run(
    `INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
     VALUES ('run_01', 'workspace_01', 2, ?)`,
    at,
  );
  ["task_a", "task_b"].forEach((taskId) => {
    run(
      `INSERT INTO run_ledger_tasks(
         task_id, run_id, client_key, objective, revision, created_at, updated_at
       ) VALUES (?, 'run_01', ?, 'Do it.', 1, ?, ?)`,
      taskId,
      taskId,
      at,
      at,
    );
  });
  // The turns' command receipts are outside what this migration owns.
  database.exec("PRAGMA foreign_keys = OFF");
  insertTurn("turn_1", "session_01", 1);
  insertTurn("turn_2", "session_01", 2);
  insertTurn("turn_3", "session_02", 3);
  insertTurn("turn_4", "session_03", 4);
  database.exec("PRAGMA foreign_keys = ON");
});

afterEach(() => {
  database.close();
});

describe("migration 46: the Run ledger", () => {
  it("admits a first dispatch on its own Session's turn in the Run's Workspace", () => {
    expect(() => {
      insertDispatch({
        id: "dispatch_01",
        ordinal: 1,
        sessionId: "session_01",
        turnId: "turn_1",
      });
    }).not.toThrow();
  });

  it("rejects a foreign turn, a foreign Workspace, a skipped ordinal and a second open dispatch", () => {
    [
      {
        id: "dispatch_x1",
        ordinal: 1,
        sessionId: "session_01",
        turnId: "turn_3",
      },
      {
        id: "dispatch_x2",
        ordinal: 1,
        sessionId: "session_03",
        turnId: "turn_4",
      },
      {
        id: "dispatch_x3",
        ordinal: 2,
        sessionId: "session_01",
        turnId: "turn_1",
      },
    ].forEach((dispatch) => {
      expect(() => insertDispatch(dispatch)).toThrow(
        /dispatch admission failed/u,
      );
    });
    insertDispatch({
      id: "dispatch_01",
      ordinal: 1,
      sessionId: "session_01",
      turnId: "turn_1",
    });
    expect(() =>
      insertDispatch({
        id: "dispatch_02",
        ordinal: 2,
        sessionId: "session_02",
        turnId: "turn_3",
      }),
    ).toThrow(/dispatch admission failed/u);
    expect(() =>
      insertDispatch({
        id: "dispatch_03",
        ordinal: 1,
        sessionId: "session_01",
        taskId: "task_b",
        turnId: "turn_2",
      }),
    ).toThrow(/UNIQUE/u);
  });

  it("settles once, on the dispatch Session's own later turn, and keeps evidence", () => {
    insertDispatch({
      id: "dispatch_01",
      ordinal: 1,
      sessionId: "session_01",
      turnId: "turn_2",
    });
    expect(() => settle("dispatch_01", "failed", "turn_1")).toThrow(
      /settles once/u,
    );
    expect(() => settle("dispatch_01", "failed", "turn_3")).toThrow(
      /settles once/u,
    );
    settle("dispatch_01", "failed", "turn_2");
    expect(() => settle("dispatch_01", "succeeded", "turn_2")).toThrow(
      /settles once/u,
    );
    expect(() =>
      run(
        "DELETE FROM run_ledger_dispatches WHERE dispatch_id = 'dispatch_01'",
      ),
    ).toThrow(/evidence/u);
    expect(() => run("DELETE FROM run_ledger_tasks")).toThrow(/evidence/u);
    expect(() =>
      run("UPDATE run_ledgers SET task_count = 3 WHERE run_id = 'run_01'"),
    ).toThrow(/immutable/u);
    expect(() =>
      run(
        `INSERT INTO run_ledger_dispatches(
           dispatch_id, run_id, task_id, ordinal, session_id, turn_id, state,
           created_at, updated_at
         ) VALUES ('dispatch_04', 'run_01', 'task_a', 4, 'session_01', 'turn_1', 'active', ?, ?)`,
        at,
        at,
      ),
    ).toThrow();
  });
});
