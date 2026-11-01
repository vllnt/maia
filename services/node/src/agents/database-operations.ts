import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";
import { wrapStoreWriteAtLock } from "../storage/journal/index.js";

import type { AgentsStoreRequest, AgentsStoreResult } from "./contract.js";
import { executeAgentsStoreRequest } from "./store.js";

export type AgentsDatabaseOperations = {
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
    executeAgentsRequest: (actorId, request) =>
      wrapStoreWriteAtLock(semaphore, Effect.void, (sampleNow) =>
        executeAgentsStoreRequest(
          { actorId, database, proofKey, randomBytes, sampleNow },
          request,
        ),
      ),
  };
};
