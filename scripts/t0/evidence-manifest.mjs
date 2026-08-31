import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { devNull, homedir, release } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  ADAPTER_IDS,
  asRecord,
  COLLECTOR_BUDGET_MS,
  decodeEvidenceManifest,
  decodeReferenceClass,
  MAXIMUM_ARGV,
  MAXIMUM_ARTIFACT_BYTES,
  MAXIMUM_DIRTY_FILE_BYTES,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_OUTPUT_BYTES,
  MAXIMUM_PACKAGE_MANIFEST_BYTES,
  MAXIMUM_PATH_BYTES,
  PACKED_PACKAGES,
  PROCESS_TIMEOUT_MS,
  REQUIRED_NODE_VERSION,
  REQUIRED_PACKAGE_VERSION,
  SCHEMA_VERSION,
  STANDALONE_ARTIFACTS,
} from "./schema.mjs";

/**
 * @typedef {object} CollectorOptions
 * @property {string} [home]
 * @property {string} [nodeRuntime]
 * @property {Date} [now]
 * @property {string} [referenceClass]
 * @property {string} [root]
 *
 * @typedef {object} ParsedCli
 * @property {"dry-run"} mode
 * @property {string} [referenceClass]
 * @property {string} [root]
 *
 * @typedef {object} ClassifiedRow
 * @property {string} id
 * @property {"artifact_missing" | "fixture_required" | "maia_node_unavailable" | "network_isolation_unproven"} reason
 * @property {"unavailable"} status
 *
 * @typedef {object} ManifestAssembly
 * @property {readonly { id: string; status: string }[]} artifacts
 * @property {string} home
 * @property {CollectorOptions} options
 * @property {string} root
 * @property {ClassifiedRow["reason"]} serve
 */

const parentSegmentPattern = /(^|[\\/])\.\.([\\/]|$)/u;
const windowsDriveQualifiedPattern = /^[A-Za-z]:/u;
const hostileRepositoryPath = "The T0 repository path is hostile.";
const unreadableRepositoryIdentity =
  "The repository identity could not be read.";
const MAXIMUM_GIT_OUTPUT_BYTES = 1024 * 1024;
// O_NOFOLLOW is not uniform across platforms; descriptor identity and the
// post-read fstat remain the portable authority when the flag is absent.
const noFollowFlag =
  typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
export const regularFileOpenFlags = fsConstants.O_RDONLY | noFollowFlag;
const maximumReadOperations = 32;

/**
 * @typedef {Readonly<
 *   | { bytes: Buffer; status: "bytes" }
 *   | { size: number; status: "oversized" }
 * >} BoundedRegularFileRead
 */

export const READ_ONLY_GIT_INHERITED_ENVIRONMENT_NAMES = Object.freeze([
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "PATH",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
]);

export const READ_ONLY_GIT_ENVIRONMENT_ISOLATORS = Object.freeze(
  Object.fromEntries([
    ["GIT_CONFIG_GLOBAL", devNull],
    ["GIT_CONFIG_NOSYSTEM", "1"],
    ["GIT_OPTIONAL_LOCKS", "0"],
    ["GIT_PAGER", "cat"],
    ["GIT_TERMINAL_PROMPT", "0"],
  ]),
);

export const READ_ONLY_GIT_CONFIG_OVERRIDES = Object.freeze([
  "core.fsmonitor=false",
  `core.hooksPath=${devNull}`,
  "core.untrackedCache=false",
  "core.useBuiltinFSMonitor=false",
  "credential.helper=",
]);

export const readOnlyGitPrefixArguments =
  READ_ONLY_GIT_CONFIG_OVERRIDES.flatMap((override) => ["-c", override]);
const booleanFlag = /** @type {const} */ ({ type: "boolean" });
const stringFlag = /** @type {const} */ ({ type: "string" });
/** @type {import("node:util").ParseArgsOptionsConfig} */
const cliFlagOptions = Object.fromEntries([
  ["dry-run", booleanFlag],
  ["reference-class", stringFlag],
  ["root", stringFlag],
]);

const declaredLimits = {
  collectorBudgetMs: COLLECTOR_BUDGET_MS,
  maximumArgv: MAXIMUM_ARGV,
  maximumArtifactBytes: MAXIMUM_ARTIFACT_BYTES,
  maximumDirtyFileBytes: MAXIMUM_DIRTY_FILE_BYTES,
  maximumFlagBytes: MAXIMUM_FLAG_BYTES,
  maximumOutputBytes: MAXIMUM_OUTPUT_BYTES,
  processTimeoutMs: PROCESS_TIMEOUT_MS,
};

