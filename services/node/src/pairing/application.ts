import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { normalizePanelOrigin } from "@maiaos/agent/config";
import type {
  InvocationContextShowResult,
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  showAuthenticatedClientContext,
  showPairedPersonContext,
} from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  installedPanelDirectory,
  makePanelAssets,
} from "../runtime/node-api/panel/index.js";
import {
  makePairingCredentialRequestExecutor,
  type PairingCredentialExecutorInput,
} from "../runtime/node-api/request/index.js";
import { CurrentNodeSettings } from "../settings/index.js";

import type { PairingDatabaseOperations } from "./database-operations.js";
import { digestPairingSecret, panelSessionSecret } from "./store.js";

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
  person: InvocationContextShowResult,
) =>
  makePairingCredentialRequestExecutor({
    delegate,
    person,
    redeem: database.redeemPairing,
    resolve: database.resolvePairingSecret,
  });

const invalid = (message: string) => () =>
  makeNodeRuntimeError("authentication_failed", message);

/** The live role and expiry of a pairing's credential, by its digest; a code, or a revoked, expired or unknown secret, fails. */
const liveCredential =
  (database: PairingDatabaseOperations, refusal: () => NodeRuntimeError) =>
  (digest: string) =>
    Effect.flatMap(database.resolvePairingDigest(digest), (principal) =>
      principal.kind === "credential"
        ? Effect.succeed({
            expiresAt: principal.expiresAt,
            role: principal.role,
          })
        : Effect.fail(refusal()),
    );

/**
 * A paired client's credential, as its subscription to the observation socket
 * presents it: the same live check as each of its requests.
 */
export const resolvePairedCredential =
  (database: PairingDatabaseOperations) => (secret: string) =>
    liveCredential(
      database,
      invalid("The pairing credential is not valid."),
    )(digestPairingSecret(secret));

/**
 * The local web panel's sessions (#389) in the pairing store: a sign-in
 * redeems a one-time code, a session is the digest of its two halves, and an
 * operation runs with the pairing's role through the same gate as a paired
 * client's credential.
 */
export const makePanelSessions = (
  database: PairingDatabaseOperations,
  delegate: PairingCredentialExecutorInput["delegate"],
  person: InvocationContextShowResult,
) => ({
  end: database.endPanelSession,
  execute: makePairingCredentialRequestExecutor({
    delegate,
    person,
    redeem: database.redeemPairing,
    resolve: database.resolvePairingDigest,
  }),
  key: (cookie: string, session: string) =>
    digestPairingSecret(panelSessionSecret(cookie, session)),
  resolve: liveCredential(database, invalid("The panel session is not valid.")),
  start: database.startPanelSession,
});

/**
 * The one extra origin the panel admits, from `node.panel_origin`, in the form
 * a browser sends. The settings schema already refuses a value that is not one
 * HTTPS origin; this read fails the start too when a caller provided settings
 * without that check, so a bad value never leaves the panel on its own origin
 * in silence.
 */
const configuredPanelOrigin = Effect.gen(function* () {
  const { panelOrigin } = yield* CurrentNodeSettings;
  if (panelOrigin === undefined) return;
  const origin = normalizePanelOrigin(panelOrigin);
  if (origin === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "node.panel_origin must be one https origin, as `https://host` or `https://host:port`.",
      ),
    );
  return origin;
});

/**
 * What a paired client and the local web panel reach: the operator's
 * operations, each behind the gate of the pairing's role, as the person who
 * paired them.
 */
export const pairedClientServices = Effect.fn("Pairing.pairedClientServices")(
  function* (
    database: PairingDatabaseOperations,
    delegate: PairingCredentialExecutorInput["delegate"],
  ) {
    const origin = yield* configuredPanelOrigin;
    const person = yield* showPairedPersonContext();
    return {
      executePairingRequest: makePairingRequestExecutor(
        database,
        delegate,
        person,
      ),
      panel: {
        assets: yield* installedPanelDirectory.pipe(
          Effect.flatMap(makePanelAssets),
          Effect.provide([NodeFileSystem.layer, NodePath.layer]),
        ),
        ...(origin === undefined ? {} : { origin }),
        sessions: makePanelSessions(database, delegate, person),
      },
      resolvePairedCredential: resolvePairedCredential(database),
    };
  },
);
