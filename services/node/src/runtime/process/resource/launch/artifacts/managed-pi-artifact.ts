import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { builtinModules } from "node:module";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../../errors/index.js";

const MANAGED_PI_WORKER_PACKAGE = "@maiaos/agent";
const MANAGED_PI_WORKER_ENTRY = "dist/managed-worker/main.js";
const MANAGED_PI_WORKER_BIN = "maia-agent-worker";
const MANAGED_PI_WORKER_FILES = ["README.md", "dist"] as const;
const MANAGED_PI_WORKER_METAFILE = "dist/managed-worker/main.meta.json";
/**
 * The manifest fields that decide how the worker loads or configures Pi (Pi
 * reads `piConfig` from it to name its config directory and environment).
 * `prepare --version` and `pnpm pack` rewrite the rest (version, dependency
 * resolution, key order), so the closure binds these instead of the raw
 * manifest bytes the build saw. An absent field binds as absent.
 */
const MANAGED_PI_WORKER_LOADING_FIELDS = [
  "bin",
  "engines",
  "exports",
  "files",
  "imports",
  "name",
  "piConfig",
  "type",
] as const;
const MANAGED_PI_WORKER_MANIFEST = "package.json";
const NODE_VERSION = "24.24.0";
const digestPattern = /^[0-9a-f]{64}$/u;
const packageVersionPattern =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export const managedPiWorkerArtifactLimits = Object.freeze({
  maximumFileBytes: 32 * 1024 * 1024,
  maximumFiles: 4096,
  maximumInterpreterBytes: 256 * 1024 * 1024,
  maximumPathBytes: 4096,
  maximumTotalBytes: 64 * 1024 * 1024,
});

export type ManagedPiWorkerReleaseIdentity = {
  readonly entrySha256: string;
  readonly packageClosureSha256: string;
  readonly packageName: typeof MANAGED_PI_WORKER_PACKAGE;
  readonly packageVersion: string;
};

type FilesystemIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly device: bigint;
  readonly groupId: bigint;
  readonly inode: bigint;
  readonly linkCount: bigint;
  readonly mode: number;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
  readonly type: "directory" | "file" | "symlink";
  readonly userId: bigint;
};

type BoundPath = {
  readonly nofollow: {
    readonly identity: FilesystemIdentity;
    readonly path: string;
  };
  readonly realpath: {
    readonly identity: FilesystemIdentity;
    readonly path: string;
  };
};

type ClosureEntry = {
  readonly byteCount: number;
  readonly executable: boolean;
  readonly relativePath: string;
  readonly sha256: string;
};

type Observation = {
  readonly identity: FilesystemIdentity;
  readonly path: string;
};

export type ResolvedManagedPiWorkerArtifact = ManagedPiWorkerReleaseIdentity & {
  readonly closurePhysicalIdentities: readonly Observation[];
  readonly entries: readonly ClosureEntry[];
  readonly entryPath: string;
  readonly entryPhysicalIdentity: BoundPath;
  readonly interpreterPath: string;
  readonly interpreterPhysicalIdentity: BoundPath;
  readonly interpreterSha256: string;
  readonly interpreterVersion: typeof NODE_VERSION;
  readonly packageRootPath: string;
  readonly packageRootPhysicalIdentity: BoundPath;
  readonly selectedEntryPath: string;
  readonly selectedInterpreterPath: string;
};

declare const MAIA_NODE_MANAGED_PI_WORKER_CLOSURE_SHA256: string | undefined;
declare const MAIA_NODE_MANAGED_PI_WORKER_ENTRY_SHA256: string | undefined;
declare const MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_NAME: string | undefined;
declare const MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_VERSION: string | undefined;

const artifactError = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "transport_failed",
    "The packaged managed Pi worker artifact is invalid.",
  );

const failArtifact = (): never => {
  throw artifactError();
};

const qualify = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    return failArtifact();
  }
};

const sha256 = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const validAbsolutePath = (path: string): boolean =>
  path.length > 0 &&
  !path.includes("\0") &&
  Buffer.byteLength(path, "utf8") <=
    managedPiWorkerArtifactLimits.maximumPathBytes &&
  isAbsolute(path) &&
  resolve(path) === path;

const requireAbsolutePath = (path: string): string => {
  if (!validAbsolutePath(path)) return failArtifact();
  return path;
};

