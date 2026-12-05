import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { createSession } from "./create.js";
import { listSessionEvents } from "./events.js";
import {
  listSessions,
  sessionCreateRequestDigest,
  showSession,
} from "./record/index.js";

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

  const createLabeled = (
    target: DatabaseSync,
    commandId: string,
    labels?: Record<string, string>,
  ) => {
    const parameters = {
      commandId,
      expectedRevision: "0",
      workspaceId: "workspace_01",
      ...(labels === undefined ? {} : { labels }),
    } as const;
    return createSession(
      target,
      {
        actorId,
        parameters,
        requestDigest: sessionCreateRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
  };

  it("stores labels, lists them and keeps them in the command digest", () => {
    const base = {
      commandId: "command_session_labels",
      executor: "codex-cli",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    expect(
      sessionCreateRequestDigest({ ...base, labels: { owner: "ci-bot" } }),
    ).not.toBe(
      sessionCreateRequestDigest({ ...base, labels: { owner: "other-bot" } }),
    );
    expect(
      sessionCreateRequestDigest({
        ...base,
        labels: { lane: "a", owner: "ci-bot" },
      }),
    ).toBe(
      sessionCreateRequestDigest({
        ...base,
        labels: Object.fromEntries([
          ["owner", "ci-bot"],
          ["lane", "a"],
        ]),
      }),
    );
    const first = createLabeled(database, "command_label_1", {
      lane: "e1",
      owner: "ci-bot",
    });
    createLabeled(database, "command_label_2", { owner: "other-bot" });
    createLabeled(database, "command_label_3");
    expect(first.session.labels).toEqual({ lane: "e1", owner: "ci-bot" });
    expect(showSession(database, first.session.id).session.labels).toEqual({
      lane: "e1",
      owner: "ci-bot",
    });
    expect(listSessions(database, {}).items.map((item) => item.labels)).toEqual(
      [{ lane: "e1", owner: "ci-bot" }, { owner: "other-bot" }, undefined],
    );
  });

  it("returns the labels after a Node restart", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-session-labels-"));
    const path = join(root, "maia.sqlite");
    try {
      const open = (): DatabaseSync => {
        const file = new DatabaseSync(path);
        configureDatabase(file);
        applyMigrations(file, LATEST_SCHEMA_VERSION, sessionTestRecordedAt);
        return file;
      };
      const first = open();
      seedSessionTestWorkspace(first, {
        projectId: "project_01",
        revision: 2n,
        workspaceId: "workspace_01",
      });
      const created = createLabeled(first, "command_label_restart", {
        owner: "ci-bot",
      });
      first.close();
      const second = open();
      expect(showSession(second, created.session.id).session.labels).toEqual({
        owner: "ci-bot",
      });
      expect(listSessions(second, {}).items.map((item) => item.labels)).toEqual(
        [{ owner: "ci-bot" }],
      );
      second.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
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
    ).toMatchObject([created.session]);
    expect(showSession(database, created.session.id).session).toMatchObject(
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

  /** A child created under a parent on another Node, with the children the claim names there. */
  const delegatedUnder =
    (children: { readonly live: number; readonly total: number }) =>
    (index: number) => {
      const parameters = {
        commandId: `command_child_${String(index)}`,
        expectedRevision: "0",
        workspaceId: "workspace_01",
      } as const;
      return createSession(
        database,
        {
          actorId,
          delegation: {
            boundHostAuthority: false,
            claim: {
              children,
              depth: 0,
              role: "worker",
              sessionId: "session_parent_elsewhere",
            },
            parentSessionId: "session_parent_elsewhere",
          },
          parameters,
          requestDigest: sessionCreateRequestDigest(parameters),
        },
        sessionTestRecordedAt,
      );
    };

  it("counts a delegated parent's children in the create transaction, whatever the claim says", () => {
    // A claim read before the other children existed, as a race between two confirmations leaves it.
    const delegated = delegatedUnder({ live: 0, total: 0 });
    [1, 2, 3, 4].forEach(delegated);

    expect(() => delegated(5)).toThrow(
      expect.objectContaining({ code: "spawn_concurrency_exceeded" }),
    );
    expect(
      database
        .prepare(
          "SELECT count(*) AS children, min(depth) AS low, max(depth) AS high FROM session_delegations",
        )
        .get(),
    ).toEqual({ children: 4, high: 1, low: 1 });
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 4 });
    expect(
      database
        .prepare(
          "SELECT count(*) AS value FROM command_receipts WHERE command_id = 'command_child_5'",
        )
        .get(),
    ).toEqual({ value: 0 });
  });

  it("adds a delegated parent's children here to the ones its claim names on other Nodes, in the create transaction", () => {
    // Two confirmations that each read 2 live children on another Node before either created its child.
    const delegated = delegatedUnder({ live: 2, total: 2 });
    [1, 2].forEach(delegated);

    expect(() => delegated(3)).toThrow(
      expect.objectContaining({ code: "spawn_concurrency_exceeded" }),
    );
    expect(
      database
        .prepare("SELECT count(*) AS value FROM session_delegations")
        .get(),
    ).toEqual({ value: 2 });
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

  it("refuses a goal for a Pi Session and creates nothing", () => {
    expect(() =>
      create({
        commandId: "command_pi_goal",
        expectedRevision: "0",
        goal,
        workspaceId: "workspace_01",
      }),
    ).toThrow(/Goals reach Claude Code and Codex Sessions only/u);
    expect(
      database.prepare("SELECT count(*) AS value FROM sessions").get(),
    ).toEqual({ value: 0 });
    expect(
      database.prepare("SELECT count(*) AS value FROM session_goals").get(),
    ).toEqual({ value: 0 });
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
