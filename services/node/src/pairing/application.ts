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
import {
  makePairingCredentialRequestExecutor,
  type PairingCredentialExecutorInput,
} from "../runtime/node-api/request/index.js";

import type { PairingDatabaseOperations } from "./database-operations.js";

export type PairingRequestServices = {
  readonly database: PairingDatabaseOperations;
  readonly profile: string;
};

type PairingRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `node.pairing.${string}` }
>;
type PairingResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `node.pairing.${string}` }
>;

const run = (
  database: PairingDatabaseOperations,
  actorId: string,
  request: Exclude<PairingRequest, { readonly method: "node.pairing.redeem" }>,
): Effect.Effect<PairingResult, NodeRuntimeError> => {
  switch (request.method) {
    case "node.pairing.show":
      return Effect.map(database.showPairings, (pairings) => ({
        method: request.method,
        pairings,
      }));
    case "node.pairing.preview":
      return Effect.map(
        database.previewPairing(actorId, request.parameters),
        (preview) => ({ ...preview, method: request.method }),
      );
    case "node.pairing.confirm":
      return Effect.map(
        database.confirmPairing(actorId, request.parameters),
        (receipt) => ({ ...receipt, method: request.method }),
      );
  }
};

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Pairing requires an authenticated operator without an Invocation attachment.",
  );

const redeemWithCode = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A pairing code is redeemed by the client that holds it, with Authorization: Maia-Pairing.",
  );

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person, on loopback. Showing, previewing and confirming a pairing need that
 * operator; an attached principal is never upgraded. A redemption never
 * arrives here: the client's code authenticates it.
 */
export const executePairingRequest = Effect.fn("Pairing.executeRequest")(
  function* (
    services: PairingRequestServices,
    request: PairingRequest,
    invocationCredential?: Uint8Array,
  ): Effect.fn.Return<PairingResult, NodeRuntimeError> {
    if (request.method === "node.pairing.redeem")
      return yield* Effect.fail(redeemWithCode());
    if (invocationCredential !== undefined)
      return yield* Effect.fail(operatorRequired());
    const client = yield* showAuthenticatedClientContext(services.profile);
    if (client.attachmentUsed || client.principal.kind !== "client")
      return yield* Effect.fail(operatorRequired());
    return yield* run(services.database, client.actorId, request);
  },
);

/**
 * The requests a paired client makes with its code or its credential: the
 * Node's own store resolves the secret and redeems the code, and `delegate`
 * runs what the credential's role admits as the Node's operator.
 */
export const makePairingRequestExecutor = (
  database: PairingDatabaseOperations,
  delegate: PairingCredentialExecutorInput["delegate"],
) =>
  makePairingCredentialRequestExecutor({
    delegate,
    redeem: database.redeemPairing,
    resolve: database.resolvePairingSecret,
  });