const unusedCleanup = /** @type {const} */ ({
  reason: "dry_run_writes_no_state",
  status: "unused",
});

const noRawOutputs = /** @type {const} */ ({
  reason: "dry_run_does_not_capture_output",
  status: "unavailable",
});

const unusedNetworkIsolation = /** @type {const} */ ({
  reason: "network_isolation_unproven",
  status: "unavailable",
});

/** @param {string} left @param {string} right */
export const compareCodeUnits = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

/** @param {unknown} value @returns {unknown} */
export const sortJsonValue = (value) => {
  if (Array.isArray(value)) {
    return value.map((entry) => sortJsonValue(/** @type {unknown} */ (entry)));
  }
  const record = asRecord(value);
  if (record === undefined) return value;
  return Object.fromEntries(
    Object.keys(record)
      .toSorted(compareCodeUnits)
      .map((key) => [key, sortJsonValue(record[key])]),
  );
};

/** @param {readonly string[]} values */
export const uniqueSorted = (values) =>
  [...new Set(values)].toSorted(compareCodeUnits);

/** @param {string} [value] */
export const parseReferenceClass = (value) => {
  if (value === undefined) return "local-unqualified";
  if (
    value === "github-hosted-standard-macos-15-arm64" ||
    value === "local-unqualified"
  ) {
    return decodeReferenceClass(value);
  }
  throw new Error("The T0 reference class is not allowed.");
};

/** @param {string} [nodeRuntime] */
export const assertRequiredNodeRuntime = (nodeRuntime = process.version) => {
  if (nodeRuntime !== REQUIRED_NODE_VERSION) {
    throw new Error(`The T0 collector requires Node ${REQUIRED_NODE_VERSION}.`);
  }
};

/** @param {string} value */
const hasControlCharacter = (value) =>
  Array.from(value, (character) => character.codePointAt(0) ?? 32).some(
    (code) => code < 32,
  );

/** @param {string} value */
const assertBoundedToken = (value) => {
  if (Buffer.byteLength(value, "utf8") > MAXIMUM_PATH_BYTES) {
    throw new Error("The T0 collector argument is too large.");
  }
  if (hasControlCharacter(value)) {
    throw new Error("The T0 collector argument is hostile.");
  }
};

/** @param {readonly string[]} argumentList */
const rejectUnsupportedFlags = (argumentList) => {
  if (argumentList.includes("--execute")) {
    throw new Error("The T0 collector is read-only; execute is unsupported.");
  }
  if (argumentList.includes("--out")) {
    throw new Error("The T0 collector writes no files.");
  }
  if (argumentList.includes("--fixture")) {
    throw new Error("The T0 collector does not populate a fixture.");
  }
};

/** @param {readonly string[]} argumentList */
const assertArgumentBounds = (argumentList) => {
  if (argumentList.length > MAXIMUM_ARGV) {
    throw new Error("The T0 collector argument list is too long.");
  }
  argumentList.forEach((token) => {
    assertBoundedToken(token);
    if (
      token.startsWith("--") &&
      Buffer.byteLength(token, "utf8") > MAXIMUM_FLAG_BYTES
    ) {
      throw new Error("The T0 collector flag is too large.");
    }
  });
};

/** @param {string} value */
const assertSafeInspectPath = (value) => {
  assertBoundedToken(value);
  if (!isAbsolute(value)) {
    throw new Error("The T0 inspect path must be absolute.");
  }
  if (parentSegmentPattern.test(value)) {
    throw new Error("The T0 inspect path is hostile.");
  }
};

/** @param {string} root @param {string} [home] */
export const assertSafeInspectRoot = (root, home = homedir()) => {
  assertSafeInspectPath(root);
  const metadata = lstatSync(root, { throwIfNoEntry: false });
  if (metadata === undefined || metadata.isSymbolicLink()) {
    throw new Error("The T0 inspect root is invalid.");
  }
  if (!metadata.isDirectory()) {
    throw new Error("The T0 inspect root is invalid.");
  }
  // Reject the process profile, not every directory named .maia.
  // Project overlays and a checkout whose folder is .maia remain inspectable.
  const profileHome = resolve(home, ".maia");
  const resolvedRoot = resolve(root);
  if (
    resolvedRoot === profileHome ||
    resolvedRoot.startsWith(`${profileHome}${sep}`)
  ) {
    throw new Error("The T0 inspect root must not use ~/.maia.");
  }
};

