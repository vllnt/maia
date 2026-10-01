import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import * as Schema from "effect/Schema";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  assertRequiredNodeRuntime,
  assertSafeInspectRoot,
  assertSafeRepositoryRelativePath,
  compareCodeUnits,
  readBoundedOpenedRegularFile,
  regularFileOpenFlags,
  sortJsonValue,
  uniqueSorted,
} from "./evidence-manifest.mjs";
import {
  decodePackageInventory,
  decodeUntrustedPackageManifest,
  INTENDED_UNCREATED_PACKAGE,
  MAXIMUM_ARGV,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_NPM_VERSION_BYTES,
  MAXIMUM_OUTPUT_BYTES,
  MAXIMUM_PACK_ENTRIES,
  MAXIMUM_PACK_OUTPUT_BYTES,
  MAXIMUM_PACKAGE_MANIFEST_BYTES,
  MAXIMUM_PACKED_BYTES,
  MAXIMUM_PATH_BYTES,
  MAXIMUM_UNPACKED_BYTES,
  NODE_PACKAGE_EXECUTABLE_FILES,
  PACKAGE_INVENTORY_BUDGET_MS,
  PACKAGE_INVENTORY_SCHEMA_VERSION,
  PACKED_PACKAGES,
  PROCESS_TIMEOUT_MS,
  PUBLIC_PACKAGE_BINARIES,
  REQUIRED_NODE_VERSION,
  REQUIRED_PACKAGE_MANAGER,
  REQUIRED_PACKAGE_VERSION,
} from "./schema.mjs";

/**
 * @typedef {object} PackInvocation
 * @property {string} cwd
 * @property {Readonly<NodeJS.ProcessEnv>} environment
 * @property {number} maximumOutputBytes
 * @property {number} timeoutMs
 *
 * @typedef {object} PackSpawnResult
 * @property {Error} [error]
 * @property {string} [signal]
 * @property {number} [status]
 * @property {string} stderr
 * @property {string} stdout
 *
 * @typedef {object} CollectorOptions
 * @property {Readonly<NodeJS.ProcessEnv>} [environment]
 * @property {string} [home]
 * @property {string} [nodeRuntime]
 * @property {() => string} [npmVersion]
 * @property {Date} [now]
 * @property {string} [root]
 * @property {(input: PackInvocation) => PackSpawnResult} [runNpmPack]
 *
 * @typedef {object} ParsedCli
 * @property {"dry-run"} mode
 * @property {string} [root]
 *
 * @typedef {object} ManifestFields
 * @property {readonly string[]} bin
 * @property {Readonly<Record<string, string>>} [dependencies]
 * @property {Readonly<Record<string, string>>} [devDependencies]
 * @property {string} [enginesNode]
 * @property {boolean} filesDeclared
 * @property {boolean} hasExports
 * @property {string} name
 * @property {Readonly<Record<string, string>>} [optionalDependencies]
 * @property {string} packageManager
 * @property {Readonly<Record<string, string>>} [peerDependencies]
 * @property {boolean} private
 * @property {string} publishAccess
 * @property {readonly string[]} publishExecutableFiles
 * @property {string} version
 *
 * @typedef {object} InvalidManifest
 * @property {string} reason
 * @property {"invalid"} status
 *
 * @typedef {object} ValidManifest
 * @property {"ok"} status
 * @property {ManifestFields} value
 *
 * @typedef {InvalidManifest | ValidManifest} ManifestRead
 *
 * @typedef {"malformed_json" | "manifest_invalid" | "nonzero" | "oversized" | "spawn_error" | "timeout"} PackFailureReason
 *
 * @typedef {object} ObservedPack
 * @property {boolean} createdTarball
 * @property {number} entryCount
 * @property {string} filename
 * @property {readonly string[]} files
 * @property {string} observedName
 * @property {string} observedVersion
 * @property {number} packedBytes
 * @property {"observed"} status
 * @property {number} unpackedBytes
 *
 * @typedef {object} UnavailablePack
 * @property {PackFailureReason} reason
 * @property {"unavailable"} status
 *
 * @typedef {ObservedPack | UnavailablePack} PackInventory
 *
 * @typedef {object} PackedPackageEntry
 * @property {string} directory
 * @property {string} id
 * @property {string} tarball
 *
 * @typedef {object} InventoryContext
 * @property {Readonly<NodeJS.ProcessEnv>} environment
 * @property {string} root
 * @property {(input: PackInvocation) => PackSpawnResult} runNpmPack
 */

