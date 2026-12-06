import type { DatabaseSync } from "node:sqlite";

import type { AgentsListResult, AgentSpec } from "@maiaos/protocol";

import { decodeJsonObject } from "../canonical-json/index.js";
import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  findPersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import { commitChange, confirmIdentity } from "./confirm.js";
import {
  type AgentsStoreRequest as AgentsRequest,
  type AgentsStoreResult as AgentsResult,
  parseAgentsRequest,
  parseAgentsResult,
} from "./contract.js";
import {
  agentsConflict,
  type AgentsStoreContext,
  type ChangeConfirmRequest,
  previewChange,
  requireAgentCreate,
} from "./preview.js";
import {
  agentFromRow,
  agentSequence,
  listAgentRows,
  readAgent,
  readAgentRevision,
} from "./record/index.js";
import { requireAgentReferences, requireProject } from "./references.js";

/** The id a checked Agent goes by: a create mints its own, and no record holds this one. */
const CHECKED_AGENT_ID = "agent_00000000000000000000000000000000";

/**
 * The checks of an Agent create, with nothing kept. Without `projectId`, the
 * Project is still to create, and the check covers what the spec points at.
 */
export const checkAgentStoreCreate = (
  database: DatabaseSync,
  {
    actorId,
    projectId,
    spec,
  }: {
    readonly actorId: string;
    readonly projectId?: string;
    readonly spec: AgentSpec;
  },
): void => {
  const agent = { actorId, agentId: CHECKED_AGENT_ID, spec };
  if (projectId === undefined)
    requireAgentReferences(database, { ...agent, projectId: "" });
  else requireAgentCreate(database, { ...agent, projectId });
};

const resultFromCommand = (
  commandId: string,
  persisted: PersistedCommandResult,
): AgentsResult =>
  parseAgentsResult({
    ...decodeJsonObject(persisted.resultJson),
    delivery: persisted.duplicate ? "duplicate" : "new",
    receipt: commandReceiptFromPersisted(commandId, persisted),
  });

const confirm = (
  context: AgentsStoreContext,
  request: ChangeConfirmRequest,
): AgentsResult => {
  const existing = findPersistedCommand(
    context.database,
    confirmIdentity(context.actorId, request),
  );
  return resultFromCommand(
    request.parameters.commandId,
    existing ?? commitChange(context, request),
  );
};

/** Cursors name the last row's sequence; a malformed cursor fails closed. */
const afterSequence = (cursor: string | undefined): bigint => {
  if (cursor === undefined) return 0n;
  const match = /^cursor_([1-9][0-9]{0,18})$/u.exec(cursor);
  if (match?.[1] === undefined)
    throw agentsConflict("The Agent list cursor is invalid.");
  return BigInt(match[1]);
};

const listAgents = (
  context: AgentsStoreContext,
  request: Extract<AgentsRequest, { method: "agents.list" }>,
): AgentsListResult => {
  const { afterCursor, limit, projectId, state } = request.parameters;
  requireProject(context.database, projectId);
  const rows = listAgentRows(context.database, {
    afterSequence: afterSequence(afterCursor),
    limit,
    projectId,
    ...(state === undefined ? {} : { state }),
  });
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map((row) => agentFromRow(row)),
    method: "agents.list",
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: `cursor_${agentSequence(last).toString()}` }
      : {}),
  };
};

export const executeAgentsStoreRequest = (
  context: AgentsStoreContext,
  raw: AgentsRequest,
): AgentsResult => {
  const request = parseAgentsRequest(raw);
  switch (request.method) {
    case "agents.list":
      return parseAgentsResult(listAgents(context, request));
    case "agents.show":
      return parseAgentsResult({
        agent:
          request.parameters.revision === undefined
            ? readAgent(context.database, request.parameters.agentId)
            : readAgentRevision(
                context.database,
                request.parameters.agentId,
                request.parameters.revision,
              ),
        method: "agents.show",
      });
    case "agents.change.preview":
      return previewChange(context, request);
    case "agents.change.confirm":
      return confirm(context, request);
  }
};