/** @param {readonly string[]} argumentList @returns {ParsedCli} */
export const parseEvidenceManifestArguments = (argumentList) => {
  assertArgumentBounds(argumentList);
  rejectUnsupportedFlags(argumentList);
  const { values } = parseArgs({
    args: [...argumentList],
    options: cliFlagOptions,
    strict: true,
  });
  const root = typeof values.root === "string" ? values.root : undefined;
  if (root !== undefined) assertSafeInspectPath(root);
  return {
    mode: "dry-run",
    referenceClass: parseReferenceClass(
      typeof values["reference-class"] === "string"
        ? values["reference-class"]
        : undefined,
    ),
    ...(root === undefined ? {} : { root }),
  };
};

/** @param {NodeJS.ProcessEnv} [source] @returns {NodeJS.ProcessEnv} */
export const readOnlyGitEnvironment = (source = process.env) => {
  /** @type {NodeJS.ProcessEnv} */
  const environment = {};
  READ_ONLY_GIT_INHERITED_ENVIRONMENT_NAMES.forEach((name) => {
    const value = source[name];
    if (typeof value === "string") environment[name] = value;
  });
  return {
    ...environment,
    ...READ_ONLY_GIT_ENVIRONMENT_ISOLATORS,
  };
};

/** @param {string} root @param {readonly string[]} argumentList */
const runGit = (root, argumentList) => {
  const result = spawnSync(
    "git",
    [...readOnlyGitPrefixArguments, ...argumentList],
    {
      cwd: root,
      encoding: "utf8",
      env: readOnlyGitEnvironment(),
      maxBuffer: MAXIMUM_GIT_OUTPUT_BYTES,
      timeout: PROCESS_TIMEOUT_MS,
    },
  );
  if (result.status !== 0 || typeof result.stdout !== "string") {
    throw new Error(unreadableRepositoryIdentity);
  }
  return result.stdout;
};

/** @param {string} root @param {string} candidate */
const isContainedPath = (root, candidate) => {
  if (candidate === root) return true;
  if (!candidate.startsWith(`${root}${sep}`)) return false;
  const relativePath = relative(root, candidate);
  return (
    relativePath.length > 0 &&
    !isAbsolute(relativePath) &&
    !parentSegmentPattern.test(relativePath)
  );
};

/** @param {string} root @param {string} gitPath */
export const assertSafeRepositoryRelativePath = (root, gitPath) => {
  assertBoundedToken(gitPath);
  if (
    gitPath.length === 0 ||
    isAbsolute(gitPath) ||
    windowsDriveQualifiedPattern.test(gitPath) ||
    gitPath.startsWith("\\\\") ||
    parentSegmentPattern.test(gitPath)
  ) {
    throw new Error(hostileRepositoryPath);
  }
  const resolvedRoot = resolve(root);
  const resolvedPath = resolve(resolvedRoot, gitPath);
  if (!isContainedPath(resolvedRoot, resolvedPath)) {
    throw new Error(hostileRepositoryPath);
  }
  return resolvedPath;
};

/** @param {string} porcelain */
const porcelainZEntries = (porcelain) => {
  const tokens = porcelain.split("\0").filter((token) => token.length > 0);
  const reduced = tokens.reduce(
    (state, token) => {
      if (state.expectOrigin) {
        if (token.length === 0) {
          throw new Error(unreadableRepositoryIdentity);
        }
        return { entries: state.entries, expectOrigin: false };
      }
      if (token.length < 3) {
        throw new Error(unreadableRepositoryIdentity);
      }
      const status = token.slice(0, 2);
      return {
        entries: [...state.entries, { path: token.slice(3), status }],
        expectOrigin: status.includes("C") || status.includes("R"),
      };
    },
    /** @type {{ entries: { path: string; status: string }[]; expectOrigin: boolean }} */ ({
      entries: [],
      expectOrigin: false,
    }),
  );
  if (reduced.expectOrigin) {
    throw new Error(unreadableRepositoryIdentity);
  }
  return reduced.entries;
};

/** @param {unknown} error */
const isHostileRepositoryPathError = (error) =>
  error instanceof Error && error.message === hostileRepositoryPath;

