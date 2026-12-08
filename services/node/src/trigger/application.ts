import {
  localNodeRequestPayloadSchema,
  type TriggerOrigin,
} from "@maiaos/protocol";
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

/** Who a trigger request acts as, and the origin a create arms with. */
export type TriggerActor = {
  readonly actorId: string;
  readonly origin: TriggerOrigin;
};

/**
 * One decoded trigger request as the actor; a create arms with its origin.
 * The caller already authorized the actor: the operator path passes
 * `person`, a Session's own path `agent`.
 */
export const executeTriggerRequestAs = (
  database: TriggerRequestServices["database"],
  { actorId, origin }: TriggerActor,
  request: TriggerRequest,
): Effect.Effect<TriggerResult, NodeRuntimeError> =>
  decodeRequest(request).pipe(
    Effect.flatMap((decoded) =>
      database.executeTriggerRequest(actorId, decoded, origin),
    ),
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. This path needs that operator; a Session reaches its own
 * triggers through its Session credential's own path instead. The Node
 * refuses a Session's own credential and an attached principal here, and
 * never upgrades either.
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
    return yield* executeTriggerRequestAs(
      services.database,
      { actorId: client.actorId, origin: "person" },
      request,
    );
  },
);
