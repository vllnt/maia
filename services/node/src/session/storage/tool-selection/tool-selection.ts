import type { DatabaseSync } from "node:sqlite";

import {
  type AgentRecord,
  isVendorExecutorId,
  type Session,
  SESSION_SPAWN_WIDER_ERROR_CODE,
  SESSION_TOOL_GROUP_IDS,
  type SessionCreateParameters,
  type SessionToolGroup,
  type SessionToolsSetPreviewParameters,
} from "@maiaos/protocol";
import { Effect, Schema, type Semaphore } from "effect";

import { activeServersNamed } from "../../../mcp-servers/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWrite,
} from "../../../storage/journal/index.js";

/** The tool groups and MCP servers a Session starts with; a missing field keeps today's default. */
export type SessionToolSelection = {
  readonly mcpServers?: readonly string[];
  readonly tools?: readonly SessionToolGroup[];
};

const refused = (message: string) =>
  makeNodeRuntimeError("configuration_invalid", message);

/** Who creates the Session: its parent's own credential, or the operator. */
type Creator = { readonly parentSessionId?: string };

/** A Session's own child takes no MCP server the Session lacks; the operator's create has no such bound. */
const requireParentHolds = (
  database: DatabaseSync,
  mcpServers: readonly string[],
  { parentSessionId }: Creator,
): void => {
  if (parentSessionId === undefined) return;
  const held = new Set(
    readWorkerToolSelection(database, parentSessionId)?.mcpServers ?? [],
  );
  const wider = mcpServers.filter((name) => !held.has(name));
  if (wider.length > 0)
    throw refused(
      `A Session's child takes only MCP servers the Session has; it lacks ${wider.join(", ")}.`,
    );
};

const requireServersAllowed = (
  database: DatabaseSync,
  input: {
    readonly creator: Creator;
    readonly executorKind?: string;
    readonly hostAuthority: boolean;
    readonly mcpServers: readonly string[];
  },
) => {
  const { creator, executorKind, hostAuthority, mcpServers } = input;
  if (executorKind === undefined || !isVendorExecutorId(executorKind))
    throw refused("MCP servers need a Claude Code or Codex Session.");
  if (hostAuthority)
    throw refused("A host-authority Session cannot take MCP servers.");
  const servers = activeServersNamed(database, mcpServers);
  const active = new Set(servers.map(({ name }) => name));
  const missing = mcpServers.filter((name) => !active.has(name));
  if (missing.length > 0)
    throw refused(
      `No active MCP server is registered as ${missing.join(", ")}.`,
    );
  requireParentHolds(database, mcpServers, creator);
  return servers.map(({ name, revision }) => [name, revision]);
};

type SelectionInput = Creator & {
  readonly agent?: AgentRecord;
  readonly parameters: SessionCreateParameters;
  readonly session: {
    readonly executor?: { readonly kind: string };
    readonly id: string;
  };
};

/**
 * Resolves a Session's startup tool groups (`request -> Agent preset ->
 * inherited parent selection`). For a Session-credential child whose parent
 * holds a startup selection (effective in-flight snapshot, else saved
 * `tools_json`), omitting `tools` inherits the parent's set and naming any
 * group outside it (other than automatic `core`) fails closed with
 * `session_spawn_wider`. Unset Node defaults and explicit empty `[]` stay
 * intact. This narrows startup selection for Session-credential children;
 * relisting executors and operator edits remain separate boundaries.
 */
const resolveTools = (
  database: DatabaseSync,
  input: SelectionInput,
): readonly SessionToolGroup[] | undefined => {
  const requested = input.parameters.tools ?? input.agent?.spec.tools;
  if (input.parentSessionId === undefined) return requested;
  const parentTools = readWorkerToolSelection(
    database,
    input.parentSessionId,
  )?.tools;
  if (parentTools === undefined) return requested;
  const chosen = requested ?? parentTools;
  const held = new Set<SessionToolGroup>(["core", ...parentTools]);
  const wider = chosen.filter((group) => !held.has(group));
  if (wider.length > 0)
    throw makeNodeRuntimeError(
      SESSION_SPAWN_WIDER_ERROR_CODE,
      `A Session's child takes only startup tool groups its parent holds; the parent lacks ${wider.join(", ")}.`,
    );
  return chosen;
};