const metadataType = (metadata: BigIntStats): FilesystemIdentity["type"] => {
  if (metadata.isFile()) return "file";
  if (metadata.isDirectory()) return "directory";
  if (metadata.isSymbolicLink()) return "symlink";
  return failArtifact();
};

const identityOf = (metadata: BigIntStats): FilesystemIdentity =>
  Object.freeze({
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    groupId: metadata.gid,
    inode: metadata.ino,
    linkCount: metadata.nlink,
    mode: Number(metadata.mode),
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size,
    type: metadataType(metadata),
    userId: metadata.uid,
  });

const inspectPath = (path: string): FilesystemIdentity =>
  identityOf(lstatSync(path, { bigint: true }));

const sameIdentity = (
  left: FilesystemIdentity,
  right: FilesystemIdentity,
): boolean =>
  left.changedAtNanoseconds === right.changedAtNanoseconds &&
  left.device === right.device &&
  left.groupId === right.groupId &&
  left.inode === right.inode &&
  left.linkCount === right.linkCount &&
  left.mode === right.mode &&
  left.modifiedAtNanoseconds === right.modifiedAtNanoseconds &&
  left.size === right.size &&
  left.type === right.type &&
  left.userId === right.userId;

/** Whether the user running the Node, or root, owns the path. */
const ownerAllowed = (identity: FilesystemIdentity): boolean => {
  const currentUid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  return (
    currentUid === undefined ||
    identity.userId === 0n ||
    identity.userId === BigInt(currentUid)
  );
};

const safeIdentity = (path: string, identity: FilesystemIdentity): boolean => {
  const current = inspectPath(path);
  return (
    sameIdentity(identity, current) &&
    ownerAllowed(current) &&
    (identity.mode & 0o022) === 0
  );
};

type PathKind = "package" | "runtime";

/** Whether group or others may write the path, the case a person can fix. */
const writableByOthers = (identity: FilesystemIdentity): boolean =>
  (identity.mode & 0o022) !== 0;

const writablePackageMessage =
  "A path of the managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it; remove group and other write access from the package, then start the Node again.";

/** A path quoted for a POSIX shell, so a person can paste the command. */
const shellQuoted = (path: string): string =>
  `'${path.replaceAll("'", "'\\''")}'`;

/**
 * Why the Node refuses the Node.js runtime at `path`, by its real path and with
 * the fix a person can apply; the artifact error when it changed while the
 * Node read it. A world-writable tool cache causes the writable case.
 */