const booleanFlag = /** @type {const} */ ({ type: "boolean" });
const stringFlag = /** @type {const} */ ({ type: "string" });
/** @type {import("node:util").ParseArgsOptionsConfig} */
const cliFlagOptions = Object.fromEntries([
  ["dry-run", booleanFlag],
  ["root", stringFlag],
]);

const maiaosNamePattern = /^@maiaos\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const workspaceProtocolPattern = /^(?:catalog|file|link|workspace):/u;
const parentSegmentPattern = /(^|[\\/])\.\.([\\/]|$)/u;
const sourcePathPattern =
  /(^|\/)(?:src|scripts|tests?|__tests__|\.test-dist|\.github)(?:\/|$)|(?:^|\/)tsconfig[^/]*\.json$|\.(?:c|m)?ts$/u;
const credentialPathPattern =
  /(^|\/)(?:\.env(?:\..*)?|\.npmrc|id_rsa|credentials(?:\.json)?|.*\.(?:pem|key))$/u;
const lockPathPattern =
  /(^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|npm-shrinkwrap\.json|registry-lock\.json)$/u;
const pluginPathPattern =
  /(^|\/)(?:plugins|\.codex-plugin|\.maia-plugin)(?:\/|$)/u;
const containedLeakPathPattern = /(^|\/)(?:node_modules|\.git|\.maia)(?:\/|$)/u;

const unusedCleanup = /** @type {const} */ ({
  reason: "dry_run_writes_no_state",
  status: "unused",
});

const toolchainNpmUnresolved =
  "The Node 24.19.0 toolchain npm could not be resolved.";
const unreadableNpmVersion = "The npm version identity could not be read.";
const isolatedUserConfigName = "user.npmrc";
const isolatedGlobalConfigName = "global.npmrc";

export const ISOLATED_NPM_INHERITED_ENVIRONMENT_NAMES = Object.freeze([
  "LANG",
  "LC_ALL",
  "PATH",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
]);

const declaredLimits = {
  collectorBudgetMs: PACKAGE_INVENTORY_BUDGET_MS,
  maximumArgv: MAXIMUM_ARGV,
  maximumFlagBytes: MAXIMUM_FLAG_BYTES,
  maximumOutputBytes: MAXIMUM_OUTPUT_BYTES,
  maximumPackageManifestBytes: MAXIMUM_PACKAGE_MANIFEST_BYTES,
  maximumPackedBytes: MAXIMUM_PACKED_BYTES,
  maximumPackEntries: MAXIMUM_PACK_ENTRIES,
  maximumPackOutputBytes: MAXIMUM_PACK_OUTPUT_BYTES,
  maximumPathBytes: MAXIMUM_PATH_BYTES,
  maximumUnpackedBytes: MAXIMUM_UNPACKED_BYTES,
  processTimeoutMs: PROCESS_TIMEOUT_MS,
};

const npmPackFileSchema = Schema.Union([
  Schema.String,
  Schema.Struct({
    path: Schema.String,
  }),
]);

const npmPackRecordSchema = Schema.Struct({
  entryCount: Schema.Int.check(Schema.isGreaterThan(0)),
  filename: Schema.String,
  files: Schema.Array(npmPackFileSchema),
  name: Schema.String,
  size: Schema.Int.check(Schema.isGreaterThan(0)),
  unpackedSize: Schema.Int.check(Schema.isGreaterThan(0)),
  version: Schema.String,
});

const decodeNpmPackRecord = Schema.decodeUnknownSync(npmPackRecordSchema, {
  errors: "all",
  onExcessProperty: "ignore",
  reportInput: false,
});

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

/** @param {readonly string[]} argumentList @returns {ParsedCli} */
export const parsePackageInventoryArguments = (argumentList) => {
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
    ...(root === undefined ? {} : { root }),
  };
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

