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
  realpathSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";

import { Schema } from "effect";

import {
  PI_RPC_NODE_VERSION,
  type PiRpcArtifactIdentity,
  PiRpcFailure,
  piRpcFailure,
} from "./contract.js";
import { comparePiRpcManifestRelativePaths } from "./manifest-order.js";

const PACKAGE_NAME = "@earendil-works/pi-coding-agent";
const PACKAGE_NAME_PATTERN = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/u;
const PACKAGE_VERSION_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export const piRpcArtifactLimits = Object.freeze({
  maximumExcludedBinEntries: 256,
  maximumFileBytes: 16 * 1024 * 1024,
  maximumFiles: 16_384,
  maximumFilesystemEntries: 16_384,
  maximumInterpreterBytes: 256 * 1024 * 1024,
  maximumManifestBytes: 8 * 1024 * 1024,
  maximumPathBytes: 4096,
  maximumTotalBytes: 256 * 1024 * 1024,
});

export type PiRpcFilesystemIdentity = {
  readonly changedAtNanoseconds: bigint;
  readonly device: bigint;
  readonly inode: bigint;
  readonly linkCount: bigint;
  readonly mode: number;
  readonly modifiedAtNanoseconds: bigint;
  readonly size: bigint;
  readonly type: "directory" | "file" | "symlink";
};

export type PiRpcBoundPathIdentity = {
  readonly nofollow: {
    readonly identity: PiRpcFilesystemIdentity;
    readonly path: string;
  };
  readonly realpath: {
    readonly identity: PiRpcFilesystemIdentity;
    readonly path: string;
  };
};

export type PiRpcPackageClosureEntry = {
  readonly byteCount: number;
  readonly executable: boolean;
  readonly ordinal: number;
  readonly relativePath: string;
  readonly sha256: string;
};

export type ResolvedPiRpcArtifact = PiRpcArtifactIdentity & {
  readonly closureSha256: string;
  readonly entries: readonly PiRpcPackageClosureEntry[];
  readonly entryPhysicalIdentity: PiRpcBoundPathIdentity;
  readonly excludedBinEntryCount: number;
  readonly fileCount: number;
  readonly interpreterPhysicalIdentity: PiRpcBoundPathIdentity;
  readonly manifestBytes: number;
  readonly packageRootPath: string;
  readonly packageRootPhysicalIdentity: PiRpcBoundPathIdentity;
  readonly totalBytes: number;
};

export type ResolvePiRpcArtifactInput = {
  readonly interpreterPath: string;
  readonly piExecutablePath: string;
};

type ObservedPath = {
  readonly identity: PiRpcFilesystemIdentity;
  readonly path: string;
};

type UnorderedClosureEntry = Omit<PiRpcPackageClosureEntry, "ordinal">;

type ClosureState = {
  readonly entries: UnorderedClosureEntry[];
  entrySha256?: string;
  excludedBinEntryCount: number;
  fileCount: number;
  filesystemEntryCount: number;
  readonly observed: ObservedPath[];
  packageManifestText?: string;
  totalBytes: number;
};

type InspectedClosure = {
  readonly entries: readonly PiRpcPackageClosureEntry[];
  readonly entrySha256: string;
  readonly excludedBinEntryCount: number;
  readonly fileCount: number;
  readonly manifestBytes: number;
  readonly packageClosureSha256: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly totalBytes: number;
};

type WalkContext = {
  readonly entryRelativePath: string;
  readonly root: string;
  readonly state: ClosureState;
};

const packageManifestSchema = Schema.Struct({
  bin: Schema.Struct({ pi: Schema.String }),
  name: Schema.String,
  version: Schema.String,
});
const decodePackageManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(packageManifestSchema),
);

const artifactFailure = (): PiRpcFailure =>
  piRpcFailure("invalid_request", "The selected Pi RPC artifact is invalid.");

const invalidArtifact = (): never => {
  throw artifactFailure();
};

const qualify = <TValue>(operation: () => TValue): TValue => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof PiRpcFailure) throw error;
    throw artifactFailure();
  }
};

const digest = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const requireAbsolutePath = (path: string): string => {
  if (
    path.length === 0 ||
    path.includes("\0") ||
    Buffer.byteLength(path, "utf8") > piRpcArtifactLimits.maximumPathBytes ||
    !isAbsolute(path) ||
    normalize(path) !== path ||
    resolve(path) !== path
  ) {
    return invalidArtifact();
  }
  return path;
};