/**
 * The selection a create stores: each field the request names, else the
 * Agent's, else (for `tools` under a constrained Session parent) the parent's
 * effective startup set. MCP servers need a Claude Code or Codex executor, no
 * host authority, every name active in the Node's registry and, for a
 * Session's own child, held by that Session; anything else fails the create.
 */
const resolveSelection = (
  database: DatabaseSync,
  input: SelectionInput,
): SessionToolSelection | undefined => {
  const { agent, parameters, session } = input;
  const tools = resolveTools(database, input);
  const mcpServers = parameters.mcpServers ?? agent?.spec.mcpServers;
  if (tools === undefined && mcpServers === undefined) return undefined;
  if (mcpServers !== undefined && mcpServers.length > 0)
    requireServersAllowed(database, {
      ...(session.executor === undefined
        ? {}
        : { executorKind: session.executor.kind }),
      creator: input,
      hostAuthority: parameters.hostAuthority === true,
      mcpServers,
    });
  return {
    ...(mcpServers === undefined ? {} : { mcpServers }),
    ...(tools === undefined ? {} : { tools }),
  };
};

/** What a fork or switch successor keeps: the source's tool groups, and its MCP servers when the successor is a Claude Code or Codex Session. */
export const successorToolSelection = (
  selection: SessionToolSelection,
  executor: string,
): SessionToolSelection => ({
  ...(selection.tools === undefined ? {} : { tools: selection.tools }),
  ...(selection.mcpServers === undefined || !isVendorExecutorId(executor)
    ? {}
    : { mcpServers: selection.mcpServers }),
});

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
const namesJson = <T extends Schema.Top>(item: T) =>
  Schema.NullOr(Schema.fromJsonString(Schema.Array(item)));
const selectionRowSchema = Schema.Struct({
  mcpServersJson: namesJson(Schema.String),
  toolsJson: namesJson(Schema.Literals(SESSION_TOOL_GROUP_IDS)),
});

/** The selection in a stored row's two JSON columns; a null column names none. A malformed column fails closed. */
export const toolSelectionOfRow = (row: unknown): SessionToolSelection => {
  const { mcpServersJson, toolsJson } =
    Schema.decodeUnknownSync(selectionRowSchema)(row);
  return {
    ...(mcpServersJson === null ? {} : { mcpServers: mcpServersJson }),
    ...(toolsJson === null ? {} : { tools: toolsJson }),
  };
};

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
  return row === undefined ? undefined : toolSelectionOfRow(row);
};

