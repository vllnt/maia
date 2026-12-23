import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { applyMigrations, configureDatabase } from "../../../schema/index.js";

const at = "2026-11-23T09:00:00.000Z";
const digest = "a".repeat(64);
const claimant = JSON.stringify({ id: "actor_local_user", kind: "person" });

/** A Node at schema 96 with one Workspace, its board and one task thread. */
const atNinetySix = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  database.exec(`
    INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES ('project_01','P',1,'${at}','${at}');
    INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at)
      VALUES ('workspace_01','project_01','P','local-main','ready',1,'${at}','${at}');`);
  applyMigrations(database, 96, at);
  database.exec(`
    INSERT INTO boards(board_id, workspace_id, created_at) VALUES ('board_01', 'workspace_01', '${at}');
    INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES ('task_01', 'board_01', 'dev', '${at}');`);
  return database;
};

const tables = (database: DatabaseSync): readonly string[] =>
  database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((table) => String(table.name));

/** The columns a test sets, by their camelCase names; a column left out stays NULL. */
const COLUMNS = [
  ["claimant", "claimant"],
  ["claimantSessionId", "claimant_session_id"],
  ["claimantSessionEnded", "claimant_session_ended"],
  ["claimedAt", "claimed_at"],
  ["claimTokenDigest", "claim_token_digest"],
  ["leaseExpiresAt", "lease_expires_at"],
  ["outcome", "outcome"],
  ["revision", "revision"],
  ["state", "state"],
] as const;

type TaskValues = Partial<Record<(typeof COLUMNS)[number][0], number | string>>;

const insertTask = (
  database: DatabaseSync,
  values: TaskValues,
  threadId = "task_01",
): void => {
  const row: TaskValues = { revision: 1, state: "ready", ...values };
  const set = COLUMNS.flatMap(([key, column]) => {
    const value = row[key];
    return value === undefined ? [] : [{ column, value }];
  });
  database
    .prepare(
      `INSERT INTO board_tasks(thread_id, ${set.map(({ column }) => column).join(", ")}, created_at, updated_at)
       VALUES (?, ${set.map(() => "?").join(", ")}, ?, ?)`,
    )
    .run(threadId, ...set.map(({ value }) => value), at, at);
};

/** Every claim column of a claimed task, so a test can drop one. */
const claimed = {
  claimant,
  claimedAt: at,
  claimTokenDigest: digest,
  leaseExpiresAt: at,
  state: "claimed",
};

const without = (key: keyof typeof claimed): TaskValues => ({
  ...claimed,
  [key]: undefined,
});

describe("migration 97", () => {
  it("adds the empty task table and leaves the board threads alone", () => {
    const database = atNinetySix();
    expect(tables(database)).not.toContain("board_tasks");
    applyMigrations(database, 97, at);
    expect(tables(database)).toContain("board_tasks");
    expect(
      database.prepare("SELECT count(*) AS n FROM board_tasks").get(),
    ).toEqual({ n: 0 });
    expect(
      database.prepare("SELECT thread_id AS id FROM board_threads").all(),
    ).toEqual([{ id: "task_01" }]);
  });

  it("stores a claim exactly when the task is claimed, all of it together", () => {
    const database = atNinetySix();
    applyMigrations(database, 97, at);
    expect(() => {
      insertTask(database, { state: "claimed" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertTask(database, { ...claimed, state: "ready" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertTask(database, without("leaseExpiresAt"));
    }).toThrow(/CHECK/u);
    expect(() => {
      insertTask(database, { ...claimed, claimTokenDigest: "not-a-digest" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertTask(database, { ...claimed, claimantSessionId: "session_01" });
    }).toThrow(/CHECK/u);
    expect(() => {
      insertTask(database, { outcome: "done" });
    }).toThrow(/CHECK/u);
    insertTask(database, {
      ...claimed,
      claimantSessionEnded: 0,
      claimantSessionId: "session_01",
    });
    expect(
      database
        .prepare(
          "SELECT thread_id AS id FROM board_tasks WHERE claimant_session_id = 'session_01'",
        )
        .all(),
    ).toEqual([{ id: "task_01" }]);
  });

  it("ends a Session's claims when the Session stops, fails or is deleted, and only then", () => {
    const database = atNinetySix();
    applyMigrations(database, 97, at);
    const sessions = ["session_01", "session_02", "session_03", "session_04"];
    sessions.forEach((sessionId, index) => {
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
           VALUES (?, 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, ?, ?)`,
        )
        .run(sessionId, at, at);
      const threadId = `task_0${String(index + 2)}`;
      database
        .prepare(
          "INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES (?, 'board_01', 'dev', ?)",
        )
        .run(threadId, at);
      insertTask(
        database,
        { ...claimed, claimantSessionEnded: 0, claimantSessionId: sessionId },
        threadId,
      );
    });
    database.exec(`
      UPDATE sessions SET state = 'stopped' WHERE session_id = 'session_01';
      UPDATE sessions SET state = 'failed' WHERE session_id = 'session_02';
      DELETE FROM sessions WHERE session_id = 'session_03';
      UPDATE sessions SET state = 'recovering' WHERE session_id = 'session_04';`);
    expect(
      database
        .prepare(
          "SELECT claimant_session_id AS id, claimant_session_ended AS ended FROM board_tasks ORDER BY thread_id",
        )
        .all(),
    ).toEqual([
      { ended: 1, id: "session_01" },
      { ended: 1, id: "session_02" },
      { ended: 1, id: "session_03" },
      { ended: 0, id: "session_04" },
    ]);
  });

  it("refuses a task row for a Run ledger thread", () => {
    const database = atNinetySix();
    applyMigrations(database, 97, at);
    database.exec(`
      INSERT INTO run_ledgers(run_id, workspace_id, task_count, created_at)
        VALUES ('run_01', 'workspace_01', 1, '${at}');
      INSERT INTO run_ledger_tasks(task_id, run_id, client_key, objective, revision, created_at, updated_at)
        VALUES ('task_ledger', 'run_01', 'a', 'Plan.', 1, '${at}', '${at}');`);
    expect(() => {
      insertTask(database, {}, "task_ledger");
    }).toThrow(/Run ledger/u);
  });
});
