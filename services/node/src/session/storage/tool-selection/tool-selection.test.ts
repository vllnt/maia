import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_SPAWN_WIDER_ERROR_CODE,
  showSessionTools,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { seedTestAgent } from "../../../testing/seeds/index.js";
import {
  claimNextQueuedTurn,
  markTurnRunning,
  sendTurn,
  turnSendRequestDigest,
} from "../../turn/storage/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  readSession,
  readSessionActivation,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
} from "../index.js";

import {
  readToolSelection,
  snapshotTurnTools,
  successorToolSelection,
  toolSelectionOfRow,
  writeToolChange,
} from "./tool-selection.js";

const actorId = "actor_local_user";
const agentId = `agent_${"a".repeat(32)}`;
let commands = 0;

const registerServer = (
  database: DatabaseSync,
  name: string,
  state: "active" | "removed" = "active",
): void => {
  database
    .prepare(
      `INSERT INTO mcp_servers(name, actor_id, transport_json, state, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      name,
      actorId,
      JSON.stringify({ args: [], command: "/opt/echo", kind: "stdio" }),
      state,
      sessionTestRecordedAt,
      sessionTestRecordedAt,
    );
};

const connection = (database: DatabaseSync, name: string): string => {
  const connectionId = seedTestConnection(database, name, {
    systemDefault: true,
  });
  grantTestConnection(database, connectionId, {
    id: "project_01",
    kind: "project",
  });
  return connectionId;
};

const create = (
  database: DatabaseSync,
  extra: Readonly<Record<string, unknown>>,
  parentSessionId?: string,
) => {
  const parameters = {
    commandId: `command_selection_${String(++commands)}`,
    expectedRevision: "0" as const,
    workspaceId: "workspace_01",
    ...extra,
  };
  return createSession(
    database,
    {
      actorId,
      parameters,
      ...(parentSessionId === undefined ? {} : { parentSessionId }),
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session;
};

const refusedError = (action: () => unknown): NodeRuntimeError => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error;
    throw error;
  }
  throw new Error("A refusal was expected.");
};

const refused = (action: () => unknown): string => {
  try {
    action();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.message;
    throw error;
  }
  return "";
};

describe("a Session's tool selection", () => {
  let database: DatabaseSync;
  let codex: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    codex = connection(database, "codex-work");
    registerServer(database, "echo");
    registerServer(database, "gone", "removed");
  });

  afterEach(() => {
    database.close();
  });

  it("stores the groups and servers a create names, and none when it names neither", () => {
    const chosen = create(database, {
      connectionId: codex,
      mcpServers: ["echo"],
      tools: ["board"],
    });
    expect(readToolSelection(database, chosen.id)).toEqual({
      mcpServers: ["echo"],
      tools: ["board"],
    });
    const plain = create(database, { connectionId: codex });
    expect(readToolSelection(database, plain.id)).toBeUndefined();
  });

  it("takes each field the create leaves out from the Session's Agent", () => {
    seedTestAgent(database, {
      agentId,
      connectionId: codex,
      projectId: "project_01",
      spec: { mcpServers: ["echo"], tools: ["board", "mailbox"] },
    });
    const inherited = create(database, { agentId });
    expect(readToolSelection(database, inherited.id)).toEqual({
      mcpServers: ["echo"],
      tools: ["board", "mailbox"],
    });
    const narrowed = create(database, { agentId, tools: ["board"] });
    expect(readToolSelection(database, narrowed.id)).toEqual({
      mcpServers: ["echo"],
      tools: ["board"],
    });
  });

  it("replays the same selection but refuses a changed set under the same command ID", () => {
    const parameters = {
      commandId: "command_selection_replay",
      connectionId: codex,
      expectedRevision: "0",
      mcpServers: ["echo"],
      tools: ["board"],
      workspaceId: "workspace_01",
    } as const;
    const input = {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    };
    const created = createSession(database, input, sessionTestRecordedAt);
    expect(createSession(database, input, sessionTestRecordedAt)).toEqual({
      ...created,
      delivery: "duplicate",
    });
    ([{ tools: [] }, { mcpServers: [] }] as const).forEach((selection) => {
      const changed = { ...parameters, ...selection };
      expect(() =>
        createSession(
          database,
          {
            actorId,
            parameters: changed,
            requestDigest: sessionCreateRequestDigest(changed),
          },
          sessionTestRecordedAt,
        ),
      ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    });
    expect(readToolSelection(database, created.session.id)).toEqual({
      mcpServers: ["echo"],
      tools: ["board"],
    });
  });

  it("refuses an unregistered or removed server, and stores nothing", () => {
    expect(
      refused(() =>
        create(database, { connectionId: codex, mcpServers: ["missing"] }),
      ),
    ).toContain("No active MCP server is registered as missing");
    expect(
      refused(() =>
        create(database, { connectionId: codex, mcpServers: ["gone"] }),
      ),
    ).toContain("gone");
    expect(
      database
        .prepare("SELECT COUNT(*) AS n FROM session_tool_selections")
        .get(),
    ).toEqual({ n: 0 });
  });

  it("refuses servers on a host-authority Session", () => {
    expect(
      refused(() =>
        create(database, {
          connectionId: codex,
          cwd: "/srv/checkout",
          hostAuthority: true,
          mcpServers: ["echo"],
        }),
      ),
    ).toContain("host-authority");
  });

  it("refuses servers on a Session without a Claude Code or Codex executor", () => {
    expect(refused(() => create(database, { mcpServers: ["echo"] }))).toContain(
      "Claude Code or Codex",
    );
  });

  it("launches the selected servers the registry still holds, read again at each launch", () => {
    registerServer(database, "docs");
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const session = create(database, {
      connectionId: codex,
      mcpServers: ["echo", "docs"],
    });
    const parameters = {
      commandId: "command_selection_start",
      expectedRevision: session.revision,
      sessionId: session.id,
    };
    startSession(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionStartRequestDigest(parameters),
      },
      sessionTestRecordedAt,
    );
    const servers = () =>
      readSessionActivation(database, session.id)?.executor?.mcpServers?.map(
        ({ name }) => name,
      );
    expect(servers()).toEqual(["echo", "docs"]);
    database
      .prepare(
        "UPDATE mcp_servers SET state = 'removed', revision = 2 WHERE name = ?",
      )
      .run("docs");
    expect(servers()).toEqual(["echo"]);
  });
});

const row = (json: string): unknown => JSON.parse(json);

describe("the selection a stored row and a successor carry", () => {
  it("reads a row's two columns, a null column naming none, and refuses an unknown group", () => {
    expect(
      toolSelectionOfRow(
        row('{"mcpServersJson":"[\\"echo\\"]","toolsJson":null}'),
      ),
    ).toEqual({ mcpServers: ["echo"] });
    expect(() =>
      toolSelectionOfRow(
        row('{"mcpServersJson":null,"toolsJson":"[\\"teleport\\"]"}'),
      ),
    ).toThrow();
  });

  it("keeps the groups on any successor and the servers on a Claude Code or Codex one", () => {
    const selection = { mcpServers: ["echo"], tools: ["board"] } as const;
    expect(successorToolSelection(selection, "codex-cli")).toEqual(selection);
    expect(successorToolSelection(selection, "pi")).toEqual({
      tools: ["board"],
    });
  });
});

describe("create-time tools attenuation for Session-credential children", () => {
  let database: DatabaseSync;
  let codex: string;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    codex = connection(database, "codex-work");
  });

  afterEach(() => {
    database.close();
  });

  it("preserves unset Node defaults (inbox and secrets) under an unconstrained parent and allows child narrowing", () => {
    const parent = create(database, { connectionId: codex });
    expect(readToolSelection(database, parent.id)).toBeUndefined();

    const defaultChild = create(database, { connectionId: codex }, parent.id);
    expect(readToolSelection(database, defaultChild.id)).toBeUndefined();
    const shownDefaults = showSessionTools({
      canCreateChild: false,
      children: 0,
      liveChildren: 0,
      manager: false,
      project: true,
      relists: true,
      role: "worker",
    });
    expect(shownDefaults.source).toBe("node-defaults");
    expect(shownDefaults.loaded).toEqual(["inbox", "secrets"]);

    const narrowed = create(
      database,
      { connectionId: codex, tools: ["board"] },
      parent.id,
    );
    expect(readToolSelection(database, narrowed.id)).toEqual({
      tools: ["board"],
    });
    const empty = create(
      database,
      { connectionId: codex, tools: [] },
      parent.id,
    );
    expect(readToolSelection(database, empty.id)).toEqual({ tools: [] });
  });

  it("enforces request -> Agent preset -> inherited precedence and rejects wider groups with session_spawn_wider", () => {
    const narrowAgentId = `agent_${"b".repeat(32)}`;
    const wideAgentId = `agent_${"c".repeat(32)}`;
    seedTestAgent(database, {
      agentId: narrowAgentId,
      connectionId: codex,
      projectId: "project_01",
      spec: { tools: ["board"] },
    });
    seedTestAgent(database, {
      agentId: wideAgentId,
      connectionId: codex,
      projectId: "project_01",
      spec: { tools: ["board", "pulls"] },
    });

    const parent = create(database, {
      connectionId: codex,
      tools: ["board", "mailbox"],
    });

    // Omitted tools inherits parent selection rather than resetting to Node defaults.
    const inherited = create(database, { connectionId: codex }, parent.id);
    expect(readToolSelection(database, inherited.id)).toEqual({
      tools: ["board", "mailbox"],
    });

    // Agent preset subset passes attenuation.
    const fromPreset = create(database, { agentId: narrowAgentId }, parent.id);
    expect(readToolSelection(database, fromPreset.id)).toEqual({
      tools: ["board"],
    });

    // Rejects an Agent preset wider than the parent without creating a Session.
    expect(
      refusedError(() => create(database, { agentId: wideAgentId }, parent.id)),
    ).toMatchObject({
      code: SESSION_SPAWN_WIDER_ERROR_CODE,
      message: expect.stringContaining("pulls"),
    });

    // Request takes precedence over a wider Agent preset when request is a valid subset (including []).
    const requestOverridesPreset = create(
      database,
      { agentId: wideAgentId, tools: ["board"] },
      parent.id,
    );
    expect(readToolSelection(database, requestOverridesPreset.id)).toEqual({
      tools: ["board"],
    });
    const requestEmpty = create(
      database,
      { agentId: narrowAgentId, tools: [] },
      parent.id,
    );
    expect(readToolSelection(database, requestEmpty.id)).toEqual({ tools: [] });

    // Multi-hop: grandchild under narrowed child inherits ["board"] and cannot re-widen to ["mailbox"].
    const grandchildInherited = create(
      database,
      { connectionId: codex },
      fromPreset.id,
    );
    expect(readToolSelection(database, grandchildInherited.id)).toEqual({
      tools: ["board"],
    });
    expect(
      refusedError(() =>
        create(
          database,
          { connectionId: codex, tools: ["mailbox"] },
          fromPreset.id,
        ),
      ),
    ).toMatchObject({
      code: SESSION_SPAWN_WIDER_ERROR_CODE,
      message: expect.stringContaining("mailbox"),
    });
  });

  it("preserves explicit empty [] and automatic core without resetting to Node defaults", () => {
    const parent = create(database, { connectionId: codex, tools: [] });
    const inheritedEmpty = create(database, { connectionId: codex }, parent.id);
    expect(readToolSelection(database, inheritedEmpty.id)).toEqual({
      tools: [],
    });

    const explicitCore = create(
      database,
      { connectionId: codex, tools: ["core"] },
      parent.id,
    );
    expect(readToolSelection(database, explicitCore.id)).toEqual({
      tools: ["core"],
    });

    expect(
      refusedError(() =>
        create(database, { connectionId: codex, tools: ["inbox"] }, parent.id),
      ),
    ).toMatchObject({
      code: SESSION_SPAWN_WIDER_ERROR_CODE,
      message: expect.stringContaining("inbox"),
    });
  });

  it("bounds child tools by the parent's in-flight snapshot across operator edits during an active turn", () => {
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const parent = create(database, { tools: ["board", "mailbox"] });
    const startParameters = {
      commandId: "command_selection_active_start",
      expectedRevision: parent.revision,
      sessionId: parent.id,
    };
    startSession(
      database,
      {
        actorId,
        parameters: startParameters,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, parent.id, sessionTestRecordedAt);
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "runtime_session_tools",
        runtimeThreadId: "runtime_thread_tools",
        sessionId: parent.id,
      },
      sessionTestRecordedAt,
    );
    const turnParameters = {
      commandId: "command_selection_active_turn",
      expectedRevision: readSession(database, parent.id).revision,
      input: { text: "Work", type: "text" as const },
      sessionId: parent.id,
    };
    const { turn } = sendTurn(
      database,
      {
        actorId,
        parameters: turnParameters,
        requestDigest: turnSendRequestDigest(turnParameters),
      },
      sessionTestRecordedAt,
    );
    claimNextQueuedTurn(database, parent.id, sessionTestRecordedAt);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_turn_tools", turnId: turn.id },
      sessionTestRecordedAt,
    );

    // Operator widens saved selection while turn is in flight: in-flight snapshot keeps ["board", "mailbox"].
    writeToolChange(database, {
      ...parent,
      tools: ["board", "mailbox", "pulls"],
    });
    expect(readToolSelection(database, parent.id)).toEqual({
      tools: ["board", "mailbox", "pulls"],
    });
    expect(
      refusedError(() => create(database, { tools: ["pulls"] }, parent.id)),
    ).toMatchObject({
      code: SESSION_SPAWN_WIDER_ERROR_CODE,
      message: expect.stringContaining("pulls"),
    });
    const inheritedInFlight = create(database, {}, parent.id);
    expect(readToolSelection(database, inheritedInFlight.id)).toEqual({
      tools: ["board", "mailbox"],
    });

    // Once the next turn snapshots the new selection, ["pulls"] becomes allowed.
    snapshotTurnTools(database, {
      ...parent,
      tools: ["board", "mailbox", "pulls"],
    });
    const afterNextTurn = create(database, { tools: ["pulls"] }, parent.id);
    expect(readToolSelection(database, afterNextTurn.id)).toEqual({
      tools: ["pulls"],
    });
  });
});
