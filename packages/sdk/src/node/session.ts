import { dirname } from "node:path";

import {
  type LocalNodeStatusResult,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  nodeApiEndpointSchema,
  nodeApiLoopbackEndpointSchema,
  type PairingRedeemResult,
} from "@maiaos/protocol";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import type { LocalNodeEffectClient } from "../client/effect.js";
import { MaiaClientError } from "../request/index.js";

import { attachSessionAt } from "./attach.js";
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

const GROUP_OR_OTHER_WRITE = 0o022;
const PRIVATE_FILE_MODE = 0o600;

/** A code the Node could never accept fails here, before a file or a request. */
const requireWellFormedCode = (code: string) =>
  Effect.mapError(resolveCredential(code), () =>
    invalidRequest("The pairing code is not valid."),
  );

/** Whether this user owns the entry; a platform without user IDs has no other owner to tell apart. */
const ownedByThisUser = (info: FileSystem.File.Info) =>
  typeof process.getuid !== "function" ||
  Option.getOrUndefined(info.uid) === process.getuid();

/**
 * Creates the empty file with the owner's access alone and keeps it open: the
 * path must be new, in a directory this user owns and no other user can write.
 */
const reserveCredentialFile = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* files.stat(dirname(path));
    if (
      directory.type !== "Directory" ||
      (directory.mode & GROUP_OR_OTHER_WRITE) !== 0 ||
      !ownedByThisUser(directory)
    )
      return yield* Effect.fail("unsafe directory");
    return yield* files.open(path, { flag: "wx", mode: PRIVATE_FILE_MODE });
  }).pipe(
    Effect.mapError(() =>
      invalidRequest(
        "The credential file cannot be created: its directory must exist, belong to you, be closed to other users and not hold the path already.",
      ),
    ),
  );

/**
 * Whether the path still names the file this run created: no link, and the
 * device and inode of the open handle. A path this check cannot read is not
 * it, and neither is a file whose inode the platform reports as absent or 0.
 */
const namesReservedFile = (path: string, file: FileSystem.File) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* Effect.flip(files.readLink(path));
    const reserved = yield* file.stat;
    const named = yield* files.stat(path);
    const inode = Option.getOrUndefined(reserved.ino);
    return (
      inode !== undefined &&
      inode > 0 &&
      inode === Option.getOrUndefined(named.ino) &&
      reserved.dev === named.dev
    );
  }).pipe(Effect.orElseSucceed(() => false));

/** Removes the path while it still names the file this run created, and leaves anything else there. */
const discardReservedFile = (path: string, file: FileSystem.File) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    if (yield* namesReservedFile(path, file)) yield* files.remove(path);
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

/**
 * Writes the credential through the handle of the reserved file, never by its
 * path, flushes it to disk and tells whether the path names that file
 * afterwards.
 */
const writeCredential = (
  path: string,
  file: FileSystem.File,
  credential: string,
) =>
  file.writeAll(new TextEncoder().encode(`${credential}\n`)).pipe(
    Effect.andThen(file.sync),
    Effect.andThen(namesReservedFile(path, file)),
    Effect.orElseSucceed(() => false),
  );

const redeemIntoReservedFile = (
  options: PairingRedeemEffectOptions,
  file: FileSystem.File,
) =>
  Effect.gen(function* () {
    const { credential, ...saved } = yield* redeemCredential(options);
    if (credential === undefined)
      return yield* Effect.fail(
        lostCredential(
          `The Node returned no credential for ${saved.pairingId}.`,
        ),
      );
    if (!(yield* writeCredential(options.credentialPath, file, credential)))
      return yield* Effect.fail(
        lostCredential(
          `The credential could not be saved: ask for pairing ${saved.pairingId} to be revoked and pair again.`,
        ),
      );
    return saved;
  });

/**
 * Redeems a one-time code and writes the credential to a new file the owner
 * alone can read. The credential goes into that file and nowhere else: the
 * caller gets the result without it. The file exists before the request, so a
 * bad path never uses up the code. The run keeps the file open from its
 * creation to the last write. A run that fails, dies or stops midway removes
 * the path while it still names that file; a run that created no file, or
 * whose file another one replaced, removes nothing.
 */
export const redeemPairingToFileEffect = (
  options: PairingRedeemEffectOptions,
): Effect.Effect<
  PairingRedeemSaved,
  MaiaClientError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const { code, credentialPath } = options;
    yield* requireWellFormedCode(code);
    return yield* Effect.acquireUseRelease(
      reserveCredentialFile(credentialPath),
      (file) => redeemIntoReservedFile(options, file),
      (file, exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : discardReservedFile(credentialPath, file),
    );
  }).pipe(Effect.scoped);