/** @param {string} [execPath] */
export const resolveToolchainNpm = (execPath = process.execPath) => {
  if (process.version !== REQUIRED_NODE_VERSION) {
    throw new Error(`The T0 collector requires Node ${REQUIRED_NODE_VERSION}.`);
  }
  const shimName = process.platform === "win32" ? "npm.cmd" : "npm";
  const shim = join(dirname(execPath), shimName);
  const metadata = lstatSync(shim, { throwIfNoEntry: false });
  if (metadata === undefined) {
    throw new Error(toolchainNpmUnresolved);
  }
  const prefix = realpathSync(join(dirname(execPath), ".."));
  const resolved = realpathSync(shim);
  const resolvedMetadata = lstatSync(resolved, { throwIfNoEntry: false });
  if (
    resolvedMetadata === undefined ||
    resolvedMetadata.isSymbolicLink() ||
    !resolvedMetadata.isFile() ||
    !isContainedPath(prefix, resolved)
  ) {
    throw new Error(toolchainNpmUnresolved);
  }
  return resolved;
};

/** @param {string} home */
export const isolatedNpmForcedSettings = (home) =>
  Object.fromEntries([
    ["HOME", home],
    ["USERPROFILE", home],
    ["npm_config_audit", "false"],
    ["npm_config_cache", join(home, "npm-cache")],
    ["npm_config_dry_run", "true"],
    ["npm_config_fund", "false"],
    ["npm_config_fetch_retries", "0"],
    ["npm_config_globalconfig", join(home, isolatedGlobalConfigName)],
    ["npm_config_https_proxy", ""],
    ["npm_config_ignore_scripts", "true"],
    ["npm_config_logs_dir", join(home, "npm-logs")],
    ["npm_config_noproxy", "*"],
    ["npm_config_offline", "true"],
    ["npm_config_prefix", join(home, "npm-prefix")],
    ["npm_config_proxy", ""],
    ["npm_config_update_notifier", "false"],
    ["npm_config_userconfig", join(home, isolatedUserConfigName)],
  ]);

/**
 * @param {string} home
 * @param {NodeJS.ProcessEnv} [source]
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedNpmEnvironment = (home, source = process.env) => {
  /** @type {NodeJS.ProcessEnv} */
  const environment = {};
  ISOLATED_NPM_INHERITED_ENVIRONMENT_NAMES.forEach((name) => {
    const value = source[name];
    if (typeof value === "string") environment[name] = value;
  });
  return {
    ...environment,
    ...isolatedNpmForcedSettings(home),
  };
};

/** @param {string} home */
const prepareIsolatedNpmHome = (home) => {
  writeFileSync(join(home, isolatedUserConfigName), "");
  writeFileSync(join(home, isolatedGlobalConfigName), "");
};

/**
 * @param {string} command
 * @param {readonly string[]} argumentList
 * @param {object} options
 * @param {string} [options.cwd]
 * @param {Readonly<NodeJS.ProcessEnv>} options.environment
 * @param {number} options.maximumOutputBytes
 * @param {number} options.timeoutMs
 */
const spawnToolchainNpm = (command, argumentList, options) => {
  const result = spawnSync(process.execPath, [command, ...argumentList], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    encoding: "utf8",
    env: options.environment,
    maxBuffer: options.maximumOutputBytes,
    timeout: options.timeoutMs,
  });
  return {
    ...(result.error === undefined ? {} : { error: result.error }),
    ...(typeof result.signal === "string" ? { signal: result.signal } : {}),
    ...(typeof result.status === "number" ? { status: result.status } : {}),
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    stdout: typeof result.stdout === "string" ? result.stdout : "",
  };
};

/** @param {PackInvocation} input */
const defaultRunNpmPack = (input) => {
  try {
    return spawnToolchainNpm(
      resolveToolchainNpm(),
      ["pack", "--dry-run", "--json", "--ignore-scripts"],
      {
        cwd: input.cwd,
        environment: input.environment,
        maximumOutputBytes: input.maximumOutputBytes,
        timeoutMs: input.timeoutMs,
      },
    );
  } catch (error) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      stderr: "",
      stdout: "",
    };
  }
};

/** @param {string} value @param {number} maximumBytes */
const exceedsBound = (value, maximumBytes) =>
  Buffer.byteLength(value, "utf8") > maximumBytes;