const metadataType = (
  metadata: BigIntStats,
): PiRpcFilesystemIdentity["type"] => {
  if (metadata.isFile()) return "file";
  if (metadata.isDirectory()) return "directory";
  if (metadata.isSymbolicLink()) return "symlink";
  return invalidArtifact();
};

const identityOf = (metadata: BigIntStats): PiRpcFilesystemIdentity =>
  Object.freeze({
    changedAtNanoseconds: metadata.ctimeNs,
    device: metadata.dev,
    inode: metadata.ino,
    linkCount: metadata.nlink,
    mode: Number(metadata.mode),
    modifiedAtNanoseconds: metadata.mtimeNs,
    size: metadata.size,
    type: metadataType(metadata),
  });

const sameIdentity = (
  left: PiRpcFilesystemIdentity,
  right: PiRpcFilesystemIdentity,
): boolean =>
  left.changedAtNanoseconds === right.changedAtNanoseconds &&
  left.device === right.device &&
  left.inode === right.inode &&
  left.linkCount === right.linkCount &&
  left.mode === right.mode &&
  left.modifiedAtNanoseconds === right.modifiedAtNanoseconds &&
  left.size === right.size &&
  left.type === right.type;

const inspectPath = (path: string): PiRpcFilesystemIdentity =>
  identityOf(lstatSync(path, { bigint: true }));

const bindPath = (
  path: string,
  expectedType: "directory" | "file",
  allowSelectedSymlink: boolean,
): PiRpcBoundPathIdentity => {
  const selectedPath = requireAbsolutePath(path);
  const nofollow = inspectPath(selectedPath);
  if (
    nofollow.type !== expectedType &&
    !(allowSelectedSymlink && nofollow.type === "symlink")
  ) {
    return invalidArtifact();
  }
  const canonicalPath = requireAbsolutePath(realpathSync.native(selectedPath));
  const canonical = inspectPath(canonicalPath);
  if (canonical.type !== expectedType) return invalidArtifact();
  return Object.freeze({
    nofollow: Object.freeze({ identity: nofollow, path: selectedPath }),
    realpath: Object.freeze({ identity: canonical, path: canonicalPath }),
  });
};

const assertBoundPath = (binding: PiRpcBoundPathIdentity): void => {
  const nofollow = inspectPath(binding.nofollow.path);
  const canonicalPath = requireAbsolutePath(
    realpathSync.native(binding.nofollow.path),
  );
  const canonical = inspectPath(binding.realpath.path);
  if (
    canonicalPath !== binding.realpath.path ||
    !sameIdentity(nofollow, binding.nofollow.identity) ||
    !sameIdentity(canonical, binding.realpath.identity)
  ) {
    invalidArtifact();
  }
};

const containsControlCharacter = (value: string): boolean =>
  Buffer.from(value, "utf8").some((byte) => byte <= 31 || byte === 127);

const safeRelativePath = (path: string): string => {
  const segments = path.split("/");
  if (
    path.length === 0 ||
    path.includes("\\") ||
    path.startsWith("/") ||
    Buffer.byteLength(path, "utf8") > piRpcArtifactLimits.maximumPathBytes ||
    containsControlCharacter(path) ||
    segments.some(
      (segment) => segment.length === 0 || segment === "." || segment === "..",
    )
  ) {
    return invalidArtifact();
  }
  return path;
};

const relativeManifestPath = (root: string, path: string): string => {
  const result = relative(root, path);
  if (
    result.length === 0 ||
    result === ".." ||
    result.startsWith(`..${sep}`) ||
    isAbsolute(result)
  ) {
    return invalidArtifact();
  }
  return safeRelativePath(result.split(sep).join("/"));
};

const observe = (
  state: ClosureState,
  path: string,
  identity: PiRpcFilesystemIdentity,
): void => {
  incrementFilesystemEntryCount(state);
  state.observed.push({ identity, path });
};

const incrementFilesystemEntryCount = (state: ClosureState): void => {
  state.filesystemEntryCount += 1;
  if (
    state.filesystemEntryCount > piRpcArtifactLimits.maximumFilesystemEntries
  ) {
    invalidArtifact();
  }
};

