import {
  type LocalNodeStatusResult,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiEndpointSchema,
  nodeApiLoopbackEndpointSchema,
} from "@maiaos/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type { LocalNodeEffectClient } from "../../client/effect.js";
import { MaiaClientError } from "../../request/index.js";
import { newMessageId } from "../discovery/index.js";
import { createNodeApiEffectClient, resolveCredential } from "../http/index.js";

import { attachSessionAt } from "./attach.js";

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
  SecureRandom.SecureRandom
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

/** A Session credential file holds one 43-character credential and a line break. */
const SESSION_CREDENTIAL_FILE_MAX_BYTES = 128;

/** Read and write for the owner alone: any group or other bit refuses the file. */
const GROUP_OR_OTHER_ACCESS = 0o077;

const sessionFileRefused = () =>
  new MaiaClientError(
    "invalid_request",
    "The Session credential file must be a regular file of yours that no other user can read or write.",
  );

/**
 * The credential a Session's credential file holds now (D-478). The Node
 * writes it with mode 0600 and replaces it at half its lifetime, so a caller
 * reads it again for every request. The reader refuses a link, a file another
 * user owns, one with any group or other permission bit, or one larger than a
 * credential before reading it; the error names neither path nor content.
 */
export const readSessionCredentialFileEffect = (
  path: string,
): Effect.Effect<string, MaiaClientError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* Effect.flip(files.readLink(path));
    const info = yield* files.stat(path);
    if (
      info.type !== "File" ||
      (info.mode & GROUP_OR_OTHER_ACCESS) !== 0 ||
      !ownedByThisUser(info) ||
      Number(info.size) > SESSION_CREDENTIAL_FILE_MAX_BYTES
    )
      return yield* Effect.fail(sessionFileRefused());
    return (yield* files.readFileString(path)).trim();
  }).pipe(
    Effect.mapError((error) =>
      error instanceof MaiaClientError ? error : sessionFileRefused(),
    ),
  );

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
  /** One Session's frames over the Node's observation socket, as this paired client; the Node admits the operator role alone. */
  readonly attachSession: ReturnType<typeof attachSessionAt>;
  readonly client: LocalNodeEffectClient;
  readonly status: LocalNodeStatusResult;
};

export const invalidRequest = (message: string) =>
  new MaiaClientError("invalid_request", message);

export const pairedEndpoint = (origin: string) =>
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
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const endpoint = yield* pairedEndpoint(options.origin);
    yield* Effect.mapError(resolveCredential(options.credential), () =>
      invalidRequest("The paired credential is not valid."),
    );
    const client = createNodeApiEffectClient({
      authorizationScheme: "pairing",
      credential: options.credential,
      endpoint,
    });
    const messageId = yield* newMessageId("discovery");
    const status = yield* client.status({ messageId });
    return {
      attachSession: attachSessionAt(endpoint, options.credential),
      client,
      status,
    };
  });

/** Whether this user owns the entry; a platform without user IDs has no other owner to tell apart. */
export const ownedByThisUser = (info: FileSystem.File.Info) =>
  typeof process.getuid !== "function" ||
  Option.getOrUndefined(info.uid) === process.getuid();
