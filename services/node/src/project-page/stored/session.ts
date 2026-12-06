import type { DatabaseSync } from "node:sqlite";

import { MAX_PROJECT_PAGE_PARENT_CHAIN } from "@maiaos/protocol";
import { Schema } from "effect";

import { readSessionLineage } from "../../session-guard/index.js";

const agentRowSchema = Schema.Struct({ agentId: Schema.String });

/** The Sessions above a Session, nearest first, at most the chain an actor names. */
const parentsOf = (
  database: DatabaseSync,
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
 * if any, and the Sessions above it, nearest first. A request never names
 * either, so a Session cannot claim another Agent's blocks.
 */
export const sessionRecordOf = (
  database: DatabaseSync,
  sessionId: string,
): { readonly agentId?: string; readonly parentChain: readonly string[] } => {
  const row = database
    .prepare(
      "SELECT agent_id AS agentId FROM session_agents WHERE session_id = ?",
    )
    .get(sessionId);
  return {
    ...(row === undefined
      ? {}
      : { agentId: Schema.decodeUnknownSync(agentRowSchema)(row).agentId }),
    parentChain: parentsOf(database, sessionId, 0),
  };
};