export type ToolSelectionDatabaseOperations = {
  readonly holdSessionWorkerToolSelection: (
    sessionId: string,
    input: {
      readonly selection: SessionToolSelection;
      readonly stopRevision: string;
    },
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly readSessionToolSelection: (
    sessionId: string,
  ) => Effect.Effect<SessionToolSelection | undefined, NodeRuntimeError>;
  /** The selection a Session's create stored; none when it took the defaults. */
  readonly readSessionToolSelectionRevision: (
    sessionId: string,
  ) => Effect.Effect<string, NodeRuntimeError>;
  readonly readSessionWorkerToolSelection: (
    sessionId: string,
  ) => Effect.Effect<SessionToolSelection | undefined, NodeRuntimeError>;
};

export const makeToolSelectionDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ToolSelectionDatabaseOperations => ({
  holdSessionWorkerToolSelection: (sessionId, { selection, stopRevision }) =>
    wrapStoreWrite(semaphore, Effect.void, () => {
      database
        .prepare(
          `UPDATE sessions SET in_flight_tool_selection_json = ?
         WHERE session_id = ? AND COALESCE(stop_revision, 0) = ?
           AND state IN ('starting', 'recovering')`,
        )
        .run(JSON.stringify(selection), sessionId, BigInt(stopRevision));
    }),
  readSessionToolSelection: (sessionId) =>
    wrapStoreRead(() => readToolSelection(database, sessionId)),
  readSessionToolSelectionRevision: (sessionId) =>
    wrapStoreRead(() => readToolSelectionRevision(database, sessionId)),
  readSessionWorkerToolSelection: (sessionId) =>
    wrapStoreRead(() => readWorkerToolSelection(database, sessionId)),
});

const activeTurn = `EXISTS (SELECT 1 FROM session_turns
  WHERE session_turns.session_id = sessions.session_id
    AND state IN ('dispatching', 'running'))`;

const snapshotSchema = Schema.Struct({
  snapshot: Schema.NullOr(
    Schema.fromJsonString(
      Schema.Struct({
        mcpServers: Schema.optional(Schema.Array(Schema.String)),
        tools: Schema.optional(
          Schema.Array(Schema.Literals(SESSION_TOOL_GROUP_IDS)),
        ),
      }),
    ),
  ),
});

/** Worker discovery uses the vendor launch's selection or the current Pi turn's snapshot. */
const readWorkerToolSelection = (database: DatabaseSync, sessionId: string) => {
  const row = database
    .prepare(
      `SELECT in_flight_tool_selection_json AS snapshot FROM sessions WHERE session_id = ?`,
    )
    .get(sessionId);
  if (row === undefined) return;
  return (
    Schema.decodeUnknownSync(snapshotSchema)(row).snapshot ??
    readToolSelection(database, sessionId)
  );
};

/** The Session's tool selection revision; a confirmed edit moves it. */
export const readToolSelectionRevision = (
  database: DatabaseSync,
  sessionId: string,
): string =>
  Schema.decodeUnknownSync(Schema.Struct({ revision: Schema.String }))(
    database
      .prepare(
        `SELECT CAST(tool_selection_revision AS TEXT) AS revision
      FROM sessions WHERE session_id = ?`,
      )
      .get(sessionId),
  ).revision;

type ToolChange = SessionToolsSetPreviewParameters["change"];

/** Bind a preview to the registered revisions it would grant. */
export const toolChangeServers = (
  database: DatabaseSync,
  session: Session,
  change: ToolChange,
) => {
  if (session.archivedAt !== undefined)
    throw refused("Unarchive the Session before changing its tool set.");
  if (change.mcpServers === undefined || change.mcpServers.length === 0)
    return [];
  return requireServersAllowed(database, {
    creator: {},
    ...(session.executor === undefined
      ? {}
      : { executorKind: session.executor.kind }),
    hostAuthority: session.containment === "none",
    mcpServers: change.mcpServers,
  });
};

export const applyToolChange = (
  { mcpServers, tools }: SessionToolSelection,
  change: ToolChange,
): SessionToolSelection => {
  const nextServers = change.mcpServers ?? mcpServers;
  const nextTools = change.tools === undefined ? tools : change.tools;
  return {
    ...(nextServers === undefined ? {} : { mcpServers: nextServers }),
    ...(nextTools == undefined ? {} : { tools: nextTools }),
  };
};

/** Keep a snapshot for the current turn and replace the desired selection in the edit transaction. */
export const writeToolChange = (database: DatabaseSync, session: Session) => {
  const previous = readToolSelection(database, session.id);
  database
    .prepare(
      `UPDATE sessions SET in_flight_tool_selection_json = ? WHERE session_id = ?
         AND in_flight_tool_selection_json IS NULL AND ${activeTurn}`,
    )
    .run(JSON.stringify(previous ?? {}), session.id);
  if (session.tools === undefined && session.mcpServers === undefined) {
    database
      .prepare("DELETE FROM session_tool_selections WHERE session_id = ?")
      .run(session.id);
    return;
  }
  database
    .prepare(
      `INSERT INTO session_tool_selections(session_id, tools_json, mcp_servers_json)
    VALUES (?, NULLIF(?, ''), NULLIF(?, '')) ON CONFLICT(session_id) DO UPDATE SET
      tools_json = excluded.tools_json, mcp_servers_json = excluded.mcp_servers_json`,
    )
    .run(
      session.id,
      session.tools === undefined ? "" : JSON.stringify(session.tools),
      session.mcpServers === undefined
        ? ""
        : JSON.stringify(session.mcpServers),
    );
};

/** Nonvendor turns hold the dispatched selection until the next turn. Vendors pin it at launch. */
export const snapshotTurnTools = (
  database: DatabaseSync,
  { executor, id, mcpServers, tools }: Session,
) => {
  if (executor !== undefined && isVendorExecutorId(executor.kind)) return;
  database
    .prepare(
      "UPDATE sessions SET in_flight_tool_selection_json = ? WHERE session_id = ?",
    )
    .run(JSON.stringify({ mcpServers, tools }), id);
};
