import type { FileHandle } from "node:fs/promises";
import { mkdtemp, open, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, type Scope } from "effect";

import { asNodeRuntimeError, type NodeRuntimeError } from "../../errors.js";

import type { InvocationAttachmentNativeLease } from "./invocation-attachment-launch.js";

export const INVOCATION_ATTACHMENT_CREDENTIAL_BYTES = 32;

const leaseError = (error: unknown): NodeRuntimeError =>
  asNodeRuntimeError(
    error,
    "transport_failed",
    "The protected Invocation attachment handle could not be created.",
  );

const ignoreCleanupError = (): undefined => undefined;

const closeHandle = (handle: FileHandle): Promise<void> =>
  handle.close().catch(ignoreCleanupError);

const createAnonymousHandle = async (
  credential: Uint8Array,
): Promise<FileHandle> => {
  const copied = Buffer.from(credential);
  const directory = await mkdtemp(join(tmpdir(), "maia-ic1-"));
  const path = join(directory, "attachment");
  try {
    const handle = await open(path, "wx+", 0o600);
    try {
      await handle.write(copied, 0, copied.byteLength, 0);
      await unlink(path);
      await rmdir(directory);
      return handle;
    } catch (error) {
      await closeHandle(handle);
      throw error;
    }
  } finally {
    copied.fill(0);
    await unlink(path).catch(ignoreCleanupError);
    await rmdir(directory).catch(ignoreCleanupError);
  }
};

export const openInvocationAttachmentNativeLease = Effect.fn(
  "ProcessResourceManager.openInvocationAttachmentNativeLease",
)(function* (
  credential: Uint8Array,
): Effect.fn.Return<
  InvocationAttachmentNativeLease,
  NodeRuntimeError,
  Scope.Scope
> {
  if (credential.byteLength !== INVOCATION_ATTACHMENT_CREDENTIAL_BYTES) {
    return yield* Effect.fail(leaseError(new Error("credential size invalid")));
  }
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      catch: leaseError,
      try: () => createAnonymousHandle(credential),
    }),
    (handle) => Effect.promise(() => closeHandle(handle)).pipe(Effect.asVoid),
  ).pipe(
    Effect.map((handle) => ({
      close: Effect.promise(() => closeHandle(handle)).pipe(Effect.asVoid),
      descriptor: handle.fd,
    })),
  );
});