/** @param {import("node:fs").Stats} opened @param {import("node:fs").Stats} expected */
const assertUnchangedRegularFile = (opened, expected) => {
  if (
    opened.dev !== expected.dev ||
    opened.ino !== expected.ino ||
    !opened.isFile()
  ) {
    throw new Error(hostileRepositoryPath);
  }
};

/** @param {string} realRoot @param {string} path */
const assertContainedRealPath = (realRoot, path) => {
  const realPath = realpathSync(path);
  if (!isContainedPath(realRoot, realPath)) {
    throw new Error(hostileRepositoryPath);
  }
  return realPath;
};

/**
 * @template T
 * @param {string} path
 * @param {(descriptor: number) => T} read
 * @returns {T}
 */
const withOpenedRegularFile = (path, read) => {
  /** @type {number | undefined} */
  let descriptor;
  let closed = false;
  try {
    descriptor = openSync(path, regularFileOpenFlags);
    const result = read(descriptor);
    closeSync(descriptor);
    closed = true;
    return result;
  } finally {
    if (descriptor !== undefined && !closed) {
      try {
        closeSync(descriptor);
      } catch {
        // Preserve the original open or read failure.
      }
    }
  }
};

/**
 * @param {number} descriptor
 * @param {Buffer} buffer
 * @param {Readonly<{ offset: number; operations: number }> | undefined} [state]
 * @returns {number}
 */
const readOpenedWindow = (descriptor, buffer, state) => {
  const { offset, operations } = state ?? { offset: 0, operations: 0 };
  if (offset === buffer.length) return offset;
  if (operations === maximumReadOperations) {
    throw new Error(unreadableRepositoryIdentity);
  }
  const count = readSync(
    descriptor,
    buffer,
    offset,
    buffer.length - offset,
    offset,
  );
  return count === 0
    ? offset
    : readOpenedWindow(descriptor, buffer, {
        offset: offset + count,
        operations: operations + 1,
      });
};

/**
 * Node 24 has no portable pread bound. fstat the opened descriptor, read
 * at most the proven size plus one byte, then fstat again. Same-inode
 * growth, identity drift, and a filled extra byte fail closed.
 *
 * @param {number} descriptor
 * @param {import("node:fs").Stats} expected
 * @param {number} maximumBytes
 * @returns {BoundedRegularFileRead}
 */
export const readBoundedOpenedRegularFile = (
  descriptor,
  expected,
  maximumBytes,
) => {
  const before = fstatSync(descriptor);
  assertUnchangedRegularFile(before, expected);
  if (before.size > maximumBytes) {
    return { size: before.size, status: "oversized" };
  }
  if (before.size !== expected.size) {
    throw new Error(unreadableRepositoryIdentity);
  }
  const buffer = Buffer.alloc(before.size + 1);
  const bytesRead = readOpenedWindow(descriptor, buffer);
  const after = fstatSync(descriptor);
  assertUnchangedRegularFile(after, expected);
  if (after.size > maximumBytes || bytesRead > maximumBytes) {
    return { size: after.size, status: "oversized" };
  }
  if (after.size !== before.size || bytesRead !== before.size) {
    throw new Error(unreadableRepositoryIdentity);
  }
  return { bytes: buffer.subarray(0, bytesRead), status: "bytes" };
};

/**
 * @param {string} path
 * @param {import("node:fs").Stats} expected
 * @param {number} maximumBytes
 * @returns {BoundedRegularFileRead}
 */
export const readBoundedRegularFileBytes = (path, expected, maximumBytes) => {
  if (!expected.isFile()) throw new Error(hostileRepositoryPath);
  if (expected.size > maximumBytes) {
    return { size: expected.size, status: "oversized" };
  }
  return withOpenedRegularFile(path, (descriptor) =>
    readBoundedOpenedRegularFile(descriptor, expected, maximumBytes),
  );
};

/**
 * @param {{
 *   descriptor: number;
 *   metadata: import("node:fs").Stats;
 *   path: string;
 *   realRoot: string;
 * }} input
 */