const runtimeRefusal = (
  path: string,
  identity: FilesystemIdentity,
): NodeRuntimeError => {
  if (writableByOthers(identity)) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} is writable by group or others. Remove that access, then start the Node again: chmod go-w ${shellQuoted(path)}. Or use a Node.js installation that only you or root can write.`,
    );
  }
  if (!ownerAllowed(identity)) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} belongs to another user, who could change it. Use a Node.js installation that you or root own.`,
    );
  }
  if (identity.linkCount !== 1n) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} has more than one hard link, so it can change under another name. Use a Node.js installation whose node file has one link, such as a copy of it.`,
    );
  }
  return artifactError();
};

/**
 * A path another user could rewrite is the one refusal a person can fix, so the
 * message names the kind of path and what to do. A login umask of 002 causes
 * the package case.
 */
const requireSafeIdentity = (
  path: string,
  identity: FilesystemIdentity,
  kind: PathKind = "package",
): void => {
  if (safeIdentity(path, identity)) return;
  if (kind === "runtime") throw runtimeRefusal(path, identity);
  throw writableByOthers(identity)
    ? makeNodeRuntimeError("path_invalid", writablePackageMessage)
    : artifactError();
};

type BindOptions = {
  readonly allowSelectedSymlink: boolean;
  readonly kind?: PathKind;
};

const bindPath = (
  selected: string,
  expectedType: "directory" | "file",
  { allowSelectedSymlink, kind = "package" }: BindOptions,
): BoundPath => {
  const selectedPath = requireAbsolutePath(selected);
  const nofollowIdentity = inspectPath(selectedPath);
  if (
    nofollowIdentity.type !== expectedType &&
    !(allowSelectedSymlink && nofollowIdentity.type === "symlink")
  ) {
    return failArtifact();
  }
  const canonicalPath = requireAbsolutePath(realpathSync.native(selectedPath));
  const canonicalIdentity = inspectPath(canonicalPath);
  if (canonicalIdentity.type !== expectedType) return failArtifact();
  requireSafeIdentity(canonicalPath, canonicalIdentity, kind);
  return Object.freeze({
    nofollow: Object.freeze({ identity: nofollowIdentity, path: selectedPath }),
    realpath: Object.freeze({
      identity: canonicalIdentity,
      path: canonicalPath,
    }),
  });
};

const requireSafeFileIdentity = (
  path: string,
  maximumBytes: number,
  kind: PathKind,
): FilesystemIdentity => {
  const identity = inspectPath(path);
  if (
    identity.type !== "file" ||
    identity.size < 0n ||
    identity.size > BigInt(maximumBytes)
  ) {
    return failArtifact();
  }
  if (identity.linkCount !== 1n) {
    throw kind === "runtime" ? runtimeRefusal(path, identity) : artifactError();
  }
  requireSafeIdentity(path, identity, kind);
  return identity;
};

const requireStableRead = (input: {
  readonly before: FilesystemIdentity;
  readonly byteCount: number;
  readonly descriptor: number;
  readonly opened: FilesystemIdentity;
  readonly path: string;
}): void => {
  const after = identityOf(fstatSync(input.descriptor, { bigint: true }));
  if (
    !sameIdentity(input.before, input.opened) ||
    input.byteCount !== Number(input.opened.size) ||
    !sameIdentity(input.opened, after) ||
    !sameIdentity(input.opened, inspectPath(input.path))
  ) {
    failArtifact();
  }
};

const openNoFollow = (path: string): number =>
  openSync(
    path,
    constants.O_RDONLY |
      (process.platform === "win32" ? 0 : constants.O_NOFOLLOW),
  );

const readStableFile = (
  path: string,
  maximumBytes: number,
  kind: PathKind = "package",
): {
  readonly bytes: Buffer;
  readonly identity: FilesystemIdentity;
  readonly sha256: string;
} => {
  const before = requireSafeFileIdentity(path, maximumBytes, kind);
  const descriptor = openNoFollow(path);
  try {
    const opened = identityOf(fstatSync(descriptor, { bigint: true }));
    const bytes = readFileSync(descriptor);
    const byteCount = bytes.byteLength;
    requireStableRead({ before, byteCount, descriptor, opened, path });
    return Object.freeze({ bytes, identity: opened, sha256: sha256(bytes) });
  } finally {
    closeSync(descriptor);
  }
};

const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * Hashes an open file in fixed chunks, so a large file never sits in memory
 * whole. Each read uses a fixed position and the read count is constant, so the stack stays
 * flat. A file that grows past `limitBytes` fails at once; the caller compares
 * the returned byte count with the opened size, which rejects a short read.
 */
export const hashDescriptor = (
  descriptor: number,
  limitBytes: number,
  chunkBytes = HASH_CHUNK_BYTES,
): { readonly byteCount: number; readonly sha256: string } => {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(chunkBytes);
  // One position past the opened size, so a file that grew fails there.
  const positions = Array.from(
    { length: Math.ceil(limitBytes / chunkBytes) + 1 },
    (_, index) => index * chunkBytes,
  );
  const byteCount = positions.reduce((total, position) => {
    const count = readSync(descriptor, chunk, 0, chunkBytes, position);
    if (total + count > limitBytes) return failArtifact();
    hash.update(chunk.subarray(0, count));
    return total + count;
  }, 0);
  return { byteCount, sha256: hash.digest("hex") };
};

/** `readStableFile` for a file too large to hold: its identity and digest, with the same checks. */
const hashStableFile = (
  path: string,
  maximumBytes: number,
  kind: PathKind,
): { readonly identity: FilesystemIdentity; readonly sha256: string } => {
  const before = requireSafeFileIdentity(path, maximumBytes, kind);
  const descriptor = openNoFollow(path);
  try {
    const opened = identityOf(fstatSync(descriptor, { bigint: true }));
    const { byteCount, sha256: digest } = hashDescriptor(
      descriptor,
      Number(opened.size),
    );
    requireStableRead({ before, byteCount, descriptor, opened, path });
    return Object.freeze({ identity: opened, sha256: digest });
  } finally {
    closeSync(descriptor);
  }
};

const safeRelativePath = (path: string): string => {
  const normalized = path.split(sep).join("/");
  const segments = normalized.split("/");
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.includes("\\") ||
    normalized.includes("\0") ||
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    return failArtifact();
  }
  return normalized;
};

const packageRelativePath = (root: string, path: string): string => {
  const value = relative(root, path);
  if (
    value === "" ||
    value === ".." ||
    value.startsWith(`..${sep}`) ||
    isAbsolute(value)
  ) {
    return failArtifact();
  }
  return safeRelativePath(value);
};

type ClosureState = {
  readonly entries: ClosureEntry[];
  readonly observations: Observation[];
  totalBytes: number;
};

const observe = (
  state: ClosureState,
  path: string,
  identity: FilesystemIdentity,
): void => {
  state.observations.push({ identity, path });
  if (
    state.observations.length >
    managedPiWorkerArtifactLimits.maximumFiles * 2
  ) {
    failArtifact();
  }
};

const recordFile = (root: string, path: string, state: ClosureState): void => {
  const file = readStableFile(
    path,
    managedPiWorkerArtifactLimits.maximumFileBytes,
  );
  observe(state, path, file.identity);
  state.totalBytes += file.bytes.byteLength;
  if (
    state.entries.length >= managedPiWorkerArtifactLimits.maximumFiles ||
    state.totalBytes > managedPiWorkerArtifactLimits.maximumTotalBytes
  ) {
    failArtifact();
  }
  state.entries.push(
    Object.freeze({
      byteCount: file.bytes.byteLength,
      executable: (file.identity.mode & 0o111) !== 0,
      relativePath: packageRelativePath(root, path),
      sha256: file.sha256,
    }),
  );
};

const walkDirectory = (
  root: string,
  directory: string,
  state: ClosureState,
): void => {
  const identity = inspectPath(directory);
  if (identity.type !== "directory") failArtifact();
  requireSafeIdentity(directory, identity);
  observe(state, directory, identity);
  readdirSync(directory)
    .toSorted()
    .forEach((name) => {
      safeRelativePath(name);
      const path = join(directory, name);
      const child = inspectPath(path);
      if (child.type === "directory") {
        walkDirectory(root, path, state);
      } else if (child.type === "file") {
        recordFile(root, path, state);
      } else {
        failArtifact();
      }
    });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

const platformModules = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);

const requireSelfContainedWorker = (packageRoot: string): void => {
  const contents = readStableFile(
    join(packageRoot, MANAGED_PI_WORKER_METAFILE),
    managedPiWorkerArtifactLimits.maximumFileBytes,
  ).bytes.toString("utf8");
  const parsed = JSON.parse(contents) as unknown;
  if (!isRecord(parsed)) throw artifactError();
  const outputsValue: unknown = Reflect.get(parsed, "outputs");
  if (!isRecord(outputsValue)) throw artifactError();
  const outputs: Record<string, unknown> = outputsValue;
  const imports = Object.values(outputs).flatMap((output) => {
    if (!isRecord(output)) throw artifactError();
    const outputImports: unknown = Reflect.get(output, "imports");
    if (!isUnknownArray(outputImports)) throw artifactError();
    return outputImports;
  });
  if (
    imports.some(
      (entry) =>
        !isRecord(entry) ||
        typeof entry.path !== "string" ||
        typeof entry.external !== "boolean" ||
        (entry.external && !platformModules.has(entry.path)),
    )
  ) {
    failArtifact();
  }
};

type PackageManifest = {
  readonly loading: Readonly<Record<string, unknown>>;
  readonly name: typeof MANAGED_PI_WORKER_PACKAGE;
  readonly version: string;
};

const requirePackageManifest = (parsed: unknown): PackageManifest => {
  if (!isRecord(parsed) || !isRecord(parsed.exports) || !isRecord(parsed.bin)) {
    return failArtifact();
  }
  const files = parsed.files;
  if (
    parsed.name !== MANAGED_PI_WORKER_PACKAGE ||
    typeof parsed.version !== "string" ||
    !packageVersionPattern.test(parsed.version) ||
    parsed.exports["./managed-worker"] !== `./${MANAGED_PI_WORKER_ENTRY}` ||
    parsed.bin[MANAGED_PI_WORKER_BIN] !== `./${MANAGED_PI_WORKER_ENTRY}` ||
    !Array.isArray(files) ||
    files.length !== MANAGED_PI_WORKER_FILES.length ||
    !MANAGED_PI_WORKER_FILES.every((entry) => files.includes(entry))
  ) {
    return failArtifact();
  }
  return {
    loading: Object.fromEntries(
      MANAGED_PI_WORKER_LOADING_FIELDS.map((field) => [field, parsed[field]]),
    ),
    name: MANAGED_PI_WORKER_PACKAGE,
    version: parsed.version,
  };
};

const readPackageManifest = (packageRoot: string): PackageManifest =>
  requirePackageManifest(
    JSON.parse(
      readStableFile(
        join(packageRoot, MANAGED_PI_WORKER_MANIFEST),
        managedPiWorkerArtifactLimits.maximumFileBytes,
      ).bytes.toString("utf8"),
    ) as unknown,
  );

const findPackageRootFrom = (
  directory: string,
  filesystemRoot: string,
): string => {
  if (directory === filesystemRoot || dirname(directory) === directory) {
    return failArtifact();
  }
  if (existsSync(join(directory, "package.json"))) return directory;
  return findPackageRootFrom(dirname(directory), filesystemRoot);
};

const findPackageRoot = (entryPath: string): string =>
  findPackageRootFrom(dirname(entryPath), resolve(entryPath, sep));

const assertObservations = (observations: readonly Observation[]): void => {
  observations.forEach(({ identity, path }) => {
    requireSafeIdentity(path, identity);
  });
};

const compareClosureEntries = (
  left: ClosureEntry,
  right: ClosureEntry,
): number => {
  if (left.relativePath < right.relativePath) return -1;
  if (left.relativePath > right.relativePath) return 1;
  return 0;
};

/** Files by content, plus the manifest by the fields that decide loading. */
const closureDigest = (
  entries: readonly ClosureEntry[],
  manifest: PackageManifest,
): string =>
  sha256(
    JSON.stringify({
      entries: entries.filter(
        ({ relativePath }) => relativePath !== MANAGED_PI_WORKER_MANIFEST,
      ),
      manifest: manifest.loading,
    }),
  );

const inspectClosure = (
  packageRoot: string,
): {
  readonly entries: readonly ClosureEntry[];
  readonly observations: readonly Observation[];
  readonly packageClosureSha256: string;
  readonly packageName: typeof MANAGED_PI_WORKER_PACKAGE;
  readonly packageVersion: string;
} => {
  const state: ClosureState = { entries: [], observations: [], totalBytes: 0 };
  recordFile(packageRoot, join(packageRoot, MANAGED_PI_WORKER_MANIFEST), state);
  recordFile(packageRoot, join(packageRoot, "README.md"), state);
  walkDirectory(packageRoot, join(packageRoot, "dist"), state);
  const entries = Object.freeze(state.entries.toSorted(compareClosureEntries));
  const manifest = readPackageManifest(packageRoot);
  requireSelfContainedWorker(packageRoot);
  assertObservations(state.observations);
  const observations = Object.freeze([...state.observations]);
  return Object.freeze({
    entries,
    observations,
    packageClosureSha256: closureDigest(entries, manifest),
    packageName: manifest.name,
    packageVersion: manifest.version,
  });
};

const inspectInterpreter = (selectedPath: string) => {
  if (process.versions.node !== NODE_VERSION) {
    throw makeNodeRuntimeError(
      "transport_failed",
      `The Node runs on Node.js ${process.versions.node}, and this release needs Node.js ${NODE_VERSION}. Start it with Node.js ${NODE_VERSION}.`,
    );
  }
  const binding = bindPath(selectedPath, "file", {
    allowSelectedSymlink: true,
    kind: "runtime",
  });
  const current = bindPath(process.execPath, "file", {
    allowSelectedSymlink: true,
    kind: "runtime",
  });
  if (binding.realpath.path !== current.realpath.path) return failArtifact();
  const file = hashStableFile(
    binding.realpath.path,
    managedPiWorkerArtifactLimits.maximumInterpreterBytes,
    "runtime",
  );
  if (!sameIdentity(file.identity, binding.realpath.identity))
    return failArtifact();
  return { binding, sha256: file.sha256 };
};

const validReleaseIdentity = (
  identity: ManagedPiWorkerReleaseIdentity,
): boolean =>
  identity.packageName === MANAGED_PI_WORKER_PACKAGE &&
  packageVersionPattern.test(identity.packageVersion) &&
  digestPattern.test(identity.entrySha256) &&
  digestPattern.test(identity.packageClosureSha256);

type ManagedPiWorkerArtifactInput = {
  readonly entryPath: string;
  readonly expectedRelease?: ManagedPiWorkerReleaseIdentity;
  readonly interpreterPath?: string;
};

type ManagedPackageInspection = {
  readonly closure: ReturnType<typeof inspectClosure>;
  readonly entry: BoundPath;
  readonly entryRecord: ClosureEntry;
  readonly packageRoot: BoundPath;
  readonly packageRootPath: string;
  readonly selectedEntryPath: string;
};

/**
 * The folder of the worker package when `error` is its group-writable
 * refusal, the one refusal a chmod fixes; nothing for any other error.
 * @param error - what the inspection threw
 * @param entryPath - the worker entry the Node selected
 * @returns the package folder by its real path, or nothing
 */
export const writablePackageFolder = (
  error: unknown,
  entryPath: string,
): string | undefined => {
  if (
    !(error instanceof NodeRuntimeError) ||
    error.message !== writablePackageMessage
  ) {
    return undefined;
  }
  try {
    return findPackageRoot(realpathSync.native(entryPath));
  } catch {
    return undefined;
  }
};

/**
 * The group-writable refusal with the one command that fixes it: a reinstall
 * does not, since the package manager reuses the same copies. The same umask
 * left the bundled Skills CLI writable, which the Skills check refuses, so
 * `folders` names its folders beside the worker package's: each package
 * folder by its real path, never a folder other software shares. The message
 * reaches the person who started the Node alone.
 * @param folders - the worker package folder, then the Skills closure's
 * @returns the refusal
 */
export const writablePackagesRefusal = (
  folders: readonly string[],
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it, and so is the bundled Skills CLI. Remove that access, then start the Node again: chmod -R go-w ${[...new Set(folders)].map(shellQuoted).join(" ")}. A reinstall does not help: the package manager reuses the same copies.`,
  );

