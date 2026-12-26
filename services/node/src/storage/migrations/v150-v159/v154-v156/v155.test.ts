import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  storageCompatibilityOf,
} from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 155;
const at = "2026-12-10T09:00:00.000Z";
const ended = "2026-12-10T11:00:00.000Z";
const digest = "a".repeat(64);
/** SQLite's NULL as `node:sqlite` reads it. */
const nil: null = JSON.parse("null");
const claimant = JSON.stringify({
  agent: "worker",
  kind: "session",
  sessionId: "session_01",
  via: { id: "actor_local_user", kind: "person" },
});

/** A Node at schema 154 with a Workspace, a running Session and three board task threads. */
const atPrevious = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:");
  configureDatabase(database);
  applyMigrations(database, 34, at);
  database.exec(`
    INSERT INTO projects(project_id,name,revision,created_at,updated_at) VALUES ('project_01','P',1,'${at}','${at}');
    INSERT INTO workspaces(workspace_id,project_id,name,kind,state,revision,created_at,updated_at)
      VALUES ('workspace_01','project_01','P','local-main','ready',1,'${at}','${at}');`);
  applyMigrations(database, VERSION - 1, at);
  database.exec(`
    INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
      VALUES ('session_01', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, '${at}', '${at}');
    INSERT INTO boards(board_id, workspace_id, created_at) VALUES ('board_01', 'workspace_01', '${at}');
    INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES
      ('task_01', 'board_01', 'dev', '${at}'),
      ('task_02', 'board_01', 'dev', '${at}'),
      ('task_03', 'board_01', 'dev', '${at}');`);
  return database;
};

const insertTask = (
  database: DatabaseSync,
  id: string,
  columns: Readonly<Record<string, number | string>>,
): void => {
  const names = Object.keys(columns).map((key) =>
    key.replaceAll(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
  );
  database
    .prepare(
      `INSERT INTO board_tasks(thread_id, ${names.join(", ")}, created_at, updated_at)
       VALUES (?, ${names.map(() => "?").join(", ")}, ?, ?)`,
    )
    .run(id, ...Object.values(columns), at, at);
};

/** A lease claim's columns, camelCase here and snake_case in the table. */
const LEASE_CLAIM = {
  claimant,
  claimantSessionEnded: 0,
  claimantSessionId: "session_01",
  claimedAt: at,
  claimTokenDigest: digest,
  leaseExpiresAt: at,
  revision: 2,
  state: "claimed",
};

const migrated = (): DatabaseSync => {
  const database = atPrevious();
  insertTask(database, "task_01", LEASE_CLAIM);
  insertTask(database, "task_02", {
    assignee: "reviewer",
    revision: 1,
    state: "waiting",
  });
  insertTask(database, "task_03", { revision: 3, state: "completed" });
  database.exec(
    "INSERT INTO board_task_needs(task_id, needed_task_id, position) VALUES ('task_02', 'task_03', 0)",
  );
  expect(storageCompatibilityOf(database)).toEqual({
    schemaVersion: VERSION - 1,
    verdict: "migrates",
  });
  applyMigrations(database, VERSION, at);
  return database;
};

const names = (database: DatabaseSync, type: string): readonly string[] =>
  database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = ? AND name LIKE 'board_task%' ORDER BY name",
    )
    .all(type)
    .map((row) => String(row.name));

