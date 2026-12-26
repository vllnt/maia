import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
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

  it("lets a host-authority Session hold a manager slot, recording the role", () => {
    const connectionId = grantedConnection(database, "codex-host", {
      systemDefault: true,
    });
    const make = (commandId: string) => {
      const parameters = {
        commandId,
        connectionId,
        expectedRevision: "0",
        hostAuthority: true,
        labels: { owner: "ana" },
        role: "orchestrator",
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
    };
    const created = make("command_host_manager_1");
    expect(created.session).toMatchObject({
      containment: "none",
      title: "Project · ana",
    });
    expect(
      database
        .prepare("SELECT role FROM session_lineage WHERE session_id = ?")
        .get(created.session.id),
    ).toEqual({ role: "orchestrator" });
    expect(() => make("command_host_manager_2")).toThrow(
      expect.objectContaining({ code: "manager_exists" }),
    );
  });

  it("binds a host-authority Session to a system-default account, never a Maia-managed one", () => {
    grantedConnection(database, "a-managed");
    const systemDefault = grantedConnection(database, "z-system", {
      systemDefault: true,
    });
    const parameters = {
      commandId: "command_host_auto",
      executor: "codex-cli",
      expectedRevision: "0",
      hostAuthority: true,
      workspaceId: "workspace_01",
    } as const;
    expect(
      createSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      ).session.executor?.connectionId,
    ).toBe(systemDefault);
  });

  it("refuses a host-authority create with no system-default account, named or picked", () => {
    const managed = grantedConnection(database, "only-managed");
    const picked = {
      commandId: "command_host_none",
      executor: "codex-cli",
      expectedRevision: "0",
      hostAuthority: true,
      workspaceId: "workspace_01",
    } as const;
    const named = {
      commandId: "command_host_named",
      connectionId: managed,
      expectedRevision: "0",
      hostAuthority: true,
      workspaceId: "workspace_01",
    } as const;
    const attempt = (parameters: typeof named | typeof picked) => () =>
      createSession(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
    expect(attempt(picked)).toThrow(/No system-default codex-cli account/);
    expect(attempt(picked)).toThrow(/maia setup.*--root system-default/);
    expect(attempt(named)).toThrow(/bind a system-default account/);
  });

  it("does not replay a sandboxed create as a host-authority one", () => {
    const connectionId = grantedConnection(database, "codex-host", {
      systemDefault: true,
    });
    const sandboxed = {
      commandId: "command_reused",
      connectionId,
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const host = { ...sandboxed, hostAuthority: true } as const;
    createSession(
      database,
      {
        actorId,
        parameters: sandboxed,
        requestDigest: sessionCreateRequestDigest(sandboxed),
      },
      sessionTestRecordedAt,
    );

    expect(() =>
      createSession(
        database,
        {
          actorId,
          parameters: host,
          requestDigest: sessionCreateRequestDigest(host),
        },
        sessionTestRecordedAt,
      ),
    ).toThrow(NodeRuntimeError);
  });

  it("fails closed on a stored mode that is neither 0 nor 1", () => {
    const parameters = {
      commandId: "command_malformed",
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
    database.exec("DROP TRIGGER sessions_host_authority_immutable");
    database.exec("PRAGMA ignore_check_constraints = ON");
    database.exec("UPDATE sessions SET host_authority = 2");

    expect(() => showSession(database, created.session.id)).toThrow();
    expect(() =>
      listSessions(database, { afterCursor: "0", limit: 10 }),
    ).toThrow();
  });
});

describe("a Session created with its first goal", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  const goal = {
    dod: [{ run: "pnpm test", text: "Tests pass." }, { text: "Docs updated." }],
    text: "Ship the slice.",
  };

  const create = (
    parameters: Parameters<typeof sessionCreateRequestDigest>[0],
  ) =>
    createSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );

  const goalRow = (sessionId: string) =>
    database
      .prepare(
        "SELECT revision, version, text, dod_json AS dod FROM session_goals WHERE session_id = ?",
      )
      .get(sessionId);

  it("sets the goal, its checks and version 1 in the create, with the goal's own receipt", () => {
    const parameters = {
      commandId: "command_with_goal",
      connectionId: grantedConnection(database),
      expectedRevision: "0",
      goal,
      workspaceId: "workspace_01",
    } as const;
    const created = create(parameters);
    expect(goalRow(created.session.id)).toEqual({
      dod: JSON.stringify([
        {
          done: JSON.parse("null"),
          line: 1,
          run: "pnpm test",
          text: "Tests pass.",
        },
        { done: JSON.parse("null"), line: 2, text: "Docs updated." },
      ]),
      revision: 1,
      text: "Ship the slice.",
      version: 1,
    });
    expect(
      database
        .prepare(
          "SELECT method, actor_id AS actorId FROM command_receipts WHERE method = 'goal.set'",
        )
        .all(),
    ).toEqual([{ actorId, method: "goal.set" }]);
    expect(
      database
        .prepare(
          "SELECT version, set_by AS setBy FROM session_goal_versions WHERE session_id = ?",
        )
        .all(created.session.id),
    ).toEqual([{ setBy: actorId, version: 1 }]);
    expect(create(parameters).session.id).toBe(created.session.id);
    expect(
      database.prepare("SELECT count(*) AS value FROM session_goals").get(),
    ).toEqual({ value: 1 });
    expect(() =>
      create({ ...parameters, goal: { text: "Another goal." } }),
    ).toThrow(NodeRuntimeError);
  });

  it("creates a managed Pi Session with an initial goal", () => {
    const created = create({
      commandId: "command_pi_goal",
      expectedRevision: "0",
      goal,
      workspaceId: "workspace_01",
    });
    expect(created.session.executor).toBeUndefined();
    expect(
      database
        .prepare("SELECT text FROM session_goals WHERE session_id = ?")
        .get(created.session.id),
    ).toEqual({ text: goal.text });
  });

  it("counts the goal in the create's digest", () => {
    const base = {
      commandId: "command_goal_digest",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(sessionCreateRequestDigest({ ...base, goal })).not.toBe(
      sessionCreateRequestDigest(base),
    );
    expect(sessionCreateRequestDigest({ ...base, goal })).not.toBe(
      sessionCreateRequestDigest({ ...base, goal: { text: goal.text } }),
    );
  });
});