const inspectPackage = (entryPath: string): ManagedPackageInspection => {
  const selectedEntryPath = requireAbsolutePath(entryPath);
  const entry = bindPath(selectedEntryPath, "file", {
    allowSelectedSymlink: true,
  });
  const packageRootPath = requireAbsolutePath(
    realpathSync.native(findPackageRoot(entry.realpath.path)),
  );
  const packageRoot = bindPath(packageRootPath, "directory", {
    allowSelectedSymlink: false,
  });
  const expectedEntryPath = join(
    packageRootPath,
    ...MANAGED_PI_WORKER_ENTRY.split("/"),
  );
  if (entry.realpath.path !== expectedEntryPath) return failArtifact();
  const closure = inspectClosure(packageRootPath);
  const entryRecord = closure.entries.find(
    ({ relativePath }) => relativePath === MANAGED_PI_WORKER_ENTRY,
  );
  if (entryRecord === undefined) return failArtifact();
  return {
    closure,
    entry,
    entryRecord,
    packageRoot,
    packageRootPath,
    selectedEntryPath,
  };
};

const inspectManagedPackageFiles = (
  entryPath: string,
): ManagedPackageInspection => {
  try {
    return inspectPackage(entryPath);
  } catch (error) {
    throw managedPiWorkerArtifactAccessError(error, entryPath);
  }
};

