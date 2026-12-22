import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { PortLeaseService } from "./service.js";
import type { PortLeaseRequest, PortLeaseResult } from "./store/index.js";

type Services = {
  readonly portLeases?: PortLeaseService;
  readonly profile: string;
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Port leases require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator.
 * Session-bound worker credentials arrive with S18; until then an attached
 * principal cannot lease ports.
 */
export const executePortLeaseRequest = Effect.fn("PortLease.executeRequest")(
  function* (
    services: Services,
    request: PortLeaseRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<PortLeaseResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    if (services.portLeases === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node does not lease ports.",
        ),
      );
    return yield* services.portLeases.execute(
      { actorId: client.actorId, principalId: client.principal.id },
      request,
    );
  },
);
