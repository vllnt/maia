import { dirname } from "node:path";

import {
  type LocalNodeStatusResult,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiEndpointSchema,
  nodeApiLoopbackEndpointSchema,
  type PairingRedeemResult,
} from "@maiaos/protocol";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { LocalNodeEffectClient } from "../client/effect.js";
import { MaiaClientError } from "../request/index.js";

import { newMessageId } from "./discovery.js";
import { createNodeApiEffectClient, resolveCredential } from "./http.js";

/**
 * What an executor Session's launch environment hands it: its own
 * credential (`MAIA_SESSION_CREDENTIAL`) and the Node's exact loopback
 * origin (`MAIA_NODE_ORIGIN`). It needs no profile, descriptor or bearer.
 */
export type SessionNodeApiEffectOptions = {
  readonly credential: string;
  readonly origin: string;
};

/** A Node API connection that acts as one Session, within its role. */
export type SessionNodeApiEffectConnection = {
  readonly client: LocalNodeEffectClient;
  readonly status: LocalNodeStatusResult;
};

const invalidOrigin = () =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node origin of this Session is invalid.",
  );

const sessionEndpoint = (origin: string) =>
  Effect.try({
    catch: invalidOrigin,
    try: () =>
      nodeApiLoopbackEndpointSchema.parse({
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      }),
  });

/**
 * Connects to the Node as the Session that holds the credential and proves
 * the Node answers with an authenticated `node.status`. The Node admits
 * the operations of the Session's role and refuses the rest.
 */
export const connectSessionNodeApiEffect = (
  options: SessionNodeApiEffectOptions,
): Effect.Effect<
  SessionNodeApiEffectConnection,
  MaiaClientError,
  Crypto.Crypto
> =>
  Effect.gen(function* () {
    const endpoint = yield* sessionEndpoint(options.origin);
    const client = createNodeApiEffectClient({
      authorizationScheme: "session",
      credential: options.credential,
      endpoint,
    });
    const messageId = yield* newMessageId("discovery");
    const status = yield* client.status({ messageId });
    return { client, status };
  });

/**
 * What a paired client holds: the credential its pairing redeemed and the
 * Node's exact origin, loopback or private-network reach. It needs no profile.
 */
export type PairedNodeApiEffectOptions = {
  readonly credential: string;
  readonly origin: string;
};

/** A Node API connection that acts as one paired client, within its role. */
export type PairedNodeApiEffectConnection = {
  readonly client: LocalNodeEffectClient;
  readonly status: LocalNodeStatusResult;
};

/** What a redemption reports: everything but the credential, which lives in the file alone. */
export type PairingRedeemSaved = Omit<PairingRedeemResult, "credential">;

export type PairingRedeemEffectOptions = {
  readonly clientId: string;
  /** The one-time code the person who paired this client read out. */
  readonly code: string;
  /** A fresh command ID by default; a caller that retries names its own. */
  readonly commandId?: string;
  /** A new file for the owner to read; a path that exists already fails. */
  readonly credentialPath: string;
  readonly origin: string;
};

const invalidRequest = (message: string) =>
  new MaiaClientError("invalid_request", message);

const pairedEndpoint = (origin: string) =>
  Effect.try({
    catch: () =>
      invalidRequest("The Maia Node origin of this pairing is invalid."),
    try: () =>
      nodeApiEndpointSchema.parse({
        observationPath: NODE_API_OBSERVATION_PATH,
        operationPath: NODE_API_OPERATION_PATH,
        origin,
        transport: "http-websocket",
      }),
  });

/**
 * Connects to the Node as the paired client that holds the credential and
 * proves the Node answers with an authenticated `node.status`. The Node admits
 * the operations of the credential's role and refuses the rest.
 */
export const connectPairedNodeApiEffect = (
  options: PairedNodeApiEffectOptions,
): Effect.Effect<
  PairedNodeApiEffectConnection,
  MaiaClientError,
  Crypto.Crypto
> =>
  Effect.gen(function* () {
    const endpoint = yield* pairedEndpoint(options.origin);
    const client = createNodeApiEffectClient({
      authorizationScheme: "pairing",
      credential: options.credential,
      endpoint,
    });
    const messageId = yield* newMessageId("discovery");
    const status = yield* client.status({ messageId });
    return { client, status };
  });

const GROUP_OR_OTHER_WRITE = 0o022;
const PRIVATE_FILE_MODE = 0o600;

/** A code the Node could never accept fails here, before a file or a request. */
const requireWellFormedCode = (code: string) =>
  Effect.mapError(resolveCredential(code), () =>
    invalidRequest("The pairing code is not valid."),
  );

/** Creates the empty file with the owner's access alone: the path must be new, in a directory no other user can write. */
const reserveCredentialFile = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* files.stat(dirname(path));
    if (
      directory.type !== "Directory" ||
      (directory.mode & GROUP_OR_OTHER_WRITE) !== 0
    )
      return yield* Effect.fail("unsafe directory");
    yield* files.writeFileString(path, "", {
      flag: "wx",
      mode: PRIVATE_FILE_MODE,
    });
  }).pipe(
    Effect.mapError(() =>
      invalidRequest(
        "The credential file cannot be created: its directory must exist, close to other users and not hold the path already.",
      ),
    ),
  );

const discardCredentialFile = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* files.remove(path, { force: true });
  }).pipe(Effect.ignore);

const redeemCredential = (options: PairingRedeemEffectOptions) =>
  Effect.gen(function* () {
    const client = createNodeApiEffectClient({
      authorizationScheme: "pairing",
      credential: options.code,
      endpoint: yield* pairedEndpoint(options.origin),
    });
    const messageId = yield* newMessageId("pairing");
    const commandId = options.commandId ?? (yield* newMessageId("command"));
    return yield* client.redeemPairing(
      { clientId: options.clientId, commandId },
      { messageId },
    );
  });

/** The Node redeemed the code, so a credential this client does not hold needs a new pairing. */
const lostCredential = (message: string) =>
  new MaiaClientError("outcome_unknown", message);

const saveCredential = (
  path: string,
  saved: PairingRedeemSaved,
  credential: string | undefined,
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    if (credential === undefined)
      return yield* Effect.fail(
        lostCredential(
          `The Node returned no credential for ${saved.pairingId}.`,
        ),
      );
    yield* files
      .writeFileString(path, `${credential}\n`)
      .pipe(
        Effect.mapError(() =>
          lostCredential(
            `The credential could not be saved: ask for pairing ${saved.pairingId} to be revoked and pair again.`,
          ),
        ),
      );
  });

/**
 * Redeems a one-time code and writes the credential to a new file the owner
 * alone can read. The credential goes into that file and nowhere else: the
 * caller gets the result without it. The file exists before the request, so a
 * bad path never uses up the code, and it goes again when the redemption fails.
 */
export const redeemPairingToFileEffect = (
  options: PairingRedeemEffectOptions,
): Effect.Effect<
  PairingRedeemSaved,
  MaiaClientError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const { code, credentialPath } = options;
    yield* requireWellFormedCode(code);
    yield* reserveCredentialFile(credentialPath);
    const { credential, ...saved } = yield* redeemCredential(options);
    yield* saveCredential(credentialPath, saved, credential);
    return saved;
  }).pipe(Effect.tapError(() => discardCredentialFile(options.credentialPath)));