const releaseIdentityFrom = (
  inspected: ManagedPackageInspection,
): ManagedPiWorkerReleaseIdentity => ({
  entrySha256: inspected.entryRecord.sha256,
  packageClosureSha256: inspected.closure.packageClosureSha256,
  packageName: inspected.closure.packageName,
  packageVersion: inspected.closure.packageVersion,
});

const sameReleaseIdentity = (
  left: ManagedPiWorkerReleaseIdentity,
  right: ManagedPiWorkerReleaseIdentity,
): boolean =>
  left.entrySha256 === right.entrySha256 &&
  left.packageClosureSha256 === right.packageClosureSha256 &&
  left.packageName === right.packageName &&
  left.packageVersion === right.packageVersion;

/**
 * Where a path lives on disk: the real path of its deepest folder that still
 * exists. A checkout reaches its agent package through a `node_modules`
 * link, and a missing entry leaves that link unresolved in the path.
 */
const realLocation = (path: string): string => {
  const parent = dirname(path);
  if (existsSync(path) || parent === path) return realpathSync.native(path);
  return join(realLocation(parent), basename(path));
};

/** A package whose real path is under `node_modules` came from an install. */
const fromInstall = (entryPath: string): boolean => {
  try {
    return realLocation(entryPath).split(sep).includes("node_modules");
  } catch {
    return entryPath.split(sep).includes("node_modules");
  }
};