describe(`migration ${String(VERSION)} board task model`, () => {
  it("keeps every task, need and claim, reads them normal priority with no person, and remakes the triggers", () => {
    using database = migrated();
    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION,
      verdict: "migrates",
    });
    expect(
      database
        .prepare(
          `SELECT thread_id AS id, state, revision, assignee, person_assignee AS person,
             priority, lease_expires_at AS lease FROM board_tasks ORDER BY thread_id`,
        )
        .all(),
    ).toEqual([
      {
        assignee: nil,
        id: "task_01",
        lease: at,
        person: nil,
        priority: "normal",
        revision: 2,
        state: "claimed",
      },
      {
        assignee: "reviewer",
        id: "task_02",
        lease: nil,
        person: nil,
        priority: "normal",
        revision: 1,
        state: "waiting",
      },
      {
        assignee: nil,
        id: "task_03",
        lease: nil,
        person: nil,
        priority: "normal",
        revision: 3,
        state: "completed",
      },
    ]);
    expect(
      database
        .prepare(
          "SELECT task_id AS id, needed_task_id AS needed FROM board_task_needs",
        )
        .all(),
    ).toEqual([{ id: "task_02", needed: "task_03" }]);
    expect(names(database, "trigger")).toEqual([
      "board_task_activity_no_delete",
      "board_task_activity_no_update",
      "board_task_needs_one_board",
      "board_task_needs_one_board_update",
      "board_tasks_not_ledger",
      "board_tasks_session_deleted",
      "board_tasks_session_ended",
    ]);
    expect(names(database, "index")).toEqual(
      expect.arrayContaining([
        "board_task_activity_by_task",
        "board_task_needs_needed",
        "board_tasks_claimant_session",
      ]),
    );
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(() => {
      database.exec("DELETE FROM board_tasks WHERE thread_id = 'task_03'");
    }).toThrow(/FOREIGN KEY/u);
  });

  it("still ends a lease claim when its Session stops, and records a claim with no lease ending", () => {
    using database = migrated();
    database.exec(`
      INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime, profile, state, revision, created_at, updated_at)
        VALUES ('session_02', 'workspace_01', 1, 'pi', 'pi-rpc', 'running', 1, '${at}', '${at}');
      INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES ('task_04', 'board_01', 'dev', '${at}');`);
    const { leaseExpiresAt: _lease, ...sessionClaim } = LEASE_CLAIM;
    insertTask(database, "task_04", {
      ...sessionClaim,
      claimantSessionId: "session_02",
      state: "in_review",
    });
    database
      .prepare(
        "UPDATE sessions SET state = 'stopped', revision = 2, updated_at = ? WHERE session_id IN ('session_01', 'session_02')",
      )
      .run(ended);
    expect(
      database
        .prepare(
          "SELECT thread_id AS id, claimant_session_ended AS ended FROM board_tasks WHERE claimant IS NOT NULL ORDER BY thread_id",
        )
        .all(),
    ).toEqual([
      { ended: 1, id: "task_01" },
      { ended: 1, id: "task_04" },
    ]);
    expect(
      database
        .prepare(
          "SELECT task_id AS id, revision, origin, kind, command_id AS commandId, at FROM board_task_activity",
        )
        .all(),
    ).toEqual([
      {
        at: ended,
        commandId: "session-ended:session_02",
        id: "task_04",
        kind: "session.ended",
        origin: "node",
        revision: 2,
      },
    ]);
  });

  it("refuses a claim that names neither a lease nor a Session, a claim on an unheld state, and two assignees", () => {
    using database = migrated();
    database.exec(
      "INSERT INTO board_threads(thread_id, board_id, path, created_at) VALUES ('task_09', 'board_01', 'dev', '2026-12-10T09:00:00.000Z')",
    );
    const {
      claimantSessionEnded: _ended,
      claimantSessionId: _session,
      leaseExpiresAt: _lease,
      ...unbound
    } = LEASE_CLAIM;
    const refused: readonly Readonly<Record<string, number | string>>[] = [
      unbound,
      { ...LEASE_CLAIM, state: "triage" },
      {
        assignee: "reviewer",
        personAssignee: "actor_01",
        revision: 1,
        state: "ready",
      },
      { priority: "none", revision: 1, state: "ready" },
      { revision: 1, state: "review" },
    ];
    refused.forEach((columns) => {
      expect(() => {
        insertTask(database, "task_09", columns);
      }).toThrow(/CHECK constraint failed/u);
    });
    insertTask(database, "task_09", { revision: 1, state: "triage" });
    expect(
      database
        .prepare(
          "SELECT state, priority FROM board_tasks WHERE thread_id = 'task_09'",
        )
        .get(),
    ).toEqual({ priority: "normal", state: "triage" });
  });

  it("keeps activity append-only and its actor one of the four kinds", () => {
    using database = migrated();
    const insert = (actor: string) =>
      database
        .prepare(
          `INSERT INTO board_task_activity(task_id, revision, actor, origin, kind, command_id, at)
           VALUES ('task_01', 2, ?, 'sync', 'updated', 'command_01', ?)`,
        )
        .run(actor, at);
    insert(
      JSON.stringify({ kind: "external", login: "octo", provider: "github" }),
    );
    expect(() => insert(JSON.stringify({ id: "x", kind: "robot" }))).toThrow(
      /CHECK constraint failed/u,
    );
    expect(() => {
      database.exec("UPDATE board_task_activity SET kind = 'created'");
    }).toThrow(/append-only/u);
    expect(() => {
      database.exec("DELETE FROM board_task_activity");
    }).toThrow(/append-only/u);
  });
});
