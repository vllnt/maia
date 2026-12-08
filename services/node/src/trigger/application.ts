import { localNodeRequestPayloadSchema } from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { TriggerRequest, TriggerResult } from "./contract.js";
import type { TriggerDatabaseOperations } from "./database-operations.js";

export type TriggerRequestServices = {
  readonly database: Pick<TriggerDatabaseOperations, "executeTriggerRequest">;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Session triggers need an authenticated operator without an Invocation attachment.",
  );

/** The protocol schema owns every bound; a request that fails it never reaches storage. */
const decodeRequest = (
  request: TriggerRequest,
): Effect.Effect<TriggerRequest, NodeRuntimeError> => {
  const parsed = localNodeRequestPayloadSchema.safeParse(request);
  return parsed.success && parsed.data.method.startsWith("trigger.")
    ? Effect.succeed(request)
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The trigger request is invalid.",
        ),
      );
};

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. Until Session tools for triggers land, every trigger operation
 * needs that operator. The Node refuses a Session's own credential and an
 * attached principal, and never upgrades either.
 */
export const executeTriggerRequest = Effect.fn("Trigger.executeRequest")(
  function* (
    services: TriggerRequestServices,
    request: TriggerRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<TriggerResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    const decoded = yield* decodeRequest(request);
    return yield* services.database.executeTriggerRequest(
      client.actorId,
      decoded,
    );
  },
);