const incrementExcludedBinEntryCount = (state: ClosureState): void => {
  state.excludedBinEntryCount += 1;
  if (
    state.excludedBinEntryCount > piRpcArtifactLimits.maximumExcludedBinEntries
  ) {
    invalidArtifact();
  }
};

const requireSafeRegularFile = (
  metadata: PiRpcFilesystemIdentity,
  maximumBytes: number,
): void => {
  if (
    metadata.type !== "file" ||
    metadata.linkCount !== 1n ||
    metadata.size < 0n ||
    metadata.size > BigInt(maximumBytes)
  ) {
    invalidArtifact();
  }
};

const readStableFile = (
  path: string,
  maximumBytes: number,
): {
  readonly bytes: Buffer;
  readonly identity: PiRpcFilesystemIdentity;
  readonly sha256: string;
} => {
  const pathIdentity = inspectPath(path);
  requireSafeRegularFile(pathIdentity, maximumBytes);
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = identityOf(fstatSync(descriptor, { bigint: true }));
    requireSafeRegularFile(opened, maximumBytes);
    if (!sameIdentity(pathIdentity, opened)) invalidArtifact();
    const bytes = readFileSync(descriptor);
    const afterRead = identityOf(fstatSync(descriptor, { bigint: true }));
    const afterPath = inspectPath(path);
    if (
      bytes.byteLength !== Number(opened.size) ||
      !sameIdentity(opened, afterRead) ||
      !sameIdentity(opened, afterPath)
    ) {
      invalidArtifact();
    }
    return { bytes, identity: opened, sha256: digest(bytes) };
  } finally {
    closeSync(descriptor);
  }
};

const comparePaths = (
  left: UnorderedClosureEntry,
  right: UnorderedClosureEntry,
): number =>
  comparePiRpcManifestRelativePaths(left.relativePath, right.relativePath);

const recordClosureContent = (
  context: WalkContext,
  relativePath: string,
  file: ReturnType<typeof readStableFile>,
): void => {
  if (relativePath === "package.json") {
    context.state.packageManifestText = new TextDecoder("utf-8", {
      fatal: true,
    }).decode(file.bytes);
  }
  if (relativePath === context.entryRelativePath) {
    context.state.entrySha256 = file.sha256;
  }
};

const addClosureEntry = (
  state: ClosureState,
  relativePath: string,
  file: ReturnType<typeof readStableFile>,
): void => {
  state.entries.push(
    Object.freeze({
      byteCount: file.bytes.byteLength,
      executable: (file.identity.mode & 0o111) !== 0,
      relativePath,
      sha256: file.sha256,
    }),
  );
};

const recordFile = (context: WalkContext, path: string): void => {
  const relativePath = relativeManifestPath(context.root, path);
  const file = readStableFile(path, piRpcArtifactLimits.maximumFileBytes);
  observe(context.state, path, file.identity);
  context.state.fileCount += 1;
  context.state.totalBytes += file.bytes.byteLength;
  if (
    context.state.fileCount > piRpcArtifactLimits.maximumFiles ||
    context.state.totalBytes > piRpcArtifactLimits.maximumTotalBytes
  ) {
    invalidArtifact();
  }
  addClosureEntry(context.state, relativePath, file);
  recordClosureContent(context, relativePath, file);
};

const isExcludedBinDirectory = (root: string, path: string): boolean => {
  const relativePath = relativeManifestPath(root, path);
  return (
    relativePath === "node_modules/.bin" ||
    (relativePath.startsWith("node_modules/") &&
      relativePath.endsWith("/node_modules/.bin"))
  );
};

const countExcludedBinTree = (state: ClosureState, directory: string): void => {
  const identity = inspectPath(directory);
  if (identity.type !== "directory") invalidArtifact();
  observe(state, directory, identity);
  readdirSync(directory).forEach((name) => {
    safeRelativePath(name);
    const path = join(directory, name);
    const metadata = lstatSync(path, { bigint: true });
    if (metadata.isDirectory() && !metadata.isSymbolicLink()) {
      countExcludedBinTree(state, path);
    } else {
      incrementFilesystemEntryCount(state);
      incrementExcludedBinEntryCount(state);
    }
  });
};