/** @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} cwd */
const defaultNpmVersion = (environment, cwd) => {
  const result = spawnToolchainNpm(resolveToolchainNpm(), ["--version"], {
    cwd,
    environment,
    maximumOutputBytes: MAXIMUM_NPM_VERSION_BYTES,
    timeoutMs: PROCESS_TIMEOUT_MS,
  });
  if (
    result.error !== undefined ||
    result.status !== 0 ||
    exceedsBound(result.stdout, MAXIMUM_NPM_VERSION_BYTES) ||
    exceedsBound(result.stderr, MAXIMUM_NPM_VERSION_BYTES)
  ) {
    throw new Error(unreadableNpmVersion);
  }
  const version = result.stdout.trim();
  if (version.length === 0 || hasControlCharacter(version)) {
    throw new Error(unreadableNpmVersion);
  }
  return version;
};

/**
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {string} cwd
 */
export const readToolchainNpmVersion = (environment, cwd) =>
  defaultNpmVersion(environment, cwd);

/** @param {string} name */
export const nameScopeOf = (name) =>
  maiaosNamePattern.test(name) ? "maiaos" : "invalid";

/** @param {string} path */
export const classifyPackPath = (path) => {
  const normalized = path.replaceAll("\\", "/");
  if (normalized.length === 0 || hasControlCharacter(normalized)) {
    return "source";
  }
  if (credentialPathPattern.test(normalized)) return "credential";
  if (lockPathPattern.test(normalized)) return "lock";
  if (pluginPathPattern.test(normalized)) return "plugin";
  if (containedLeakPathPattern.test(normalized)) return "source";
  if (
    sourcePathPattern.test(normalized) &&
    !normalized.endsWith(".d.ts") &&
    !normalized.endsWith(".d.ts.map")
  ) {
    return "source";
  }
};

/** @param {Readonly<Record<string, string>>} [dependencies] */
const hasWorkspaceProtocol = (dependencies) =>
  dependencies !== undefined &&
  Object.values(dependencies).some((value) =>
    workspaceProtocolPattern.test(value),
  );

/** @param {string} reason @returns {InvalidManifest} */
const invalidManifest = (reason) => ({ reason, status: "invalid" });

/** @param {PackFailureReason} reason @returns {UnavailablePack} */
const unavailablePack = (reason) => ({ reason, status: "unavailable" });

/** @param {unknown} parsed @returns {ManifestRead} */
const parseManifestDocument = (parsed) =>
  decodeUntrustedPackageManifest(parsed);

/** @param {import("node:fs").Stats} opened @param {import("node:fs").Stats} expected */
const sameOpenedIdentity = (opened, expected) =>
  opened.dev === expected.dev && opened.ino === expected.ino && opened.isFile();

/**
 * @param {object} input
 * @param {number} input.descriptor
 * @param {import("node:fs").Stats} input.metadata
 * @param {string} input.path
 * @param {string} [input.realRoot]
 * @returns {ManifestRead}
 */
const readOpenedManifest = (input) => {
  if (!sameOpenedIdentity(fstatSync(input.descriptor), input.metadata)) {
    return invalidManifest("manifest_invalid");
  }
  if (
    input.realRoot !== undefined &&
    !isContainedPath(input.realRoot, realpathSync(input.path))
  ) {
    return invalidManifest("manifest_invalid");
  }
  const read = readBoundedOpenedRegularFile(
    input.descriptor,
    input.metadata,
    MAXIMUM_PACKAGE_MANIFEST_BYTES,
  );
  if (read.status === "oversized") {
    return invalidManifest("oversized");
  }
  if (
    input.realRoot !== undefined &&
    !isContainedPath(input.realRoot, realpathSync(input.path))
  ) {
    return invalidManifest("manifest_invalid");
  }
  return parseManifestDocument(JSON.parse(read.bytes.toString("utf8")));
};

/**
 * Node 24 has no portable openat(O_NOFOLLOW) walk. lstat each component,
 * open the leaf with O_NOFOLLOW, then require realpath(leaf) to stay
 * inside realpath(root) when the caller passes a root.
 *
 * @param {string} path
 * @param {string} [realRoot]
 * @returns {ManifestRead}
 */
