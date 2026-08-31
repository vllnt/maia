import { type BigIntStats, constants } from "node:fs";
import { lstat, open, rename, unlink } from "node:fs/promises";

import {
  type LocalNodeConnectionDescriptor,
  localNodeConnectionDescriptorSchema,
  MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES,
} from "@maiaos/protocol";
import { Context, Effect, Layer } from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "./errors.js";

const PRIVATE_MODE_MASK = 0o077;
const TEMPORARY_SUFFIX = ".tmp";

type FileIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly createdAtNanoseconds: bigint;
  readonly device: bigint;
  readonly inode: bigint;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
};

export type LocalConnectionDescriptorResource = {
  readonly release: Effect.Effect<void>;
};

export type LocalConnectionDescriptorInput = {
  readonly descriptor: LocalNodeConnectionDescriptor;
  readonly path: string;
};

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const validateDescriptorMetadata = (metadata: BigIntStats): void => {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1n ||
    metadata.size > BigInt(MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES) ||
    !ownedByCurrentUser(metadata) ||
    (process.platform !== "win32" &&
      (Number(metadata.mode) & PRIVATE_MODE_MASK) !== 0)
  ) {
    throw makeNodeRuntimeError(
      "path_invalid",
      "The Maia local connection descriptor path is unsafe.",
    );
  }
};

const inspectDescriptor = async (
  path: string,
): Promise<BigIntStats | undefined> => {
  try {
    const metadata = await lstat(path, { bigint: true });
    validateDescriptorMetadata(metadata);
    return metadata;
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
};

const removeExistingDescriptor = async (path: string): Promise<void> => {
  if ((await inspectDescriptor(path)) !== undefined) await unlink(path);
};

const sameIdentity = (metadata: BigIntStats, identity: FileIdentity): boolean =>
  metadata.ctimeNs === identity.changedAtNanoseconds &&
  metadata.birthtimeNs === identity.createdAtNanoseconds &&
  metadata.dev === identity.device &&
  metadata.ino === identity.inode &&
  metadata.mtimeNs === identity.modifiedAtNanoseconds &&
  metadata.size === identity.size;

const removeExactDescriptor = async (
  path: string,
  identity: FileIdentity,
): Promise<void> => {
  const metadata = await inspectDescriptor(path);
  if (metadata === undefined) return;
  if (!sameIdentity(metadata, identity)) {
    throw makeNodeRuntimeError(
      "resource_cleanup_failed",
      "The Maia local connection descriptor changed before cleanup.",
    );
  }
  await unlink(path);
};

const writeTemporaryDescriptor = async (
  path: string,
  content: string,
): Promise<void> => {
  const flags =
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_WRONLY |
    (process.platform === "win32" ? 0 : constants.O_NOFOLLOW);
  const handle = await open(path, flags, 0o600);
  try {
    await handle.writeFile(content, "utf8");
    if (process.platform !== "win32") await handle.chmod(0o600);
    const metadata = await handle.stat({ bigint: true });
    validateDescriptorMetadata(metadata);
  } finally {
    await handle.close();
  }
};

const writeTemporaryDescriptorWithStaleRecovery = async (
  path: string,
  content: string,
): Promise<void> => {
  try {
    await writeTemporaryDescriptor(path, content);
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "EEXIST"
    )) {
      throw error;
    }
    await removeExistingDescriptor(path);
    await writeTemporaryDescriptor(path, content);
  }
};

const encodeDescriptor = (input: LocalConnectionDescriptorInput): string => {
  const descriptor = localNodeConnectionDescriptorSchema.parse(
    input.descriptor,
  );
  const content = `${JSON.stringify(descriptor)}\n`;
  if (
    Buffer.byteLength(content, "utf8") >
    MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES
  ) {
    throw makeNodeRuntimeError(
      "internal_error",
      "The Maia local connection descriptor exceeds its size limit.",
    );
  }
  return content;
};

const installDescriptor = async (
  input: LocalConnectionDescriptorInput,
  temporaryPath: string,
  content: string,
): Promise<FileIdentity> => {
  await writeTemporaryDescriptorWithStaleRecovery(temporaryPath, content);
  await rename(temporaryPath, input.path);
  const metadata = await lstat(input.path, { bigint: true });
  validateDescriptorMetadata(metadata);
  return {
    changedAtNanoseconds: metadata.ctimeNs,
    createdAtNanoseconds: metadata.birthtimeNs,
    device: metadata.dev,
    inode: metadata.ino,
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size,
  };
};

const createDescriptor = async (
  input: LocalConnectionDescriptorInput,
): Promise<FileIdentity> => {
  const content = encodeDescriptor(input);
  const temporaryPath = `${input.path}${TEMPORARY_SUFFIX}`;
  await removeExistingDescriptor(input.path);
  try {
    return await installDescriptor(input, temporaryPath, content);
  } catch (error) {
    await unlink(temporaryPath).catch((cleanupError: unknown) => {
      if (!isMissing(cleanupError)) throw cleanupError;
    });
    throw error;
  }
};

const releaseDescriptor = (path: string, identity: FileIdentity) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "resource_cleanup_failed",
        "The Maia local connection descriptor could not be removed safely.",
      ),
    try: () => removeExactDescriptor(path, identity),
  }).pipe(
    Effect.catch((error) =>
      Effect.logError(
        "maia.node.connection_descriptor_cleanup_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
  );

const acquire = Effect.fn("LocalConnectionDescriptor.acquire")(function* (
  input: LocalConnectionDescriptorInput,
): Effect.fn.Return<LocalConnectionDescriptorResource, NodeRuntimeError> {
  const identity = yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "Could not publish the Maia local connection descriptor.",
      ),
    try: () => createDescriptor(input),
  });
  return { release: releaseDescriptor(input.path, identity) };
});

export class LocalConnectionDescriptor extends Context.Service<
  LocalConnectionDescriptor,
  { readonly acquire: typeof acquire }
>()("@maiaos/node/runtime/LocalConnectionDescriptor") {
  static readonly layer = Layer.succeed(
    LocalConnectionDescriptor,
    LocalConnectionDescriptor.of({ acquire }),
  );
}
