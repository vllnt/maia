import { MAX_PROJECT_PAGE_PARENT_CHAIN } from "@maiaos/protocol";
import { Schema } from "effect";

import { nodeAutomationActorId } from "../../node-automation/index.js";
import { readSessionLineage } from "../../session-guard/index.js";
import { storeConnection } from "../../storage/transaction/index.js";

import type { NodeConnection } from "./contract.js";

const agentRowSchema = Schema.Struct({ agentId: Schema.String });
const decodeFireTurn = Schema.decodeUnknownSync(
  Schema.Struct({ actorId: Schema.String, routineId: Schema.String }),
);

/**
 * The routine whose fire drives the Session's running turn, if one does. A
 * turn queued behind it never counts. The fire's first turn has the fire's
 * id plus `.send` as its command id, in the Session the fire attached, and
 * the routine's scheduler, the Node's automation for that routine
 * (`routineActorId`), sent it. A person's turn names no routine. The query
 * finds the fire by its id, so its cost stays flat as the Session collects
 * fires.
 */
const routineDrivingSession = (
  database: NodeConnection,
  sessionId: string,
): string | undefined => {
  const row = storeConnection(database)
    .prepare(
      `SELECT f.routine_id AS routineId, c.actor_id AS actorId
       FROM (SELECT session_id, command_id FROM session_turns
             WHERE session_id = ? AND state IN ('dispatching', 'running')
             ORDER BY sequence DESC LIMIT 1) t
         JOIN routine_fires f
           ON f.fire_id = substr(t.command_id, 1, length(t.command_id) - 5)
           AND t.command_id = f.fire_id || '.send'
           AND f.session_id = t.session_id
         JOIN command_receipts c
           ON c.command_id = t.command_id AND c.method = 'turn.send'`,
    )
    .get(sessionId);
  if (row === undefined) return undefined;
  const sent = decodeFireTurn(row);
  return sent.actorId ===
    nodeAutomationActorId("routine-scheduler", sent.routineId)
    ? sent.routineId
    : undefined;
};

/** The Sessions above a Session, nearest first, at most the chain an actor names. */
const parentsOf = (
  database: NodeConnection,
  sessionId: string,
  depth: number,
): readonly string[] => {
  const parent = readSessionLineage(database, sessionId).parentSessionId;
  return parent === undefined || depth >= MAX_PROJECT_PAGE_PARENT_CHAIN
    ? []
    : [parent, ...parentsOf(database, parent, depth + 1)];
};

/**
 * What the Node itself recorded of a Session: the Agent it started from,
 * if any, the Sessions above it, nearest first, and the routine whose fire
 * drives its live turn. A request never names any of them, so a Session
 * cannot claim another Agent's blocks or a routine's name.
 */
export const sessionRecordOf = (
  database: NodeConnection,
  sessionId: string,
): {
  readonly agentId?: string;
  readonly parentChain: readonly string[];
  readonly routineId?: string;
} => {
  const row = storeConnection(database)
    .prepare(
      "SELECT agent_id AS agentId FROM session_agents WHERE session_id = ?",
    )
    .get(sessionId);
  const routineId = routineDrivingSession(database, sessionId);
  return {
    ...(row === undefined
      ? {}
      : { agentId: Schema.decodeUnknownSync(agentRowSchema)(row).agentId }),
    parentChain: parentsOf(database, sessionId, 0),
    ...(routineId === undefined ? {} : { routineId }),
  };
};