export const readPackageManifest = (path, realRoot) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size <= 0
  ) {
    return invalidManifest("manifest_invalid");
  }
  if (metadata.size > MAXIMUM_PACKAGE_MANIFEST_BYTES) {
    return invalidManifest("oversized");
  }
  /** @type {number | undefined} */
  let descriptor;
  try {
    descriptor = openSync(path, regularFileOpenFlags);
    return readOpenedManifest({ descriptor, metadata, path, realRoot });
  } catch (error) {
    return invalidManifest(
      error instanceof SyntaxError ? "malformed_json" : "manifest_invalid",
    );
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
};

/** @typedef {"hostile" | "missing" | "present"} DirectoryClass */

/**
 * @param {{ current: string; status: DirectoryClass }} state
 * @param {string} segment
 * @returns {{ current: string; status: DirectoryClass }}
 */
const advanceDirectoryWalk = (state, segment) => {
  if (state.status !== "present") return state;
  const current = join(state.current, segment);
  const metadata = lstatSync(current, { throwIfNoEntry: false });
  if (metadata === undefined) return { current, status: "missing" };
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    return { current, status: "hostile" };
  }
  return { current, status: "present" };
};

/**
 * @param {string} resolvedRoot
 * @param {readonly string[]} segments
 * @returns {DirectoryClass}
 */
const walkDirectorySegments = (resolvedRoot, segments) => {
  const walked = segments.reduce(advanceDirectoryWalk, {
    current: resolvedRoot,
    status: /** @type {DirectoryClass} */ ("present"),
  });
  if (walked.status !== "present") return walked.status;
  const realRoot = realpathSync(resolvedRoot);
  const realPath = realpathSync(walked.current);
  if (!isContainedPath(realRoot, realPath)) return "hostile";
  return realpathSync(walked.current) === realPath ? "present" : "hostile";
};

/**
 * @param {string} root
 * @param {string} relativeDirectory
 * @returns {"hostile" | "missing" | "present"}
 */
const classifyFixedDirectory = (root, relativeDirectory) => {
  try {
    const resolvedPath = assertSafeRepositoryRelativePath(
      root,
      relativeDirectory,
    );
    const resolvedRoot = resolve(root);
    const segments = relative(resolvedRoot, resolvedPath)
      .split(sep)
      .filter((segment) => segment.length > 0);
    if (
      segments.length === 0 ||
      segments.some((segment) => segment === "." || segment === "..")
    ) {
      return "hostile";
    }
    return walkDirectorySegments(resolvedRoot, segments);
  } catch {
    return "hostile";
  }
};

/**
 * @typedef {object} DecodedPackRecord
 * @property {number} entryCount
 * @property {string} filename
 * @property {readonly (string | { readonly path: string })[]} files
 * @property {string} name
 * @property {number} size
 * @property {number} unpackedSize
 * @property {string} version
 */

/** @param {string | { readonly path: string }} entry */
const packFilePath = (entry) =>
  typeof entry === "string" ? entry : entry.path;

/** @param {DecodedPackRecord} decoded */
const packExceedsBounds = (decoded) =>
  decoded.files.length > MAXIMUM_PACK_ENTRIES ||
  decoded.entryCount > MAXIMUM_PACK_ENTRIES ||
  decoded.size > MAXIMUM_PACKED_BYTES ||
  decoded.unpackedSize > MAXIMUM_UNPACKED_BYTES;

/** @param {DecodedPackRecord} decoded @returns {ObservedPack} */
const observedFromDecoded = (decoded) => ({
  createdTarball: false,
  entryCount: decoded.entryCount,
  filename: decoded.filename,
  files: decoded.files.map((entry) => packFilePath(entry)),
  observedName: decoded.name,
  observedVersion: decoded.version,
  packedBytes: decoded.size,
  status: "observed",
  unpackedBytes: decoded.unpackedSize,
});

/** @param {string} stdout @returns {PackInventory} */
export const parseNpmPackOutput = (stdout) => {
  if (Buffer.byteLength(stdout, "utf8") > MAXIMUM_PACK_OUTPUT_BYTES) {
    return unavailablePack("oversized");
  }
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(stdout));
    const record = Array.isArray(parsed) ? parsed[0] : parsed;
    if (record === undefined) return unavailablePack("malformed_json");
    const decoded = decodeNpmPackRecord(record);
    return packExceedsBounds(decoded)
      ? unavailablePack("oversized")
      : observedFromDecoded(decoded);
  } catch {
    return unavailablePack("malformed_json");
  }
};

