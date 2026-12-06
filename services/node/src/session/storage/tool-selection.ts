import type { DatabaseSync } from "node:sqlite";

import {
  type AgentRecord,
  isVendorExecutorId,
  type SessionCreateParameters,
} from "@maiaos/protocol";
import { type Effect, Schema } from "effect";

import { activeServersNamed } from "../../mcp-servers/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { wrapStoreRead } from "../../storage/journal/index.js";

/** The tool groups and MCP servers a Session starts with; a missing field keeps today's default. */
export type SessionToolSelection = {
  readonly mcpServers?: readonly string[];
  readonly tools?: readonly string[];
};

const refused = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

const requireServersAllowed = (
  database: DatabaseSync,
  input: {
    readonly executorKind?: string;
    readonly mcpServers: readonly string[];
    readonly parameters: SessionCreateParameters;
  },
): void => {
  const { executorKind, mcpServers, parameters } = input;
  if (executorKind === undefined || !isVendorExecutorId(executorKind))
    throw refused("MCP servers need a Claude Code or Codex Session.");
  if (parameters.hostAuthority === true)
    throw refused("A host-authority Session cannot take MCP servers.");
  const active = new Set(
    activeServersNamed(database, mcpServers).map(({ name }) => name),
  );
  const missing = mcpServers.filter((name) => !active.has(name));
  if (missing.length > 0)
    throw refused(
      `No active MCP server is registered as ${missing.join(", ")}.`,
    );
};

/**
 * The selection a create stores: each field the request names, else the
 * Agent's. MCP servers need a Claude Code or Codex executor, no host
 * authority, and every name active in the Node's registry; anything else
 * fails the create.
 */
type SelectionInput = {
  readonly agent?: AgentRecord;
  readonly parameters: SessionCreateParameters;
  readonly session: {
    readonly executor?: { readonly kind: string };
    readonly id: string;
  };
};

const resolveSelection = (
  database: DatabaseSync,
  input: SelectionInput,
): SessionToolSelection | undefined => {
  const { agent, parameters, session } = input;
  const tools = parameters.tools ?? agent?.spec.tools;
  const mcpServers = parameters.mcpServers ?? agent?.spec.mcpServers;
  if (tools === undefined && mcpServers === undefined) return undefined;
  if (mcpServers !== undefined && mcpServers.length > 0)
    requireServersAllowed(database, {
      ...(session.executor === undefined
        ? {}
        : { executorKind: session.executor.kind }),
      mcpServers,
      parameters,
    });
  return {
    ...(mcpServers === undefined ? {} : { mcpServers }),
    ...(tools === undefined ? {} : { tools }),
  };
};

/** Resolves and stores a Session's selection in its create transaction. */
export const persistToolSelection = (
  database: DatabaseSync,
  input: SelectionInput,
): void => {
  const selection = resolveSelection(database, input);
  if (selection === undefined) return;
  database
    .prepare(
      "INSERT INTO session_tool_selections(session_id, tools_json, mcp_servers_json) VALUES (?, NULLIF(?, ''), NULLIF(?, ''))",
    )
    .run(
      input.session.id,
      selection.tools === undefined ? "" : JSON.stringify(selection.tools),
      selection.mcpServers === undefined
        ? ""
        : JSON.stringify(selection.mcpServers),
    );
};

/** The create checked each name against the protocol schema before it stored the row. */
const namesJson = Schema.NullOr(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const selectionRowSchema = Schema.Struct({
  mcpServersJson: namesJson,
  toolsJson: namesJson,
});

/** The selection a Session's create stored; none when it took the defaults. A malformed row fails closed. */
export const readToolSelection = (
  database: DatabaseSync,
  sessionId: string,
): SessionToolSelection | undefined => {
  const row = database
    .prepare(
      "SELECT tools_json AS toolsJson, mcp_servers_json AS mcpServersJson FROM session_tool_selections WHERE session_id = ?",
    )
    .get(sessionId);
  if (row === undefined) return undefined;
  const { mcpServersJson, toolsJson } =
    Schema.decodeUnknownSync(selectionRowSchema)(row);
  return {
    ...(mcpServersJson === null ? {} : { mcpServers: mcpServersJson }),
    ...(toolsJson === null ? {} : { tools: toolsJson }),
  };
};

export type ToolSelectionDatabaseOperations = {
  /** The selection a Session's create stored; none when it took the defaults. */
  readonly readSessionToolSelection: (
    sessionId: string,
  ) => Effect.Effect<SessionToolSelection | undefined, NodeRuntimeError>;
};

export const makeToolSelectionDatabaseOperations = (
  database: DatabaseSync,
): ToolSelectionDatabaseOperations => ({
  readSessionToolSelection: (sessionId) =>
    wrapStoreRead(() => readToolSelection(database, sessionId)),
});