const hashOpenedDirtyFile = ({ descriptor, metadata, path, realRoot }) => {
  const opened = fstatSync(descriptor);
  assertUnchangedRegularFile(opened, metadata);
  if (opened.size > MAXIMUM_DIRTY_FILE_BYTES) {
    return `oversized:${String(opened.size)}`;
  }
  if (opened.size !== metadata.size) {
    throw new Error(unreadableRepositoryIdentity);
  }
  const realPath = assertContainedRealPath(realRoot, path);
  const read = readBoundedOpenedRegularFile(
    descriptor,
    opened,
    MAXIMUM_DIRTY_FILE_BYTES,
  );
  if (read.status === "oversized") {
    return `oversized:${String(read.size)}`;
  }
  if (realpathSync(path) !== realPath) {
    throw new Error(hostileRepositoryPath);
  }
  return createHash("sha256").update(read.bytes).digest("hex");
};

/**
 * Node 24 has no portable openat(O_NOFOLLOW) walk. lstat each component,
 * open the leaf with O_NOFOLLOW, then require realpath(leaf) to stay
 * inside realpath(root). A concurrent directory/symlink swap can open
 * bytes that are then discarded; those bytes never enter the digest.
 *
 * @param {string} resolvedRoot
 * @param {string} path
 * @param {import("node:fs").Stats} metadata
 */
const hashRegularDirtyFile = (resolvedRoot, path, metadata) => {
  if (!metadata.isFile()) return "not_regular";
  if (metadata.size > MAXIMUM_DIRTY_FILE_BYTES) {
    return `oversized:${String(metadata.size)}`;
  }
  const realRoot = realpathSync(resolvedRoot);
  try {
    return withOpenedRegularFile(path, (descriptor) =>
      hashOpenedDirtyFile({ descriptor, metadata, path, realRoot }),
    );
  } catch (error) {
    if (isHostileRepositoryPathError(error)) throw error;
    throw new Error(unreadableRepositoryIdentity);
  }
};

/**
 * @param {string} resolvedRoot
 * @param {readonly string[]} segments
 */
const classifyDirtyPathComponents = (resolvedRoot, segments) => {
  const walked = segments.reduce(
    (state, segment, index) => {
      if ("token" in state) return state;
      const current = join(state.current, segment);
      const metadata = lstatSync(current, { throwIfNoEntry: false });
      const isLeaf = index === segments.length - 1;
      if (metadata === undefined) return { current, token: "deleted" };
      if (metadata.isSymbolicLink()) {
        if (isLeaf) return { current, token: "symlink" };
        throw new Error(hostileRepositoryPath);
      }
      if (isLeaf) {
        return {
          current,
          token: hashRegularDirtyFile(resolvedRoot, current, metadata),
        };
      }
      if (!metadata.isDirectory()) return { current, token: "not_regular" };
      return { current };
    },
    /** @type {{ current: string; token?: string }} */ ({
      current: resolvedRoot,
    }),
  );
  if (walked.token === undefined) throw new Error(hostileRepositoryPath);
  return walked.token;
};

/** @param {string} root @param {string} relativePath */
const hashRepositoryPath = (root, relativePath) => {
  const resolvedPath = assertSafeRepositoryRelativePath(root, relativePath);
  const resolvedRoot = resolve(root);
  const segments = relative(resolvedRoot, resolvedPath)
    .split(sep)
    .filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error(hostileRepositoryPath);
  }
  return classifyDirtyPathComponents(resolvedRoot, segments);
};

/** @param {string} root @param {{ path: string; status: string }} entry */
const describeDirtyEntry = (root, entry) =>
  `${entry.status}\t${entry.path}\t${hashRepositoryPath(root, entry.path)}`;

/** @param {string} root @param {string} porcelain */
export const digestDirtyTree = (root, porcelain) => {
  const entries = porcelainZEntries(porcelain);
  if (entries.length === 0) {
    throw new Error(unreadableRepositoryIdentity);
  }
  return createHash("sha256")
    .update(
      entries
        .map((entry) => describeDirtyEntry(root, entry))
        .toSorted(compareCodeUnits)
        .join("\n"),
    )
    .digest("hex");
};

/** @param {string} root */
export const collectSourceIdentity = (root) => {
  const revision = runGit(root, ["rev-parse", "HEAD"]).replace(/[\n\r]+$/u, "");
  const porcelain = runGit(root, ["status", "--porcelain", "-z", "-uall"]);
  if (porcelain.length === 0) {
    return { digest: revision, kind: "clean", revision };
  }
  return {
    digest: digestDirtyTree(root, porcelain),
    kind: "working-tree",
    revision,
  };
};

