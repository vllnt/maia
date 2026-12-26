import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { listSessionEvents } from "../index.js";
import {
  listSessions,
  sessionCreateRequestDigest,
  showSession,
} from "../record/index.js";

import { createSession } from "./create.js";

const actorId = "actor_local_user";

const grantedConnection = (
  database: DatabaseSync,
  name = "codex-work",
  options: Parameters<typeof seedTestConnection>[2] = {},
): string => {
  const connectionId = seedTestConnection(database, name, options);
  grantTestConnection(database, connectionId, {
    id: "project_01",
    kind: "project",
  });
  return connectionId;
};

describe("session creation", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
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
    expect(showSession(database, created.session.id).session).toMatchObject(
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

  it("leaves a Session sandboxed unless the caller opts in", () => {
    const connectionId = grantedConnection(database);
    const parameters = {
      commandId: "command_sandboxed",
      connectionId,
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

    expect(created.session).not.toHaveProperty("containment");
    expect(
      listSessions(database, { afterCursor: "0", limit: 10 }).items.map(
        (session) => session.containment,
      ),
    ).toEqual([undefined]);
  });

  it("records the opt-in and permission, and reports containment none everywhere", () => {
    const connectionId = grantedConnection(database, "codex-host", {
      systemDefault: true,
    });
    const parameters = {
      commandId: "command_host",
      connectionId,
      cwd: "/srv/checkout",
      expectedRevision: "0",
      hostAuthority: true,
      permission: "never",
      workspaceId: "workspace_01",
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };
    const created = createSession(database, input, sessionTestRecordedAt);
    const replay = createSession(database, input, sessionTestRecordedAt);
    const events = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 32,
      sessionId: created.session.id,
    }).items;

    expect(created.session.containment).toBe("none");
    expect(showSession(database, created.session.id).session.containment).toBe(
      "none",
    );
    expect(
      listSessions(database, { afterCursor: "0", limit: 10 }).items.map(
        (session) => session.containment,
      ),
    ).toEqual(["none"]);
    expect(replay).toEqual({ ...created, delivery: "duplicate" });
    expect(events.map((event) => event.eventType)).toContain("session.created");
    expect(JSON.stringify(events)).toContain('"containment":"none"');
    expect(JSON.stringify(events)).toContain(`"authorizedBy":"${actorId}"`);
    expect(JSON.stringify(events)).toContain('"permission":"never"');
    expect(JSON.stringify(events)).toContain('"cwd":"/srv/checkout"');
    const receipts = database
      .prepare("SELECT result_json AS resultJson FROM command_receipts")
      .all()
      .map((row) => String(row.resultJson));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toContain('"containment":"none"');
    expect(receipts[0]).toContain('"permission":"never"');
  });
});
