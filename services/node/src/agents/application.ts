import { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { AgentsRequest, AgentsResult } from "./contract.js";
import type { AgentsDatabaseOperations } from "./database-operations.js";
import {
  type AgentsDetectServices,
  executeAgentsDetect,
} from "./detection/index.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type AgentsRequestServices = AgentsDetectServices & {
  readonly database: AgentsDatabaseOperations;
};

/**
 * Agent definitions run as the local person; a Session credential never
 * reaches them. Detection reads the machine and needs an operator.
 */
export const executeAgentsRequest = Effect.fn("Agents.executeRequest")(
  function* (
    services: AgentsRequestServices,
    request: AgentsRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<AgentsResult, NodeRuntimeError> {
    if (request.method === "agents.detect")
      return yield* executeAgentsDetect(services, invocationCredential);
    return yield* services.database.executeAgentsRequest(
      LOCAL_USER_ACTOR_ID,
      request,
    );
  },
);
