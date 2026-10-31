import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { createSession } from "./create.js";
import {
  listSessions,
  sessionCreateRequestDigest,
  showSession,
} from "./record/index.js";

const actorId = "actor_local_user";

describe("session creation", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  it("stores the start directory and keeps it in the command digest", () => {
    const base = {
      commandId: "command_session_cwd",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(sessionCreateRequestDigest({ ...base, cwd: "a" })).not.toBe(
      sessionCreateRequestDigest({ ...base, cwd: "b" }),
    );
    expect(sessionCreateRequestDigest({ ...base, cwd: "a" })).not.toBe(
      sessionCreateRequestDigest(base),
    );
  });

  it("atomically creates, replays, lists, and shows an idle session", () => {
    const parameters = {
      commandId: "command_session_01",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };

    const created = createSession(database, input, sessionTestRecordedAt);
    database
      .prepare("UPDATE workspaces SET state = 'failed', revision = 3")
      .run();
    const duplicate = createSession(database, input, sessionTestRecordedAt);

    expect(created).toMatchObject({
      delivery: "new",
      method: "session.create",
      session: {
        projectId: "project_01",
        revision: "1",
        state: "idle",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
    });
    expect(duplicate).toEqual({ ...created, delivery: "duplicate" });
    expect(
      listSessions(database, {
        afterCursor: "0",
        limit: 10,
        projectId: "project_01",
      }).items,
    ).toEqual([created.session]);
    expect(showSession(database, created.session.id).session).toEqual(
      created.session,
    );
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 1 });
    expect(
      database
        .prepare(
          "SELECT session_id AS sessionId, workspace_id AS workspaceId FROM session_mailboxes",
        )
        .get(),
    ).toEqual({
      sessionId: created.session.id,
      workspaceId: created.session.workspaceId,
    });
  });

  it("persists the fixed Pi compatibility identity", () => {
    const parameters = {
      commandId: "command_session_pi_rpc",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const created = createSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );

    expect(created.session).toMatchObject({ state: "idle" });
    expect(
      database
        .prepare("SELECT runtime, profile FROM sessions WHERE session_id = ?")
        .get(created.session.id),
    ).toEqual({ profile: "pi-rpc", runtime: "pi" });
    expect(showSession(database, created.session.id).session).toEqual(
      created.session,
    );
  });

  it("rejects command reuse for different input without adding a session", () => {
    seedSessionTestWorkspace(database, {
      projectId: "project_01",
      revision: 1n,
      workspaceId: "workspace_02",
    });
    const commandId = "command_session_conflict";
    const first = {
      commandId,
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const second = { ...first, workspaceId: "workspace_02" };
    createSession(
      database,
      {
        actorId,
        parameters: first,
        requestDigest: sessionCreateRequestDigest(first),
      },
      sessionTestRecordedAt,
    );

    expect(() =>
      createSession(
        database,
        {
          actorId,
          parameters: second,
          requestDigest: sessionCreateRequestDigest(second),
        },
        sessionTestRecordedAt,
      ),
    ).toThrow(NodeRuntimeError);
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 1 });
  });

  it("rolls back the projection, revision, event, and receipt together", () => {
    const parameters = {
      commandId: "command_session_rollback",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };
    database.exec(`CREATE TRIGGER reject_session_event
      BEFORE INSERT ON domain_events
      WHEN NEW.aggregate_type = 'session'
      BEGIN
        SELECT RAISE(ABORT, 'session event rejected by test');
      END`);

    expect(() =>
      createSession(database, input, sessionTestRecordedAt),
    ).toThrow();
    expect(
      [
        "sessions",
        "session_mailboxes",
        "aggregate_revisions",
        "domain_events",
        "command_receipts",
      ].map((table) =>
        database.prepare(`SELECT count(*) AS value FROM ${table}`).get(),
      ),
    ).toEqual([
      { value: 0 },
      { value: 0 },
      { value: 0 },
      { value: 0 },
      { value: 0 },
    ]);

    database.exec("DROP TRIGGER reject_session_event");
    expect(createSession(database, input, sessionTestRecordedAt)).toMatchObject(
      { delivery: "new", session: { state: "idle" } },
    );
  });
});
