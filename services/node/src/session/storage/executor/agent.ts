import type { DatabaseSync } from "node:sqlite";

import type { AgentRecord } from "@maiaos/protocol";

import { readAgent } from "../../../agents/index.js";
import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  requireBindableConnection,
  type SessionExecutor,
  withEffort,
} from "./binding.js";
import { selectExecutorConnection } from "./selection.js";

/**
 * A Session starts from the latest revision of an active Agent of its own
 * Project. That revision must match the one the Node checked: a newer one may
 * need an executor nobody checked.
 */
export const requireSessionAgent = (
  database: DatabaseSync,
  input: {
    readonly agentId: string;
    readonly checkedRevision?: string;
    readonly projectId: string;
  },
): AgentRecord => {
  const { agentId, checkedRevision, projectId } = input;
  const agent = readAgent(database, agentId);
  if (agent.projectId !== projectId)
    throw makeNodeRuntimeError(
      "configuration_invalid",
      "The Agent belongs to another Project.",
    );
  if (agent.state !== "active")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Agent is disabled; start the Session from an active Agent.",
    );
  if (checkedRevision !== undefined && agent.revision !== checkedRevision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Agent changed while the Session was created; retry the command.",
    );
  return agent;
};

/**
 * The account an Agent binds: its Connection, or the account the Node picks
 * for its harness. Maia's own runtimes have no executor to bind yet.
 */
export const agentExecutor = (
  database: DatabaseSync,
  agent: AgentRecord,
  recordedAt: string,
): SessionExecutor => {
  const { connectionId, effort, harness, model } = agent.spec;
  if (harness !== "claude-code" && harness !== "codex-cli")
    throw makeNodeRuntimeError(
      "configuration_invalid",
      `A ${harness} Agent cannot start a Session yet: use a claude-code or codex-cli Agent.`,
    );
  if (connectionId === undefined)
    return withEffort(
      selectExecutorConnection(database, {
        kind: harness,
        projectId: agent.projectId,
        recordedAt,
      }),
      effort,
    );
  return requireBindableConnection(database, {
    connectionId,
    ...(effort === undefined ? {} : { effort }),
    executor: harness,
    ...(model === undefined ? {} : { model }),
  });
};

export const insertSessionAgent = (
  database: DatabaseSync,
  sessionId: string,
  agent: AgentRecord,
): void => {
  database
    .prepare(
      "INSERT INTO session_agents(session_id, agent_id, agent_revision) VALUES (?, ?, ?)",
    )
    .run(sessionId, agent.id, BigInt(agent.revision));
};
