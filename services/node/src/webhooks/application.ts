import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { WebhooksDatabaseOperations } from "./database-operations.js";
import type { WebhooksRequest, WebhooksResult } from "./store/index.js";

export type WebhooksRequestServices = {
  readonly database: WebhooksDatabaseOperations;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Webhooks require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Every webhooks operation, reads and changes, needs that operator; an
 * attached principal is never upgraded. A delivery checks the same policy
 * again at send time.
 */
export const executeWebhooksRequest = Effect.fn("Webhooks.executeRequest")(
  function* (
    services: WebhooksRequestServices,
    request: WebhooksRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<WebhooksResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* services.database.executeWebhooksRequest(
      client.actorId,
      request,
    );
  },
);
