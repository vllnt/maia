import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { InteractionRequest, InteractionResult } from "../base/index.js";

import type { InteractionDatabaseOperations } from "./database-operations.js";

type Services = {
  readonly database: InteractionDatabaseOperations;
  readonly profile: string;
};
const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "External interactions require an authenticated operator without an Invocation attachment.",
  );

// Precondition: the existing Node transport authenticated the profile's
// operator. Origin labels are data; an attached principal is never upgraded.
export const executeInteractionRequest = Effect.fn(
  "Interaction.executeRequest",
)(function* (
  services: Services,
  request: InteractionRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<InteractionResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  return yield* services.database.executeInteractionRequest(
    client.actorId,
    request,
  );
});
