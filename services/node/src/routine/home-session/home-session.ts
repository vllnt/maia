import type { AgentRecord, RoutineTemplate } from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { StoreConnection } from "../../storage/transaction/index.js";

import { hostAuthorityTargetProblem } from "./target-session.js";

export const agentDisabled = (agentId: string) =>
  makeNodeRuntimeError(
    "agent_disabled",
    `Agent ${agentId} is disabled; a routine runs only an active Agent.`,
  );

export const homeSessionUnavailable = (agentId: string, problem?: string) =>
  makeNodeRuntimeError(
    "home_session_unavailable",
    problem === undefined
      ? `Agent ${agentId} has no home Session that a routine can continue; name a live Session of the Agent as its home.`
      : `Agent ${agentId}'s home Session ${problem}.`,
  );

/**
 * The Session a standing routine sends to: the home Session the Agent's
 * current revision names, when that Session belongs to this Agent and is
 * neither archived nor failed. A Session of another Agent, or one nothing can resume,
 * is none.
 */
export const homeSessionOf = (
  database: Pick<StoreConnection, "prepare">,
  agent: AgentRecord,
): { readonly problem?: string; readonly sessionId?: string } => {
  const { homeSessionId } = agent.spec;
  if (homeSessionId === undefined) return {};
  const row = database
    .prepare(
      `SELECT s.host_authority FROM sessions s JOIN session_agents a ON a.session_id = s.session_id
       WHERE s.session_id = ? AND a.agent_id = ?
         AND s.archived_at IS NULL AND s.state <> 'failed'`,
    )
    .get(homeSessionId, agent.id);
  if (row === undefined) return {};
  return Number(row.host_authority) === 0
    ? { sessionId: homeSessionId }
    : { problem: hostAuthorityTargetProblem };
};

/** A routine that continues needs its Agent's home Session, or its target Session, to take a turn now. */
export const lacksHomeSession = (
  template: RoutineTemplate,
  homeSessionId: string | undefined,
): boolean => template.mode === "continue" && homeSessionId === undefined;
