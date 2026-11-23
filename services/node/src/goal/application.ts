import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { GoalRequest, GoalResult } from "./contract.js";
import type { GoalDatabaseOperations } from "./database-operations.js";

export type GoalRequestServices = {
  readonly database: Pick<GoalDatabaseOperations, "executeGoalRequest">;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A Session's goal needs an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every goal operation, the read included, needs that operator: an
 * agent never changes its own goal, and an attached principal is never
 * upgraded.
 */
export const executeGoalRequest = Effect.fn("Goal.executeRequest")(function* (
  services: GoalRequestServices,
  request: GoalRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<GoalResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  return yield* services.database.executeGoalRequest(client.actorId, request);
});
