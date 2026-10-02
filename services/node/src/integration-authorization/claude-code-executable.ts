import { createHash, type Hash, randomUUID } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import {
  access,
  chmod,
  type FileHandle,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";

import { parseHarnessSearchPath } from "../harness/installed/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

export type ClaudeCodeExecutableSource = {
  /** The node's PATH, searched in order for `claude`. */
  readonly pathValue: string;
  /** Profile state root; snapshots live under `integrations/claude-code`. */
  readonly stateDirectory: string;
};

const executableName = "claude";
const maximumExecutableBytes = 256 * 1024 * 1024;
const copyChunkBytes = 1024 * 1024;
const privateDirectoryMode = 0o700;
const snapshotMode = 0o500;
const nativeBinaryMagics = new Set([
  "7f454c46",
  "bebafeca",
  "cafebabe",
  "cefaedfe",
  "cffaedfe",
  "feedface",
  "feedfacf",
]);

const unavailable = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The closed-catalog Claude Code integration target is unavailable.",
  );

const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

const lstatIfPresent = async (
  path: string,
): Promise<BigIntStats | undefined> => {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
};

/** The first `claude` on PATH decides; a blocked first match never falls through. */
const findOnPath = async (
  directories: readonly string[],
  index = 0,
): Promise<string> => {
  const directory = directories[index];
  if (directory === undefined) throw unavailable();
  const candidate = join(directory, executableName);
  if ((await lstatIfPresent(candidate)) === undefined) {
    return findOnPath(directories, index + 1);
  }
  return candidate;
};

const requireNativeBinaryHeader = async (path: string): Promise<void> => {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, header.byteLength, 0);
    if (
      bytesRead !== header.byteLength ||
      header.subarray(0, 2).toString("latin1") === "#!" ||
      !nativeBinaryMagics.has(header.toString("hex"))
    ) {
      throw unavailable();
    }
  } finally {
    await handle.close();
  }
};

/** Follows symlinks to one regular, executable Mach-O or ELF file. */
const resolveClaudeExecutable = async (pathValue: string): Promise<string> => {
  const searchPath = parseHarnessSearchPath(pathValue);
  if (searchPath.state === "invalid") throw unavailable();
  const resolved = await realpath(await findOnPath(searchPath.directories));
  const metadata = await stat(resolved, { bigint: true });
  if (
    !metadata.isFile() ||
    metadata.size <= 0n ||
    metadata.size > BigInt(maximumExecutableBytes)
  ) {
    throw unavailable();
  }
  await access(resolved, constants.X_OK);
  await requireNativeBinaryHeader(resolved);
  return resolved;
};

type CopyStreams = {
  readonly hash: Hash;
  readonly input: FileHandle;
  readonly output?: FileHandle;
};

const pumpChunks = async (
  streams: CopyStreams,
  buffer: Buffer,
  position = 0,
): Promise<string> => {
  const { bytesRead } = await streams.input.read(
    buffer,
    0,
    buffer.byteLength,
    position,
  );
  if (bytesRead === 0) return streams.hash.digest("hex");
  if (position + bytesRead > maximumExecutableBytes) throw unavailable();
  const chunk = buffer.subarray(0, bytesRead);
  streams.hash.update(chunk);
  if (streams.output !== undefined) {
    const { bytesWritten } = await streams.output.write(chunk);
    if (bytesWritten !== bytesRead) throw unavailable();
  }
  return pumpChunks(streams, buffer, position + bytesRead);
};

/** Hashes a file, and copies the hashed bytes when the caller passes an output. */
const digestFile = async (
  path: string,
  output?: FileHandle,
): Promise<string> => {
  const input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await pumpChunks(
      { hash: createHash("sha256"), input, ...(output ? { output } : {}) },
      Buffer.allocUnsafe(copyChunkBytes),
    );
  } finally {
    await input.close();
  }
};

const ensurePrivateDirectory = async (path: string): Promise<void> => {
  await mkdir(path, { mode: privateDirectoryMode, recursive: true });
  const metadata = await lstat(path);
  if (!metadata.isDirectory()) throw unavailable();
  await chmod(path, privateDirectoryMode);
};

const ownedByProcess = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const reusableSnapshot = async (
  snapshot: string,
  sha256: string,
): Promise<boolean> => {
  const metadata = await lstatIfPresent(snapshot);
  return (
    metadata !== undefined &&
    metadata.isFile() &&
    metadata.nlink === 1n &&
    (Number(metadata.mode) & 0o777) === snapshotMode &&
    ownedByProcess(metadata) &&
    (await digestFile(snapshot)) === sha256
  );
};

const copyToTemporary = async (
  source: string,
  temporary: string,
): Promise<string> => {
  const output = await open(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  try {
    const copied = await digestFile(source, output);
    await output.sync();
    return copied;
  } finally {
    await output.close();
  }
};

type SnapshotTarget = {
  readonly directory: string;
  readonly sha256: string;
  readonly source: string;
};

/**
 * Writes a fresh inode beside the final name, then renames it into place. A
 * source replaced mid-copy yields other bytes, and the plan never adopts them.
 */
const writeSnapshot = async (target: SnapshotTarget): Promise<void> => {
  const temporary = join(target.directory, `.claude-${randomUUID()}.tmp`);
  try {
    if ((await copyToTemporary(target.source, temporary)) !== target.sha256) {
      throw unavailable();
    }
    await chmod(temporary, snapshotMode);
    await rename(temporary, join(target.directory, executableName));
  } finally {
    await rm(temporary, { force: true });
  }
};

const snapshotResolvedExecutable = async (
  stateDirectory: string,
  source: string,
): Promise<string> => {
  const sha256 = await digestFile(source);
  const integrations = join(stateDirectory, "integrations");
  const vendorDirectory = join(integrations, "claude-code");
  const directory = join(vendorDirectory, sha256);
  await ensurePrivateDirectory(integrations);
  await ensurePrivateDirectory(vendorDirectory);
  await ensurePrivateDirectory(directory);
  const snapshot = join(directory, executableName);
  if (!(await reusableSnapshot(snapshot, sha256))) {
    await writeSnapshot({ directory, sha256, source });
  }
  return snapshot;
};

/**
 * Resolves `claude` on the node's PATH and returns the path of its private,
 * content-addressed snapshot: `<state>/integrations/claude-code/<sha256>/claude`.
 *
 * Maia launches this snapshot of the approved binary, never the installed
 * file. The official installer hard-links the current version into
 * ClaudeCode.app, so the installed file has two links and fails the vouch
 * policy's single-link rule; the snapshot has a fresh inode with one link. The
 * snapshot also pins the approved version: an auto-update replaces the
 * installed file but leaves the approved bytes in place until the next plan.
 */
export const snapshotClaudeCodeExecutable = Effect.fn(
  "ClaudeCodeExecutable.snapshot",
)(function* (
  source: ClaudeCodeExecutableSource,
): Effect.fn.Return<string, NodeRuntimeError> {
  const resolved = yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(error, "resource_not_found", unavailable().message),
    try: () => resolveClaudeExecutable(source.pathValue),
  });
  return yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The approved Claude Code executable could not be snapshotted.",
      ),
    try: () => snapshotResolvedExecutable(source.stateDirectory, resolved),
  });
});