/** @param {string} path */
export const observeRegularFile = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size <= 0 ||
    metadata.size > MAXIMUM_ARTIFACT_BYTES
  ) {
    return { reason: "artifact_missing", status: "unavailable" };
  }
  try {
    const read = readBoundedRegularFileBytes(
      path,
      metadata,
      MAXIMUM_ARTIFACT_BYTES,
    );
    if (read.status !== "bytes" || read.bytes.length === 0) {
      return { reason: "artifact_missing", status: "unavailable" };
    }
    return {
      bytes: read.bytes.length,
      path,
      sha256: createHash("sha256").update(read.bytes).digest("hex"),
      status: "observed",
    };
  } catch {
    return { reason: "artifact_missing", status: "unavailable" };
  }
};

/** @param {string} path */
export const readDeclaredPackageVersion = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size <= 0 ||
    metadata.size > MAXIMUM_PACKAGE_MANIFEST_BYTES
  ) {
    return "unavailable";
  }
  try {
    const read = readBoundedRegularFileBytes(
      path,
      metadata,
      MAXIMUM_PACKAGE_MANIFEST_BYTES,
    );
    if (read.status !== "bytes") return "unavailable";
    const parsed = /** @type {unknown} */ (
      JSON.parse(read.bytes.toString("utf8"))
    );
    const version = asRecord(parsed)?.version;
    return typeof version === "string" && version.length > 0
      ? version
      : "unavailable";
  } catch {
    return "unavailable";
  }
};

/** @param {string} [home] */
export const inspectProfileHome = (home = homedir()) => {
  const path = join(home, ".maia");
  lstatSync(path, { throwIfNoEntry: false });
  return {
    reason: "maia_node_unavailable",
    status: "unavailable",
  };
};

/** @param {string} id @param {ClassifiedRow["reason"]} reason */
const classifiedRow = (id, reason) => ({
  id,
  reason,
  status: "unavailable",
});

/** @param {ClassifiedRow["reason"]} serve */
const capabilityRows = (serve) =>
  [
    classifiedRow("authenticated_local_ipc", "maia_node_unavailable"),
    classifiedRow("clean_host_packed_install", "artifact_missing"),
    classifiedRow("disconnected_network", "network_isolation_unproven"),
    classifiedRow("isolated_three_project_fixture", "fixture_required"),
    classifiedRow("node_background_rejected", serve),
    classifiedRow("node_serve_rejected", serve),
    classifiedRow("packed_0_1_0_tarball_closure", "artifact_missing"),
    classifiedRow("sqlite_restart_identity", "maia_node_unavailable"),
  ].toSorted((left, right) => compareCodeUnits(left.id, right.id));

/** @param {string} root */
const collectPackedArtifacts = (root) =>
  PACKED_PACKAGES.map((entry) => {
    const declaredVersion = readDeclaredPackageVersion(
      join(root, entry.directory, "package.json"),
    );
    const file = observeRegularFile(join(root, entry.directory, entry.tarball));
    if (file.status !== "observed") {
      return {
        declaredVersion,
        id: entry.id,
        kind: "npm-tarball",
        reason: "artifact_missing",
        requiredVersion: REQUIRED_PACKAGE_VERSION,
        status: "unavailable",
      };
    }
    return {
      bytes: file.bytes,
      declaredVersion,
      id: entry.id,
      kind: "npm-tarball",
      path: file.path,
      requiredVersion: REQUIRED_PACKAGE_VERSION,
      sha256: file.sha256,
      status: "observed",
    };
  });

/** @param {string} root */
const collectStandaloneArtifacts = (root) =>
  STANDALONE_ARTIFACTS.map((entry) => {
    const file = observeRegularFile(join(root, entry.relativePath));
    if (file.status !== "observed") {
      return {
        id: entry.id,
        kind: "standalone",
        reason: "artifact_missing",
        status: "unavailable",
      };
    }
    return {
      bytes: file.bytes,
      id: entry.id,
      kind: "standalone",
      path: file.path,
      sha256: file.sha256,
      status: "observed",
    };
  });

/** @param {readonly { id: string; status: string }[]} artifacts */
const requiredArtifactMissing = (artifacts) =>
  artifacts.some(
    (entry) =>
      entry.id !== "maia-cli-standalone" && entry.status !== "observed",
  );

/** @param {string} nodeStandaloneStatus */
const serveReason = (nodeStandaloneStatus) =>
  nodeStandaloneStatus === "observed"
    ? "maia_node_unavailable"
    : "artifact_missing";