/** @param {Error} [error] @param {string} [signal] */
const spawnFailureReason = (error, signal) => {
  const code =
    error !== undefined && "code" in error
      ? String(/** @type {{ code?: unknown }} */ (error).code)
      : "";
  if (code === "ETIMEDOUT" || signal === "SIGTERM") return "timeout";
  if (code === "ENOBUFS") return "oversized";
  return "spawn_error";
};

/**
 * @param {PackSpawnResult} result
 * @param {string} cwd
 * @returns {PackInventory}
 */
const inventoryFromSpawn = (result, cwd) => {
  if (result.error !== undefined) {
    return unavailablePack(spawnFailureReason(result.error, result.signal));
  }
  if (result.status !== 0) return unavailablePack("nonzero");
  const parsed = parseNpmPackOutput(result.stdout);
  if (parsed.status !== "observed") return parsed;
  const metadata = lstatSync(join(cwd, parsed.filename), {
    throwIfNoEntry: false,
  });
  return {
    ...parsed,
    createdTarball:
      metadata !== undefined &&
      !metadata.isSymbolicLink() &&
      metadata.isFile() &&
      metadata.size > 0,
  };
};

/** @param {string} root */
export const inspectIntendedUncreated = (root) => {
  const identity = {
    directory: INTENDED_UNCREATED_PACKAGE.directory,
    executable: INTENDED_UNCREATED_PACKAGE.executable,
    id: INTENDED_UNCREATED_PACKAGE.id,
  };
  return classifyFixedDirectory(root, INTENDED_UNCREATED_PACKAGE.directory) ===
    "missing"
    ? { ...identity, status: "uncreated" }
    : { ...identity, reason: "intended_identity_present", status: "present" };
};

/** @param {ManifestFields} manifest */
const workspaceLeak = (manifest) =>
  hasWorkspaceProtocol(manifest.dependencies) ||
  hasWorkspaceProtocol(manifest.devDependencies) ||
  hasWorkspaceProtocol(manifest.optionalDependencies) ||
  hasWorkspaceProtocol(manifest.peerDependencies)
    ? ["workspace_protocol"]
    : [];

/** @param {string} id */
const requiredBinary = (id) =>
  PUBLIC_PACKAGE_BINARIES.find((entry) => entry.id === id)?.bin;

/** @param {string} id @param {ManifestFields} manifest */
const publishMetadataInvalid = (id, manifest) => {
  const expected = requiredBinary(id);
  const unexpectedBin =
    expected === undefined
      ? manifest.bin.length > 0
      : !manifest.bin.includes(expected);
  const expectedExecutableFiles =
    id === "@maiaos/node" ? NODE_PACKAGE_EXECUTABLE_FILES : [];
  const unexpectedExecutableFiles =
    manifest.publishExecutableFiles.length !== expectedExecutableFiles.length ||
    manifest.publishExecutableFiles.some(
      (path, index) => path !== expectedExecutableFiles[index],
    );
  // The Node package ships its executable and no exports; the rest export.
  const unexpectedExports =
    id === "@maiaos/node" ? manifest.hasExports : !manifest.hasExports;
  return (
    manifest.private ||
    manifest.publishAccess !== "public" ||
    !manifest.filesDeclared ||
    unexpectedExports ||
    manifest.enginesNode !== "24.19.0" ||
    manifest.packageManager !== REQUIRED_PACKAGE_MANAGER ||
    unexpectedBin ||
    unexpectedExecutableFiles
  );
};

/** @param {ObservedPack} pack @param {ManifestFields} value */
const packIdentityDrifts = (pack, value) =>
  pack.observedName !== value.name || pack.observedVersion !== value.version;

/**
 * @param {string} id
 * @param {ManifestRead} manifest
 * @param {PackInventory} pack
 */