/**
 * The one step that puts the package back. A source checkout rebuilds, so the
 * build records the package as the checkout now has it. An install ships the
 * package and its fingerprint together, so a person installs it again.
 */
const restoreStep = (entryPath: string): string =>
  fromInstall(entryPath)
    ? "Reinstall @maiaos/node, then start the Node again."
    : "Rebuild the Node, then start it again: pnpm --filter @maiaos/node... build";

/**
 * The build records the package's fingerprint, and any later change to a file
 * of the package, a README included, makes the Node refuse it. In a source
 * checkout that follows an edit or a merge; an install should never see it.
 */
const releaseMismatchError = (entryPath: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The managed Pi worker package no longer matches the fingerprint this Node recorded when it was built: ${
      fromInstall(entryPath)
        ? "the install is damaged or mixes versions"
        : "a file of the agent package changed after the build"
    }. ${restoreStep(entryPath)}`,
  );

const requireExpectedRelease = (
  actual: ManagedPiWorkerReleaseIdentity,
  expected: ManagedPiWorkerReleaseIdentity | undefined,
  entryPath: string,
): void => {
  if (!validReleaseIdentity(actual)) failArtifact();
  if (expected !== undefined && !sameReleaseIdentity(actual, expected)) {
    throw releaseMismatchError(entryPath);
  }
};

const errnoOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

/**
 * A missing or unreadable file names its cause; the generic refusal covers
 * any other failure.
 * @param error - what the inspection threw
 * @param entryPath - the worker entry the Node selected
 * @returns the named refusal, or the error unchanged
 */
export const managedPiWorkerArtifactAccessError = (
  error: unknown,
  entryPath: string,
): unknown => {
  const code = errnoOf(error);
  if (
    code === "ENOENT" ||
    code === "ENOTDIR" ||
    code === "ERR_MODULE_NOT_FOUND"
  ) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The packaged managed Pi worker artifact is missing. ${restoreStep(entryPath)}`,
    );
  }
  if (code === "EACCES" || code === "EPERM") {
    return makeNodeRuntimeError(
      "path_invalid",
      "The packaged managed Pi worker artifact cannot be read. Let the user who runs the Node read the managed Pi worker package, then start the Node again.",
    );
  }
  return error;
};

