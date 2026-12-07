import type { DatabaseSync } from "node:sqlite";

import type { AgentRecord, RoutineTemplate } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

export const agentDisabled = (agentId: string) =>
  makeNodeRuntimeError(
    "agent_disabled",
    `Agent ${agentId} is disabled; a routine runs only an active Agent.`,
  );

export const homeSessionUnavailable = (agentId: string) =>
  makeNodeRuntimeError(
    "home_session_unavailable",
    `Agent ${agentId} has no home Session that a routine can continue; name a live Session of the Agent as its home.`,
  );

/**
 * The Session a standing routine sends to: the home Session the Agent's
 * current revision names, when that Session belongs to this Agent and is
 * neither archived nor failed. A Session of another Agent, or one nothing can resume,
 * is none.
 */
export const homeSessionOf = (
  database: DatabaseSync,
  agent: AgentRecord,
): string | undefined => {
  const { homeSessionId } = agent.spec;
  if (homeSessionId === undefined) return undefined;
  return database
    .prepare(
      `SELECT 1 FROM sessions s JOIN session_agents a ON a.session_id = s.session_id
       WHERE s.session_id = ? AND a.agent_id = ?
         AND s.archived_at IS NULL AND s.state <> 'failed'`,
    )
    .get(homeSessionId, agent.id) === undefined
    ? undefined
    : homeSessionId;
};

/** A routine that continues needs its Agent's home Session, or its target Session, to take a turn now. */
export const lacksHomeSession = (
  template: RoutineTemplate,
  homeSessionId: string | undefined,
): boolean => template.mode === "continue" && homeSessionId === undefined;