const walkDirectory = (context: WalkContext, directory: string): void => {
  const directoryIdentity = inspectPath(directory);
  if (directoryIdentity.type !== "directory") invalidArtifact();
  observe(context.state, directory, directoryIdentity);
  const names = readdirSync(directory).sort();
  names.forEach((name) => {
    safeRelativePath(name);
    const path = join(directory, name);
    const metadata = inspectPath(path);
    if (metadata.type === "directory") {
      if (isExcludedBinDirectory(context.root, path)) {
        countExcludedBinTree(context.state, path);
      } else {
        walkDirectory(context, path);
      }
    } else if (metadata.type === "file") {
      recordFile(context, path);
    } else {
      invalidArtifact();
    }
  });
};

const assertObservations = (observed: readonly ObservedPath[]): void => {
  observed.forEach((entry) => {
    if (!sameIdentity(inspectPath(entry.path), entry.identity)) {
      invalidArtifact();
    }
  });
};

const initialClosureState = (): ClosureState => ({
  entries: [],
  entrySha256: undefined,
  excludedBinEntryCount: 0,
  fileCount: 0,
  filesystemEntryCount: 0,
  observed: [],
  packageManifestText: undefined,
  totalBytes: 0,
});

const findPackageRoot = (entryPath: string): string => {
  const filesystemRoot = resolve(entryPath, sep);
  const search = (directory: string): string => {
    if (existsSync(join(directory, "package.json"))) return directory;
    if (directory === filesystemRoot || dirname(directory) === directory) {
      return invalidArtifact();
    }
    return search(dirname(directory));
  };
  return search(dirname(entryPath));
};

const validateManifest = (
  manifestText: string | undefined,
  packageRoot: string,
  entryPath: string,
): { readonly name: string; readonly version: string } => {
  if (manifestText === undefined) return invalidArtifact();
  const manifest = decodePackageManifest(manifestText);
  if (
    manifest.name !== PACKAGE_NAME ||
    !PACKAGE_NAME_PATTERN.test(manifest.name) ||
    !PACKAGE_VERSION_PATTERN.test(manifest.version)
  ) {
    return invalidArtifact();
  }
  const binPath = safeRelativePath(
    manifest.bin.pi.startsWith("./")
      ? manifest.bin.pi.slice(2)
      : manifest.bin.pi,
  );
  if (resolve(packageRoot, binPath) !== entryPath) return invalidArtifact();
  return { name: manifest.name, version: manifest.version };
};

const serializeManifest = (
  entries: readonly PiRpcPackageClosureEntry[],
): { readonly bytes: number; readonly sha256: string } => {
  const serialized = JSON.stringify(
    entries.map(({ byteCount, executable, relativePath, sha256 }) => ({
      byteCount,
      executable,
      relativePath,
      sha256,
    })),
  );
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > piRpcArtifactLimits.maximumManifestBytes) invalidArtifact();
  return { bytes, sha256: digest(serialized) };
};

const orderedEntries = (
  state: ClosureState,
): readonly PiRpcPackageClosureEntry[] =>
  Object.freeze(
    state.entries
      .sort(comparePaths)
      .map((entry, ordinal) => Object.freeze({ ...entry, ordinal })),
  );

const inspectClosure = (
  packageRoot: string,
  entryPath: string,
): InspectedClosure => {
  const entryRelativePath = relativeManifestPath(packageRoot, entryPath);
  const state = initialClosureState();
  walkDirectory({ entryRelativePath, root: packageRoot, state }, packageRoot);
  assertObservations(state.observed);
  const entries = orderedEntries(state);
  const manifest = validateManifest(
    state.packageManifestText,
    packageRoot,
    entryPath,
  );
  if (state.entrySha256 === undefined) return invalidArtifact();
  const serialized = serializeManifest(entries);
  return {
    entries,
    entrySha256: state.entrySha256,
    excludedBinEntryCount: state.excludedBinEntryCount,
    fileCount: state.fileCount,
    manifestBytes: serialized.bytes,
    packageClosureSha256: serialized.sha256,
    packageName: manifest.name,
    packageVersion: manifest.version,
    totalBytes: state.totalBytes,
  };
};

