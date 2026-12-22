import { createHash } from "node:crypto";
import type { Stats } from "node:fs";

import { Data, Effect, type FileSystem, type PlatformError } from "effect";

/**
 * Why a credential operation failed. `missing` names a directory that
 * vanished; `unsafe` names an entry that is not a private regular file or
 * directory of this user; `io` names a failed call.
 */
export type CredentialFileProblem = "io" | "missing" | "unsafe";

export class CredentialFileFailure extends Data.TaggedError(
  "CredentialFileFailure",
)<{ readonly problem: CredentialFileProblem }> {}

export const fail = (problem: CredentialFileProblem): CredentialFileFailure =>
  new CredentialFileFailure({ problem });

/** A credential of the largest secret takes about 3 KiB; a larger file is not one. */
export const MAXIMUM_CREDENTIAL_BYTES = 4096;

const CREDENTIAL_SUFFIX = ".cred";

/** The name of a publication in flight: the final name, a random suffix and `.tmp`. */
export const TEMPORARY_NAME = /^[\da-f]{64}\.cred\.[\da-f-]{36}\.tmp$/u;

/** The file that holds one secret, named by a digest so no secret name reaches the disk. */
export const credentialFileName = (account: string): string =>
  `${createHash("sha256").update(account).digest("hex")}${CREDENTIAL_SUFFIX}`;

/**
 * The platform cannot cancel a write, sync or link once it submits the call.
 * An interrupt that lands during one waits for the call to settle, so a
 * descriptor never closes under a pending call.
 */
export const native = <TValue, TError, TContext>(
  call: Effect.Effect<TValue, TError, TContext>,
) => Effect.uninterruptible(call);

export const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;

export const lift = <TValue>(attempt: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: () => fail("io"), try: attempt });

const ownedByUser = (metadata: Stats): boolean =>
  typeof process.getuid !== "function" || metadata.uid === process.getuid();

export const isPrivateDirectory = (metadata: Stats): boolean =>
  metadata.isDirectory() &&
  ownedByUser(metadata) &&
  (metadata.mode & 0o077) === 0;

export const isPrivateFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  ownedByUser(metadata) &&
  (metadata.mode & 0o777) === 0o600 &&
  metadata.nlink === 1 &&
  metadata.size <= MAXIMUM_CREDENTIAL_BYTES;

export const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

/** Creates the directory private to this user; an existing directory gets a check, not a change. */
export const createDirectory = (
  fileSystem: FileSystem.FileSystem,
  path: string,
) =>
  fileSystem.makeDirectory(path, { mode: 0o700 }).pipe(
    Effect.catchIf(isAlreadyExists, () => Effect.void),
    Effect.mapError(() => fail("io")),
  );

/** A credential failure keeps its problem; any other failure is a failed call. */
export const asFailure = (error: unknown): CredentialFileFailure =>
  error instanceof CredentialFileFailure ? error : fail("io");
