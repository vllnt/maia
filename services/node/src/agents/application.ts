import { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { AgentsRequest, AgentsResult } from "./contract.js";
import type { AgentsDatabaseOperations } from "./database-operations.js";

const LOCAL_USER_ACTOR_ID = "actor_local_user";

export type AgentsRequestServices = {
  readonly database: AgentsDatabaseOperations;
};

/** Every Agents request runs as the local person; a Session credential never reaches it. */
export const executeAgentsRequest = Effect.fn("Agents.executeRequest")(
  function* (
    services: AgentsRequestServices,
    request: AgentsRequest,
  ): Effect.fn.Return<AgentsResult, NodeRuntimeError> {
    return yield* services.database.executeAgentsRequest(
      LOCAL_USER_ACTOR_ID,
      request,
    );
  },
);
