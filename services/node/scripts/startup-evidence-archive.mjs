import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

/**
 * @typedef {import("node:fs/promises").FileHandle} FileHandle
 * @typedef {import("node:fs").Stats} FileStats
 */

export const startupEvidenceArchivePolicy = Object.freeze({
  exclusiveCreateAttempts: 8,
  historyDirectoryMode: 0o700,
  historyFileMode: 0o600,
  maximumEvidenceBytes: 256 * 1024,
  maximumHistoryFiles: 8,
});

const digestHistoryNamePattern =
  /^node-startup-[0-9a-f]{64}(?:-[1-9][0-9]*)?\.json$/u;
const legacyHistoryNamePattern =
  /^node-startup-\d{4}-\d{2}-\d{2}T\d{6}-\d+Z\.json$/u;
const supportsUnixFileAuthority =
  process.platform === "darwin" || process.platform === "linux";
const noFollow = constants.O_NOFOLLOW ?? 0;

/** @param {string} name */
export const isStartupEvidenceHistoryName = (name) =>
  digestHistoryNamePattern.test(name) || legacyHistoryNamePattern.test(name);

/** @param {unknown} error */
const errorCode = (error) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : undefined;

/** @param {unknown} error */
const isEnoent = (error) => errorCode(error) === "ENOENT";

/** @param {unknown} error */
const isEexist = (error) => errorCode(error) === "EEXIST";

/**
 * @param {string} message
 * @param {unknown} [cause]
 */
const archiveFailure = (message, cause) => {
  const error = new Error(message);
  if (cause instanceof Error) error.cause = cause;
  return error;
};

/** @param {FileStats} stats */
const hasUnsafeMode = (stats) =>
  supportsUnixFileAuthority &&
  ((stats.mode & 0o077) !== 0 || (stats.mode & 0o7000) !== 0);

/** @param {FileStats} stats */
const hasUnexpectedOwner = (stats) => {
  if (!supportsUnixFileAuthority || typeof process.getuid !== "function") {
    return false;
  }
  return stats.uid !== process.getuid();
};

/**
 * @param {FileStats} stats
 * @param {string} label
 */
const requireRegularOwnedFile = (stats, label) => {
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw archiveFailure(`${label} is not a regular file.`);
  }
  if (stats.nlink !== 1) {
    throw archiveFailure(`${label} has an unsafe link count.`);
  }
  if (hasUnsafeMode(stats)) {
    throw archiveFailure(`${label} has an unsafe mode.`);
  }
  if (hasUnexpectedOwner(stats)) {
    throw archiveFailure(`${label} has an unexpected owner.`);
  }
};

/**
 * @param {FileStats} stats
 * @param {string} label
 */
const requirePrivateDirectory = (stats, label) => {
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw archiveFailure(`${label} is not a private directory.`);
  }
  if (hasUnsafeMode(stats)) {
    throw archiveFailure(`${label} has an unsafe mode.`);
  }
  if (hasUnexpectedOwner(stats)) {
    throw archiveFailure(`${label} has an unexpected owner.`);
  }
};

/**
 * @typedef {Readonly<{
 *   lstat: (path: string) => Promise<FileStats>,
 *   mkdir: (path: string, options: { readonly mode: number }) => Promise<unknown>,
 *   open: (path: string, flags: number, mode?: number) => Promise<FileHandle>,
 *   readdir: (path: string) => Promise<ReadonlyArray<string>>,
 *   unlink: (path: string) => Promise<void>,
 *   writeAll: (handle: FileHandle, bytes: Buffer) => Promise<void>,
 *   syncFile: (handle: FileHandle) => Promise<void>,
 *   syncDirectory: (path: string) => Promise<void>,
 * }>} StartupEvidenceArchiveIo
 */

/** @param {FileHandle} handle @param {Buffer} bytes */
const writeAll = async (handle, bytes) => {
  const { bytesWritten } = await handle.write(bytes, 0, bytes.length, 0);
  if (bytesWritten !== bytes.length) {
    throw archiveFailure("The startup evidence archive write was incomplete.");
  }
};

