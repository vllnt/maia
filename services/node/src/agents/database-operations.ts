import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AgentSpec } from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";

import type { AgentsStoreRequest, AgentsStoreResult } from "./contract.js";
import { requireAgentCreate } from "./preview.js";
import { requireAgentReferences } from "./references.js";
import { executeAgentsStoreRequest } from "./store.js";

/** The id a checked Agent goes by: a create mints its own, and no record holds this one. */
const CHECKED_AGENT_ID = "agent_00000000000000000000000000000000";

export type AgentsDatabaseOperations = {
  /**
   * Runs the checks of an Agent create and keeps nothing: no preview, no
   * row. Without `projectId`, the Project is still to create, and the check
   * covers what the spec points at.
   */
  readonly checkAgentCreate: (input: {
    readonly actorId: string;
    readonly projectId?: string;
    readonly spec: AgentSpec;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly executeAgentsRequest: (
    actorId: string,
    request: AgentsStoreRequest,
  ) => Effect.Effect<AgentsStoreResult, NodeRuntimeError>;
};

/** Agent requests share the Node's single writer, so a read sees each committed change. */
export const makeAgentsDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): AgentsDatabaseOperations => {
  // Each Node holds one wrapper: a second would mint its own key and retire this one's proofs.
  const proofKey = randomBytes(32);
  return {
    checkAgentCreate: ({ actorId, projectId, spec }) =>
      wrapStoreRead(() => {
        const agent = { actorId, agentId: CHECKED_AGENT_ID, spec };
        if (projectId === undefined)
          requireAgentReferences(database, { ...agent, projectId: "" });
        else requireAgentCreate(database, { ...agent, projectId });
      }),
    executeAgentsRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeAgentsStoreRequest(
          { actorId, database, proofKey, randomBytes, sampleNow },
          request,
        ),
      ),
  };
};
