import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { seedTestAgent } from "../../testing/agent.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../testing/database.js";

import { readSessionActivation, startSession } from "./activation.js";
import { createSession } from "./create.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "./record/index.js";
import { readToolSelection } from "./tool-selection.js";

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
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session;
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