/** @param {string} directoryPath */
const syncDirectory = async (directoryPath) => {
  const handle = await open(directoryPath, constants.O_RDONLY);
  try {
    await handle.sync();
  } catch (error) {
    if (errorCode(error) !== "EINVAL") {
      throw archiveFailure(
        "The startup evidence history directory could not be synchronized.",
        error,
      );
    }
  } finally {
    await handle.close();
  }
};

/** @type {StartupEvidenceArchiveIo} */
export const defaultStartupEvidenceArchiveIo = Object.freeze({
  lstat,
  mkdir,
  open,
  readdir,
  syncDirectory,
  syncFile: async (handle) => {
    await handle.sync();
  },
  unlink,
  writeAll,
});

/**
 * @param {string} path
 * @param {StartupEvidenceArchiveIo} io
 */
const observePath = async (path, io) => {
  try {
    return {
      kind: /** @type {const} */ ("present"),
      stats: await io.lstat(path),
    };
  } catch (error) {
    if (isEnoent(error)) return { kind: /** @type {const} */ ("absent") };
    throw archiveFailure(
      "The startup evidence path could not be observed.",
      error,
    );
  }
};

/**
 * @param {FileHandle} handle
 * @param {number} size
 */
const readExact = async (handle, size) => {
  const bytes = Buffer.alloc(size);
  const { bytesRead } = await handle.read(bytes, 0, size, 0);
  if (bytesRead !== size) {
    throw archiveFailure("The startup evidence could not be read completely.");
  }
  return bytes;
};

/** @param {Buffer} bytes */
const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {string} digest @param {number} attempt */
const historyFileName = (digest, attempt) =>
  attempt === 0
    ? `node-startup-${digest}.json`
    : `node-startup-${digest}-${String(attempt)}.json`;

/** @param {StartupEvidenceArchiveIo} io @param {string} path */
const openExclusiveHistoryFile = async (io, path) =>
  io.open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    startupEvidenceArchivePolicy.historyFileMode,
  );

/**
 * @param {Readonly<{
 *   attempt: number,
 *   digest: string,
 *   historyDirectory: string,
 *   io: StartupEvidenceArchiveIo,
 * }>} input
 */
const createExclusiveDestination = async ({
  attempt,
  digest,
  historyDirectory,
  io,
}) => {
  if (attempt >= startupEvidenceArchivePolicy.exclusiveCreateAttempts) {
    throw archiveFailure(
      "The startup evidence archive destination is exhausted.",
    );
  }
  const name = historyFileName(digest, attempt);
  const path = join(historyDirectory, name);
  try {
    return { handle: await openExclusiveHistoryFile(io, path), name, path };
  } catch (error) {
    if (!isEexist(error)) {
      throw archiveFailure(
        "The startup evidence archive destination could not be created.",
        error,
      );
    }
    return createExclusiveDestination({
      attempt: attempt + 1,
      digest,
      historyDirectory,
      io,
    });
  }
};

/**
 * @param {string} historyDirectory
 * @param {StartupEvidenceArchiveIo} io
 */
const ensurePrivateHistoryRoot = async (historyDirectory, io) => {
  const observed = await observePath(historyDirectory, io);
  if (observed.kind === "present") {
    requirePrivateDirectory(
      observed.stats,
      "The startup evidence history root",
    );
    return;
  }
  try {
    await io.mkdir(historyDirectory, {
      mode: startupEvidenceArchivePolicy.historyDirectoryMode,
    });
  } catch (error) {
    throw archiveFailure(
      "The startup evidence history root could not be created.",
      error,
    );
  }
  const created = await observePath(historyDirectory, io);
  if (created.kind === "absent") {
    throw archiveFailure(
      "The startup evidence history root is absent after create.",
    );
  }
  requirePrivateDirectory(created.stats, "The startup evidence history root");
};

