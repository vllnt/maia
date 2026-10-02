import { randomBytes } from "node:crypto";
import { lstat, open, unlink } from "node:fs/promises";

import { localNodeTokenSchema } from "@maiaos/protocol";
import { Context, Effect, Layer } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "./errors/index.js";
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

export class LocalCredential extends Context.Service<
  LocalCredential,
  { readonly acquire: typeof acquire }
>()("@maiaos/node/runtime/LocalCredential") {
  static readonly layer = Layer.succeed(
    LocalCredential,
    LocalCredential.of({ acquire }),
  );
}