const resolvedArtifact = (input: {
  readonly inspected: ManagedPackageInspection;
  readonly interpreter: ReturnType<typeof inspectInterpreter>;
  readonly releaseIdentity: ManagedPiWorkerReleaseIdentity;
  readonly selectedInterpreterPath: string;
}): ResolvedManagedPiWorkerArtifact =>
  Object.freeze({
    ...input.releaseIdentity,
    closurePhysicalIdentities: input.inspected.closure.observations,
    entries: input.inspected.closure.entries,
    entryPath: input.inspected.entry.realpath.path,
    entryPhysicalIdentity: input.inspected.entry,
    interpreterPath: input.interpreter.binding.realpath.path,
    interpreterPhysicalIdentity: input.interpreter.binding,
    interpreterSha256: input.interpreter.sha256,
    interpreterVersion: NODE_VERSION,
    packageRootPath: input.inspected.packageRootPath,
    packageRootPhysicalIdentity: input.inspected.packageRoot,
    selectedEntryPath: input.inspected.selectedEntryPath,
    selectedInterpreterPath: input.selectedInterpreterPath,
  });

export const inspectManagedPiWorkerArtifact = (
  input: ManagedPiWorkerArtifactInput,
): ResolvedManagedPiWorkerArtifact =>
  qualify(() => {
    const inspected = inspectManagedPackageFiles(input.entryPath);
    const releaseIdentity = releaseIdentityFrom(inspected);
    requireExpectedRelease(
      releaseIdentity,
      input.expectedRelease,
      input.entryPath,
    );
    const selectedInterpreterPath = input.interpreterPath ?? process.execPath;
    const interpreter = inspectInterpreter(selectedInterpreterPath);
    return resolvedArtifact({
      inspected,
      interpreter,
      releaseIdentity,
      selectedInterpreterPath,
    });
  });

const identityView = (identity: FilesystemIdentity) => ({
  ...identity,
  changedAtNanoseconds: identity.changedAtNanoseconds.toString(),
  device: identity.device.toString(),
  groupId: identity.groupId.toString(),
  inode: identity.inode.toString(),
  linkCount: identity.linkCount.toString(),
  modifiedAtNanoseconds: identity.modifiedAtNanoseconds.toString(),
  size: identity.size.toString(),
  userId: identity.userId.toString(),
});