/**
 * @typedef {Readonly<{
 *   bytes: Buffer,
 *   digest: string,
 *   dev: number,
 *   ino: number,
 *   size: number,
 * }>} ArchivedSource
 */

/** @param {FileStats} observed @param {FileStats} opened */
const requireMatchingSourceIdentity = (observed, opened) => {
  requireRegularOwnedFile(opened, "The startup evidence");
  if (
    opened.dev !== observed.dev ||
    opened.ino !== observed.ino ||
    opened.size !== observed.size
  ) {
    throw archiveFailure(
      "The startup evidence identity changed during observation.",
    );
  }
};

/**
 * @param {Readonly<{
 *   io: StartupEvidenceArchiveIo,
 *   livePath: string,
 *   observed: FileStats,
 * }>} input
 */
const bindLiveSource = async ({ io, livePath, observed }) => {
  requireRegularOwnedFile(observed, "The startup evidence");
  if (
    observed.size === 0 ||
    observed.size > startupEvidenceArchivePolicy.maximumEvidenceBytes
  ) {
    throw archiveFailure("The startup evidence has an invalid size.");
  }
  const handle = await io.open(livePath, constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat();
    requireMatchingSourceIdentity(observed, opened);
    const bytes = await readExact(handle, opened.size);
    return {
      handle,
      source: {
        bytes,
        dev: opened.dev,
        digest: digestBytes(bytes),
        ino: opened.ino,
        size: opened.size,
      },
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
};

/**
 * @param {Readonly<{
 *   handle: FileHandle,
 *   io: StartupEvidenceArchiveIo,
 *   livePath: string,
 *   source: ArchivedSource,
 * }>} input
 */
const requireUnchangedLiveSource = async ({ handle, io, livePath, source }) => {
  const opened = await handle.stat();
  if (
    opened.dev !== source.dev ||
    opened.ino !== source.ino ||
    opened.size !== source.size ||
    opened.nlink !== 1
  ) {
    throw archiveFailure("The live startup evidence changed before commit.");
  }
  const bytes = await readExact(handle, source.size);
  if (digestBytes(bytes) !== source.digest) {
    throw archiveFailure("The live startup evidence changed before commit.");
  }
  const named = await observePath(livePath, io);
  if (
    named.kind === "absent" ||
    named.stats.dev !== source.dev ||
    named.stats.ino !== source.ino
  ) {
    throw archiveFailure("The live startup evidence changed before commit.");
  }
};

/**
 * @param {Readonly<{
 *   destinationPath: string,
 *   io: StartupEvidenceArchiveIo,
 *   source: ArchivedSource,
 * }>} input
 */
const verifyArchivedDestination = async ({ destinationPath, io, source }) => {
  const handle = await io.open(destinationPath, constants.O_RDONLY | noFollow);
  try {
    const stats = await handle.stat();
    requireRegularOwnedFile(stats, "The startup evidence archive destination");
    if (stats.size !== source.size) {
      throw archiveFailure(
        "The startup evidence archive destination size is wrong.",
      );
    }
    const bytes = await readExact(handle, source.size);
    if (digestBytes(bytes) !== source.digest) {
      throw archiveFailure(
        "The startup evidence archive destination digest is wrong.",
      );
    }
  } finally {
    await handle.close();
  }
};

/**
 * @param {string} historyDirectory
 * @param {string} name
 * @param {StartupEvidenceArchiveIo} io
 */
const inspectHistoryCandidate = async (historyDirectory, name, io) => {
  const path = join(historyDirectory, name);
  const observed = await observePath(path, io);
  if (observed.kind === "absent") return;
  try {
    requireRegularOwnedFile(observed.stats, "A startup evidence history file");
  } catch {
    return;
  }
  return { mtimeMs: observed.stats.mtimeMs, name, path };
};

/**
 * @param {string} historyDirectory
 * @param {StartupEvidenceArchiveIo} io
 */
const collectValidatedHistory = async (historyDirectory, io) => {
  const names = await io.readdir(historyDirectory);
  const inspected = await Promise.all(
    names
      .filter((name) => isStartupEvidenceHistoryName(name))
      .map((name) => inspectHistoryCandidate(historyDirectory, name, io)),
  );
  return inspected
    .filter((entry) => entry !== undefined)
    .toSorted((left, right) =>
      left.mtimeMs === right.mtimeMs
        ? left.name.localeCompare(right.name)
        : left.mtimeMs - right.mtimeMs,
    );
};

/**
 * @param {string} historyDirectory
 * @param {StartupEvidenceArchiveIo} io
 */
const pruneValidatedHistory = async (historyDirectory, io) => {
  const retained = await collectValidatedHistory(historyDirectory, io);
  const excess = retained.slice(
    0,
    Math.max(
      0,
      retained.length - startupEvidenceArchivePolicy.maximumHistoryFiles,
    ),
  );
  await excess.reduce(
    (previous, entry) =>
      previous.then(async () => {
        try {
          await io.unlink(entry.path);
        } catch (error) {
          throw archiveFailure(
            "A startup evidence history file could not be removed.",
            error,
          );
        }
      }),
    Promise.resolve(),
  );
};

/**
 * @param {Readonly<{
 *   historyDirectory: string,
 *   io: StartupEvidenceArchiveIo,
 *   source: ArchivedSource,
 * }>} input
 */
const writeDurableDestination = async ({ historyDirectory, io, source }) => {
  const created = await createExclusiveDestination({
    attempt: 0,
    digest: source.digest,
    historyDirectory,
    io,
  });
  try {
    try {
      await io.writeAll(created.handle, source.bytes);
      await io.syncFile(created.handle);
    } finally {
      await created.handle.close();
    }
    await io.syncDirectory(historyDirectory);
    await verifyArchivedDestination({
      destinationPath: created.path,
      io,
      source,
    });
    return created.path;
  } catch (error) {
    await io.unlink(created.path).catch(() => {
      return;
    });
    throw error;
  }
};

/**
 * @typedef {Readonly<{
 *   historyDirectory: string,
 *   io?: StartupEvidenceArchiveIo,
 *   livePath: string,
 * }>} ArchiveStartupEvidenceInput
 */

/**
 * Archives the live startup-evidence artifact into a private history
 * directory. ENOENT is the absent signal. Every other observation,
 * identity, copy, or commit uncertainty retains the live file and
 * fails closed.
 *
 * @param {ArchiveStartupEvidenceInput} input
 * @returns {Promise<Readonly<{ archived: false } | { archived: true, digest: string, destination: string }>>}
 */
export const archiveStartupEvidence = async ({
  historyDirectory,
  io = defaultStartupEvidenceArchiveIo,
  livePath,
}) => {
  const observed = await observePath(livePath, io);
  if (observed.kind === "absent") return { archived: false };
  await ensurePrivateHistoryRoot(historyDirectory, io);
  const bound = await bindLiveSource({
    io,
    livePath,
    observed: observed.stats,
  });
  return commitArchive({ bound, historyDirectory, io, livePath });
};

/**
 * @param {Readonly<{
 *   bound: { handle: FileHandle, source: ArchivedSource },
 *   historyDirectory: string,
 *   io: StartupEvidenceArchiveIo,
 *   livePath: string,
 * }>} input
 */
const commitArchive = async ({ bound, historyDirectory, io, livePath }) => {
  const { handle, source } = bound;
  try {
    const destination = await writeDurableDestination({
      historyDirectory,
      io,
      source,
    });
    await requireUnchangedLiveSource({ handle, io, livePath, source });
    await io.unlink(livePath);
    await pruneValidatedHistory(historyDirectory, io);
    return {
      archived: true,
      destination,
      digest: source.digest,
    };
  } finally {
    await handle.close();
  }
};