const packageReasons = (id, manifest, pack) => {
  if (manifest.status !== "ok") return ["pack_unproven"];
  const value = manifest.value;
  /** @type {string[]} */
  const reasons = [];
  if (value.version !== REQUIRED_PACKAGE_VERSION) {
    reasons.push("version_not_release");
  }
  if (
    value.name !== id ||
    nameScopeOf(value.name) !== "maiaos" ||
    (pack.status === "observed" && packIdentityDrifts(pack, value))
  ) {
    reasons.push("identity_drift");
  }
  if (publishMetadataInvalid(id, value)) {
    reasons.push("publish_metadata_invalid");
  }
  if (pack.status !== "observed" || pack.createdTarball) {
    reasons.push("pack_unproven");
  } else if (pack.observedVersion !== REQUIRED_PACKAGE_VERSION) {
    reasons.push("version_not_release");
  }
  return uniqueSorted(reasons);
};

/** @param {PackInventory} pack @param {ManifestFields} [manifest] */
const packageLeaks = (pack, manifest) => {
  const leaks = manifest === undefined ? [] : workspaceLeak(manifest);
  if (pack.status === "observed") {
    pack.files.forEach((path) => {
      const leak = classifyPackPath(path);
      if (leak !== undefined) leaks.push(leak);
    });
  }
  return uniqueSorted(leaks);
};

/** @param {PackInventory} pack */
const compactPack = (pack) =>
  pack.status === "observed"
    ? {
        createdTarball: pack.createdTarball,
        entryCount: pack.entryCount,
        filename: pack.filename,
        observedName: pack.observedName,
        observedVersion: pack.observedVersion,
        packedBytes: pack.packedBytes,
        status: "observed",
        unpackedBytes: pack.unpackedBytes,
      }
    : { reason: pack.reason, status: "unavailable" };

/**
 * @param {PackedPackageEntry} entry
 * @param {ManifestRead} manifest
 * @param {PackInventory} pack
 */
const assemblePackageRow = (entry, manifest, pack) => {
  const value = manifest.status === "ok" ? manifest.value : undefined;
  const leaks = packageLeaks(pack, value);
  const reasons = packageReasons(entry.id, manifest, pack);
  if (leaks.length > 0) reasons.push("forbidden_entry");
  return {
    bin: value?.bin ?? [],
    declaredName: value?.name ?? "unavailable",
    declaredVersion: value?.version ?? "unavailable",
    directory: entry.directory,
    enginesNode: value?.enginesNode ?? "unavailable",
    filesDeclared: value?.filesDeclared ?? false,
    hasExports: value?.hasExports ?? false,
    id: entry.id,
    leaks,
    nameScope: value === undefined ? "invalid" : nameScopeOf(value.name),
    pack: compactPack(pack),
    packageManager: value?.packageManager ?? "unavailable",
    private: value?.private ?? false,
    publishAccess: value?.publishAccess ?? "unavailable",
    reasons: uniqueSorted(reasons),
    requiredVersion: REQUIRED_PACKAGE_VERSION,
  };
};

/** @param {PackedPackageEntry} entry @param {PackFailureReason} reason */
const unprovenRow = (entry, reason) =>
  assemblePackageRow(entry, invalidManifest("manifest_invalid"), {
    reason,
    status: "unavailable",
  });

/** @param {InventoryContext} context @param {string} directory */
const packDirectory = (context, directory) =>
  inventoryFromSpawn(
    context.runNpmPack({
      cwd: directory,
      environment: context.environment,
      maximumOutputBytes: MAXIMUM_PACK_OUTPUT_BYTES,
      timeoutMs: PROCESS_TIMEOUT_MS,
    }),
    directory,
  );

/** @param {InventoryContext} context @param {PackedPackageEntry} entry */
const collectOnePackage = (context, entry) => {
  if (classifyFixedDirectory(context.root, entry.directory) !== "present") {
    return unprovenRow(entry, "manifest_invalid");
  }
  const directory = realpathSync(
    assertSafeRepositoryRelativePath(context.root, entry.directory),
  );
  const realRoot = realpathSync(resolve(context.root));
  const manifest = readPackageManifest(
    join(directory, "package.json"),
    realRoot,
  );
  if (manifest.status !== "ok") {
    return unprovenRow(
      entry,
      manifest.reason === "oversized" ? "oversized" : "manifest_invalid",
    );
  }
  return assemblePackageRow(entry, manifest, packDirectory(context, directory));
};

/**
 * @param {CollectorOptions} options
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {string} cwd
 */