const boundPathView = (binding: BoundPath) => ({
  nofollow: {
    identity: identityView(binding.nofollow.identity),
    path: binding.nofollow.path,
  },
  realpath: {
    identity: identityView(binding.realpath.identity),
    path: binding.realpath.path,
  },
});

const artifactView = (artifact: ResolvedManagedPiWorkerArtifact): string =>
  JSON.stringify({
    ...artifact,
    closurePhysicalIdentities: artifact.closurePhysicalIdentities.map(
      ({ identity, path }) => ({ identity: identityView(identity), path }),
    ),
    entryPhysicalIdentity: boundPathView(artifact.entryPhysicalIdentity),
    interpreterPhysicalIdentity: boundPathView(
      artifact.interpreterPhysicalIdentity,
    ),
    packageRootPhysicalIdentity: boundPathView(
      artifact.packageRootPhysicalIdentity,
    ),
  });

export const verifyResolvedManagedPiWorkerArtifact = (
  artifact: ResolvedManagedPiWorkerArtifact,
): void => {
  qualify(() => {
    const current = inspectManagedPiWorkerArtifact({
      entryPath: artifact.selectedEntryPath,
      expectedRelease: {
        entrySha256: artifact.entrySha256,
        packageClosureSha256: artifact.packageClosureSha256,
        packageName: artifact.packageName,
        packageVersion: artifact.packageVersion,
      },
      interpreterPath: artifact.selectedInterpreterPath,
    });
    if (artifactView(current) !== artifactView(artifact)) return failArtifact();
  });
};

export const releaseIdentityOf = (
  artifact: ResolvedManagedPiWorkerArtifact,
): ManagedPiWorkerReleaseIdentity =>
  Object.freeze({
    entrySha256: artifact.entrySha256,
    packageClosureSha256: artifact.packageClosureSha256,
    packageName: artifact.packageName,
    packageVersion: artifact.packageVersion,
  });

export const MANAGED_PI_WORKER_EMBEDDED_DEFINE_IDENTIFIERS = [
  "MAIA_NODE_MANAGED_PI_WORKER_CLOSURE_SHA256",
  "MAIA_NODE_MANAGED_PI_WORKER_ENTRY_SHA256",
  "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_NAME",
  "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_VERSION",
] as const;

const embeddedDefine = (value: string | undefined): string =>
  JSON.stringify(value) ?? "undefined";

export const embeddedManagedPiWorkerDefines = (
  identity?: ManagedPiWorkerReleaseIdentity,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    MANAGED_PI_WORKER_EMBEDDED_DEFINE_IDENTIFIERS.map((identifier, index) => [
      identifier,
      embeddedDefine(
        [
          identity?.packageClosureSha256,
          identity?.entrySha256,
          identity?.packageName,
          identity?.packageVersion,
        ][index],
      ),
    ]),
  );

const optionalEmbeddedValue = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch (error) {
    if (error instanceof ReferenceError) return;
    throw error;
  }
};

// Keep all embedded fields in one validation path so partial identities fail closed.
export const readEmbeddedManagedPiWorkerReleaseIdentity = ():
  ManagedPiWorkerReleaseIdentity | undefined => {
  const values = [
    optionalEmbeddedValue(() => MAIA_NODE_MANAGED_PI_WORKER_CLOSURE_SHA256),
    optionalEmbeddedValue(() => MAIA_NODE_MANAGED_PI_WORKER_ENTRY_SHA256),
    optionalEmbeddedValue(() => MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_NAME),
    optionalEmbeddedValue(() => MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_VERSION),
  ] as const;
  if (values.every((value) => value === undefined)) return;
  const [packageClosureSha256, entrySha256, packageName, packageVersion] =
    values;
  const identity = {
    entrySha256,
    packageClosureSha256,
    packageName,
    packageVersion,
  };
  if (
    typeof entrySha256 !== "string" ||
    typeof packageClosureSha256 !== "string" ||
    packageName !== MANAGED_PI_WORKER_PACKAGE ||
    typeof packageVersion !== "string" ||
    !validReleaseIdentity(identity as ManagedPiWorkerReleaseIdentity)
  ) {
    return failArtifact();
  }
  return Object.freeze(identity as ManagedPiWorkerReleaseIdentity);
};
