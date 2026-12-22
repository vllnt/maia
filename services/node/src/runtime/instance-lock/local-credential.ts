import { randomBytes } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open, unlink } from "node:fs/promises";

import {
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeTokenSchema,
} from "@maiaos/protocol";
import { Context, Effect, Layer } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../errors/index.js";

import type { ResolvedProfilePaths } from "./profile-paths.js";

export type LocalCredentialResource = {
  readonly release: Effect.Effect<void>;
  readonly token: string;
};

const errorHasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const removeCredential = async (path: string): Promise<void> => {
  let metadata;
  try {
    metadata = await lstat(path);
  } catch (error) {
    if (errorHasCode(error, "ENOENT")) return;
    throw error;
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia local credential path is unsafe.",
    );
  }
  if (
    typeof process.getuid === "function" &&
    metadata.uid !== process.getuid()
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia local credential belongs to another user.",
    );
  }
  await unlink(path);
};

const releaseCredential = (path: string) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "resource_cleanup_failed",
        "Credential cleanup failed.",
      ),
    try: () => removeCredential(path),
  }).pipe(
    Effect.catch((error) =>
      Effect.logError(
        "maia.node.credential_cleanup_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

const openCredential = async (path: string) => {
  try {
    return await open(path, "wx", 0o600);
  } catch (error) {
    if (!errorHasCode(error, "EEXIST")) throw error;
    await removeCredential(path);
    return open(path, "wx", 0o600);
  }
};

const createCredential = async (
  path: string,
): Promise<LocalCredentialResource> => {
  const token = localNodeTokenSchema.parse(
    randomBytes(32).toString("base64url"),
  );
  const handle = await openCredential(path);
  try {
    // Maia creates this process-owned secret on every start. Closing the handle
    // exposes the complete token to clients, and crash recovery removes stale
    // files. A durability flush adds latency without protecting durable state.
    await handle.writeFile(`${token}\n`, "utf8");
    if (process.platform !== "win32") await handle.chmod(0o600);
  } finally {
    await handle.close();
  }
  return { release: releaseCredential(path), token };
};

const acquire = Effect.fn("LocalCredential.acquire")(function* (
  paths: ResolvedProfilePaths,
): Effect.fn.Return<LocalCredentialResource, NodeRuntimeError> {
  return yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "Could not create the Maia local credential.",
      ),
    try: () => createCredential(paths.credentialPath),
  });
});

const CREDENTIAL_FILE_BYTES = LOCAL_NODE_TOKEN_LENGTH + 1;
const PRIVATE_MODE_MASK = 0o077;
const NEWLINE = 10;

const unreadable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Maia local credential is unavailable or unsafe.",
  );

const privateCredentialFile = (metadata: BigIntStats): boolean =>
  metadata.isFile() &&
  metadata.nlink === 1n &&
  metadata.size === BigInt(CREDENTIAL_FILE_BYTES) &&
  (typeof process.getuid !== "function" ||
    metadata.uid === BigInt(process.getuid())) &&
  (process.platform === "win32" ||
    (Number(metadata.mode) & PRIVATE_MODE_MASK) === 0);

const readOpenedCredential = (handle: FileHandle) =>
  Effect.gen(function* () {
    const metadata = yield* Effect.tryPromise({
      catch: unreadable,
      try: () => handle.stat({ bigint: true }),
    });
    if (!privateCredentialFile(metadata))
      return yield* Effect.fail(unreadable());
    const bytes = Buffer.alloc(CREDENTIAL_FILE_BYTES + 1);
    return yield* Effect.tryPromise({
      catch: unreadable,
      try: () => handle.read(bytes, 0, bytes.byteLength, 0),
    }).pipe(
      Effect.flatMap(({ bytesRead }) =>
        bytesRead === CREDENTIAL_FILE_BYTES &&
        bytes[CREDENTIAL_FILE_BYTES - 1] === NEWLINE
          ? Effect.try({
              catch: unreadable,
              try: () =>
                localNodeTokenSchema.parse(
                  bytes.toString("utf8", 0, LOCAL_NODE_TOKEN_LENGTH),
                ),
            })
          : Effect.fail(unreadable()),
      ),
      Effect.ensuring(Effect.sync(() => bytes.fill(0))),
    );
  });

/**
 * Reads the running Node's bearer credential with a no-follow, bounded,
 * owner-checked read. A process of the same OS user on the same host
 * uses it: the SSH bridge forwards requests to the loopback API with it, so
 * the credential never leaves the host.
 */
export const readLocalCredential = (
  path: string,
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: unreadable,
      try: () =>
        open(
          path,
          process.platform === "win32"
            ? constants.O_RDONLY
            : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        ),
    }),
    readOpenedCredential,
    (handle) => Effect.promise(() => handle.close()),
  );

export class LocalCredential extends Context.Service<
  LocalCredential,
  { readonly acquire: typeof acquire }
>()("@maiaos/node/runtime/LocalCredential") {
  static readonly layer = Layer.succeed(
    LocalCredential,
    LocalCredential.of({ acquire }),
  );
}