const observeNpm = (options, environment, cwd) => {
  try {
    return {
      status: "observed",
      version: (
        options.npmVersion ?? (() => defaultNpmVersion(environment, cwd))
      )(),
    };
  } catch {
    return { reason: "pack_unproven", status: "unavailable" };
  }
};

/**
 * @param {object} input
 * @param {{ status: string }} input.intendedUncreated
 * @param {string} input.nodeRuntime
 * @param {object} input.npm
 * @param {Date} [input.now]
 * @param {readonly { reasons: readonly string[] }[]} input.packages
 */
const assembleInventory = (input) => {
  const reasons = uniqueSorted([
    ...input.packages.flatMap((entry) => entry.reasons),
    ...(input.intendedUncreated.status === "present"
      ? ["intended_identity_present"]
      : []),
  ]);
  return decodePackageInventory({
    capturedAt: (input.now ?? new Date()).toISOString(),
    claim: "No T0 wave or story is closed.",
    cleanup: unusedCleanup,
    completeness: "diagnostic",
    intendedUncreated: input.intendedUncreated,
    limits: declaredLimits,
    mode: "dry-run",
    nodeRuntime: input.nodeRuntime,
    npm: input.npm,
    outcome: { overall: "fail_closed", reasons, t0Complete: false },
    packages: input.packages,
    requiredNode: REQUIRED_NODE_VERSION,
    requiredPackageVersion: REQUIRED_PACKAGE_VERSION,
    schemaVersion: PACKAGE_INVENTORY_SCHEMA_VERSION,
    winClaim: false,
  });
};

/** @param {InventoryContext} context */
const collectSortedPackages = (context) =>
  PACKED_PACKAGES.map((entry) => collectOnePackage(context, entry)).toSorted(
    (left, right) => compareCodeUnits(left.id, right.id),
  );

/**
 * @param {CollectorOptions} options
 * @param {string} root
 * @param {string} npmHome
 */
const collectFromRoot = (options, root, npmHome) => {
  prepareIsolatedNpmHome(npmHome);
  const environment = isolatedNpmEnvironment(
    npmHome,
    options.environment ?? process.env,
  );
  return assembleInventory({
    intendedUncreated: inspectIntendedUncreated(root),
    nodeRuntime: options.nodeRuntime ?? process.version,
    now: options.now,
    npm: observeNpm(options, environment, npmHome),
    packages: collectSortedPackages({
      environment,
      root,
      runNpmPack: options.runNpmPack ?? defaultRunNpmPack,
    }),
  });
};

/** @param {CollectorOptions} [options] */
export const collectPackageInventory = (options = {}) => {
  const started = Date.now();
  const home = options.home ?? homedir();
  const root = options.root ?? repositoryRoot;
  assertSafeInspectRoot(root, home);
  const npmHome = mkdtempSync(join(tmpdir(), "maia-t0-package-inventory-"));
  try {
    const inventory = collectFromRoot(options, root, npmHome);
    if (Date.now() - started > PACKAGE_INVENTORY_BUDGET_MS) {
      throw new Error("The T0 collector exceeded its budget.");
    }
    return inventory;
  } finally {
    rmSync(npmHome, { force: true, recursive: true });
  }
};

/** @param {unknown} inventory */
export const serializePackageInventory = (inventory) => {
  const encoded = `${JSON.stringify(sortJsonValue(inventory))}\n`;
  if (Buffer.byteLength(encoded, "utf8") > MAXIMUM_OUTPUT_BYTES) {
    throw new Error("The T0 package inventory exceeded the byte bound.");
  }
  return encoded;
};

/** @param {readonly string[]} argumentList @param {CollectorOptions} [options] */
export const runPackageInventoryCli = (argumentList, options = {}) => {
  const parsed = parsePackageInventoryArguments(argumentList);
  const nodeRuntime = options.nodeRuntime ?? process.version;
  assertRequiredNodeRuntime(nodeRuntime);
  return collectPackageInventory({
    ...options,
    nodeRuntime,
    ...(parsed.root === undefined ? {} : { root: parsed.root }),
  });
};

if (isDirectRun(import.meta.url)) {
  try {
    const inventory = runPackageInventoryCli(process.argv.slice(2));
    process.stdout.write(serializePackageInventory(inventory));
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    console.error(failure);
    process.exitCode = 1;
  }
}