/** @param {readonly { id: string; status: string }[]} artifacts */
const classifiedReasons = (artifacts) =>
  uniqueSorted([
    ...(requiredArtifactMissing(artifacts) ? ["artifact_missing"] : []),
    "fixture_required",
    "maia_node_unavailable",
    "network_isolation_unproven",
  ]);

/** @param {readonly { id: string; status: string }[]} artifacts */
const failClosedOutcome = (artifacts) => ({
  overall: "fail_closed",
  reasons: classifiedReasons(artifacts),
  t0Complete: false,
});

/** @param {string} [referenceClass] */
const observeHost = (referenceClass) => ({
  arch: process.arch,
  image: { reason: "reference_image_unproven", status: "unavailable" },
  osRelease: release(),
  platform: process.platform,
  referenceClass: parseReferenceClass(referenceClass),
});

/** @param {ManifestAssembly} input */
const manifestFields = (input) => ({
  adapters: ADAPTER_IDS.map((id) => classifiedRow(id, "fixture_required")),
  artifacts: input.artifacts,
  capabilities: capabilityRows(input.serve),
  capturedAt: (input.options.now ?? new Date()).toISOString(),
  claim: "No T0 wave or story is closed.",
  cleanup: unusedCleanup,
  commandIds: { reason: "maia_node_unavailable", status: "unavailable" },
  completeness: "diagnostic",
  entityIds: { reason: "fixture_required", status: "unavailable" },
  fixture: { reason: "fixture_required", status: "unavailable" },
  host: observeHost(input.options.referenceClass),
  limits: declaredLimits,
  mode: "dry-run",
  networkIsolation: unusedNetworkIsolation,
  nodeAvailability: inspectProfileHome(input.home),
  nodeRuntime: input.options.nodeRuntime ?? process.version,
  outcome: failClosedOutcome(input.artifacts),
  rawOutputs: noRawOutputs,
  requiredNode: REQUIRED_NODE_VERSION,
  schemaVersion: SCHEMA_VERSION,
  source: collectSourceIdentity(input.root),
  winClaim: false,
});

/** @param {ManifestAssembly} input */
const assembleManifest = (input) =>
  decodeEvidenceManifest(manifestFields(input));

/** @param {CollectorOptions} [options] */
export const collectEvidenceManifest = (options = {}) => {
  const started = Date.now();
  const home = options.home ?? homedir();
  const root = options.root ?? repositoryRoot;
  assertSafeInspectRoot(root, home);
  const artifacts = [
    ...collectPackedArtifacts(root),
    ...collectStandaloneArtifacts(root),
  ].toSorted((left, right) => compareCodeUnits(left.id, right.id));
  const nodeStandalone = artifacts.find(
    (entry) => entry.id === "maia-node-standalone",
  );
  const manifest = assembleManifest({
    artifacts,
    home,
    options,
    root,
    serve: serveReason(nodeStandalone?.status ?? "unavailable"),
  });
  if (Date.now() - started > COLLECTOR_BUDGET_MS) {
    throw new Error("The T0 collector exceeded its budget.");
  }
  return manifest;
};

/** @param {unknown} manifest */
export const serializeEvidenceManifest = (manifest) => {
  const encoded = `${JSON.stringify(sortJsonValue(manifest))}\n`;
  if (Buffer.byteLength(encoded, "utf8") > MAXIMUM_OUTPUT_BYTES) {
    throw new Error("The T0 evidence manifest exceeded the byte bound.");
  }
  return encoded;
};

/** @param {readonly string[]} argumentList @param {CollectorOptions} [options] */
export const runEvidenceManifestCli = (argumentList, options = {}) => {
  const parsed = parseEvidenceManifestArguments(argumentList);
  const nodeRuntime = options.nodeRuntime ?? process.version;
  assertRequiredNodeRuntime(nodeRuntime);
  return collectEvidenceManifest({
    ...options,
    nodeRuntime,
    referenceClass: parsed.referenceClass,
    ...(parsed.root === undefined ? {} : { root: parsed.root }),
  });
};

if (isDirectRun(import.meta.url)) {
  try {
    const manifest = runEvidenceManifestCli(process.argv.slice(2));
    process.stdout.write(serializeEvidenceManifest(manifest));
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    console.error(failure);
    process.exitCode = 1;
  }
}
