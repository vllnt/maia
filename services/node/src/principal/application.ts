import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { PrincipalDatabaseOperations } from "./database-operations.js";

export type PrincipalRequestServices = {
  readonly database: PrincipalDatabaseOperations;
  readonly profile: string;
};

type PrincipalRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.principal.${string}` }
>;
type PrincipalResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.principal.${string}` }
>;

const run = (
  database: PrincipalDatabaseOperations,
  actorId: string,
  request: PrincipalRequest,
): Effect.Effect<PrincipalResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.principal.show":
      return Effect.map(database.showPrincipals, (principals) => ({
        method: request.method,
        principals,
      }));
    case "node.principal.preview":
      return Effect.map(
        database.previewPrincipal(actorId, request.parameters),
        (preview) => ({ ...preview, method: request.method }),
      );
    case "node.principal.confirm":
      return Effect.map(
        database.confirmPrincipal(actorId, request.parameters),
        (receipt) => ({ ...receipt, method: request.method }),
      );
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Bot principals require an authenticated operator without an Invocation attachment.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person, on loopback. Showing, previewing and confirming a bot need that
 * operator; an attached principal, a paired client, a coordinator and a bot
 * are never upgraded.
 */
export const executePrincipalRequest = Effect.fn("Principal.executeRequest")(
  function* (
    services: PrincipalRequestServices,
    request: PrincipalRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<PrincipalResult, NodeRuntimeError> {
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(services.database, client.actorId, request);
  },
);
