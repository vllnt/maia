import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import { confirmAdoption, previewAdoption } from "./adoption/index.js";
import {
  confirmDetach,
  type DetachServices,
  previewDetach,
} from "./claim/index.js";
import type { DiscoveryRequest, DiscoveryResult } from "./contract.js";
import {
  type DiscoveryServices,
  listDiscoveredSessions,
  readSessionHistory,
  searchSessionHistory,
} from "./sessions/index.js";

export type DiscoveryRequestServices = DetachServices &
  DiscoveryServices & {
    readonly profile: string;
  };

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Native sessions and adoption belong to the Node's operator.",
  );

/** The operator's actor; a Maia-launched worker carries a credential and fails. */
const requireOperator = Effect.fn("Discovery.requireOperator")(function* (
  profile: string,
  invocationCredential: Uint8Array | undefined,
) {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(profile);
  if (client.attachmentUsed || client.principal.kind !== "client")
    return yield* Effect.fail(operatorRequired());
  return client.actorId;
});

const dispatch = (
  services: DiscoveryRequestServices,
  request: DiscoveryRequest,
  actorId: string,
): Effect.Effect<DiscoveryResult, NodeRuntimeError> => {
  switch (request.method) {
    case "discovery.sessions.list":
      return listDiscoveredSessions(services, request.parameters);
    case "session.adopt.confirm":
      return confirmAdoption(services, actorId, request.parameters);
    case "session.adopt.preview":
      return previewAdoption(services, actorId, request.parameters);
    case "session.detach.confirm":
      return confirmDetach(services, actorId, request.parameters);
    case "session.detach.preview":
      return previewDetach(services, actorId, request.parameters);
    case "session.history.read":
      return readSessionHistory(services, request.parameters);
    case "session.history.search":
      return searchSessionHistory(services, request.parameters);
  }
};

/**
 * Native session discovery, history, adoption and detach serve the Node's operator:
 * a person through the CLI or Desktop, or their coordinator over MCP. Read access to history grants no disclosure, so workers get none.
 */
export const executeDiscoveryRequest = (
  services: DiscoveryRequestServices,
  request: DiscoveryRequest,
  invocationCredential?: Uint8Array,
): Effect.Effect<DiscoveryResult, NodeRuntimeError> =>
  requireOperator(services.profile, invocationCredential).pipe(
    Effect.flatMap((actorId) => dispatch(services, request, actorId)),
  );