const resolvedArtifactOf = (input: {
  readonly closure: InspectedClosure;
  readonly entry: PiRpcBoundPathIdentity;
  readonly interpreter: ReturnType<typeof inspectInterpreter>;
  readonly packageRoot: PiRpcBoundPathIdentity;
  readonly packageRootPath: string;
}): ResolvedPiRpcArtifact =>
  Object.freeze({
    closureSha256: input.closure.packageClosureSha256,
    entries: input.closure.entries,
    entryPath: input.entry.realpath.path,
    entryPhysicalIdentity: input.entry,
    entrySha256: input.closure.entrySha256,
    excludedBinEntryCount: input.closure.excludedBinEntryCount,
    fileCount: input.closure.fileCount,
    interpreterPath: input.interpreter.binding.realpath.path,
    interpreterPhysicalIdentity: input.interpreter.binding,
    interpreterSha256: input.interpreter.sha256,
    interpreterVersion: PI_RPC_NODE_VERSION,
    manifestBytes: input.closure.manifestBytes,
    packageClosureSha256: input.closure.packageClosureSha256,
    packageName: input.closure.packageName,
    packageRootPath: input.packageRootPath,
    packageRootPhysicalIdentity: input.packageRoot,
    packageVersion: input.closure.packageVersion,
    totalBytes: input.closure.totalBytes,
  });

const inspectInterpreter = (
  interpreterPath: string,
): {
  readonly binding: PiRpcBoundPathIdentity;
  readonly sha256: string;
} => {
  if (process.versions.node !== PI_RPC_NODE_VERSION) invalidArtifact();
  const binding = bindPath(interpreterPath, "file", true);
  const current = bindPath(process.execPath, "file", true);
  if (binding.realpath.path !== current.realpath.path) invalidArtifact();
  const file = readStableFile(
    binding.realpath.path,
    piRpcArtifactLimits.maximumInterpreterBytes,
  );
  if (!sameIdentity(file.identity, binding.realpath.identity)) {
    invalidArtifact();
  }
  assertBoundPath(binding);
  return { binding, sha256: file.sha256 };
};

const resolveArtifact = (
  input: ResolvePiRpcArtifactInput,
): ResolvedPiRpcArtifact => {
  const interpreter = inspectInterpreter(input.interpreterPath);
  const entry = bindPath(input.piExecutablePath, "file", true);
  const packageRootPath = requireAbsolutePath(
    realpathSync.native(findPackageRoot(entry.realpath.path)),
  );
  const packageRoot = bindPath(packageRootPath, "directory", false);
  if (packageRoot.realpath.path !== packageRootPath) invalidArtifact();
  const closure = inspectClosure(packageRootPath, entry.realpath.path);
  assertBoundPath(entry);
  assertBoundPath(packageRoot);
  return resolvedArtifactOf({
    closure,
    entry,
    interpreter,
    packageRoot,
    packageRootPath,
  });
};

const identityView = (identity: PiRpcFilesystemIdentity) => ({
  changedAtNanoseconds: identity.changedAtNanoseconds.toString(),
  device: identity.device.toString(),
  inode: identity.inode.toString(),
  linkCount: identity.linkCount.toString(),
  mode: identity.mode,
  modifiedAtNanoseconds: identity.modifiedAtNanoseconds.toString(),
  size: identity.size.toString(),
  type: identity.type,
});

const bindingView = (binding: PiRpcBoundPathIdentity) => ({
  nofollow: {
    identity: identityView(binding.nofollow.identity),
    path: binding.nofollow.path,
  },
  realpath: {
    identity: identityView(binding.realpath.identity),
    path: binding.realpath.path,
  },
});

const verificationView = (artifact: ResolvedPiRpcArtifact): string =>
  JSON.stringify({
    ...artifact,
    entryPhysicalIdentity: bindingView(artifact.entryPhysicalIdentity),
    interpreterPhysicalIdentity: bindingView(
      artifact.interpreterPhysicalIdentity,
    ),
    packageRootPhysicalIdentity: bindingView(
      artifact.packageRootPhysicalIdentity,
    ),
  });

export const resolvePiRpcArtifact = (
  input: ResolvePiRpcArtifactInput,
): ResolvedPiRpcArtifact => qualify(() => resolveArtifact(input));

export const verifyResolvedPiRpcArtifact = (
  artifact: ResolvedPiRpcArtifact,
): void => {
  qualify(() => {
    const current = resolveArtifact({
      interpreterPath: artifact.interpreterPhysicalIdentity.nofollow.path,
      piExecutablePath: artifact.entryPhysicalIdentity.nofollow.path,
    });
    if (verificationView(current) !== verificationView(artifact)) {
      invalidArtifact();
    }
    return true;
  });
};
