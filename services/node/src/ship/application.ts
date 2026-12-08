import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ShipRequest, ShipResult, ShipServices } from "./contract.js";
import { confirmMerge, previewMerge } from "./merge.js";
import { confirmShip, previewShip } from "./ship.js";

const personRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Shipping a Session and merging a pull request need a person: an authenticated operator without an Invocation attachment. A Session proposes either, and a person confirms it.",
  );

/** One ship or merge step as an actor the caller authenticated as a person. */
export const executeShipRequestAs = (
  services: ShipServices,
  actorId: string,
  request: ShipRequest,
): Effect.Effect<ShipResult, NodeRuntimeError> => {
  switch (request.method) {
    case "pr.merge.confirm":
      return confirmMerge(services, actorId, request.parameters);
    case "pr.merge.preview":
      return previewMerge(services, actorId, request.parameters);
    case "session.git.ship.confirm":
      return confirmShip(services, actorId, request.parameters);
    case "session.git.ship.preview":
      return previewShip(services, actorId, request.parameters);
  }
};

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. A Session's own credential never ships or merges: it proposes,
 * and the person's approval runs here as that person (B4).
 */
export const executeShipRequest = Effect.fn("Ship.execute")(function* (
  input: { readonly profile: string; readonly services: ShipServices },
  request: ShipRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ShipResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(personRequired());
  const client = yield* showAuthenticatedClientContext(input.profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(personRequired());
  return yield* executeShipRequestAs(input.services, client.actorId, request);
});
