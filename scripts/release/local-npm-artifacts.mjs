import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { verifyReleaseManifest } from "../lib/release-manifest-verifier.mjs";
import { resolveToolchainNpm } from "../t0/package-inventory.mjs";

import {
  inspectNpmTarball,
  prepareStableNpmPackages,
  PUBLIC_NPM_PACKAGES,
  REQUIRED_NODE_VERSION,
  REQUIRED_PNPM_VERSION,
  STABLE_NPM_VERSION,
  verifyStableNpmTarballs,
} from "./canary-packages.mjs";
import { createOwnedProcessSupervisor } from "./owned-process.mjs";

const commandTimeoutMilliseconds = 30 * 60 * 1000;
const liveDeadlineMilliseconds = 30_000;
const maximumCapturedOutputBytes = 1024 * 1024;
const maximumVisibleOutputBytes = 16 * 1024 * 1024;
const maximumLockfileBytes = 16 * 1024 * 1024;
const maximumLiveOutputBytes = 256 * 1024;
const npmVersionPattern = /^11\.(?:[5-9]|[1-9][0-9])\.\d+$/u;
const unpublishedLocalHeadOption = "unpublished-local-head";
const lifecycleScripts = new Set([
  "dependencies",
  "install",
  "postinstall",
  "postpack",
  "postdependencies",
  "postprepare",
  "postpublish",
  "preinstall",
  "predependencies",
  "prepack",
  "preprepare",
  "prepare",
  "prepublish",
  "prepublishOnly",
  "publish",
]);
const unsafeDependencyPattern = /^(?:file|link|workspace):/u;
const inheritedEnvironmentNames = Object.freeze([
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
]);
const fixedExecutablePath = [
  dirname(process.execPath),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(delimiter);

export const LOCAL_NPM_ARTIFACT_SCHEMA_VERSION =
  "maia.npm-local-artifacts/v1alpha1";
export const LOCAL_NPM_PACKAGE_IDS = Object.freeze(
  PUBLIC_NPM_PACKAGES.map(({ id }) => id),
);

/** @typedef {Readonly<{ npmCli: string; npmVersion: string; pnpmCli: string; pnpmVersion: string }>} LocalToolchain */
/** @typedef {Readonly<{ status: number | null; stderr: string; stdout: string }>} CommandResult */
/** @typedef {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} OwnedChild */
/** @typedef {Readonly<{ code: number | null; signal: NodeJS.Signals | null }>} OwnedExit */
/** @typedef {Readonly<{ arguments: readonly string[]; command: string; cwd?: string; environment?: NodeJS.ProcessEnv; label: string; maximumOutputBytes: number; timeoutMilliseconds?: number; visible?: boolean }>} OwnedInput */
/** @typedef {{ child: OwnedChild; cleanup: Promise<void> | undefined; closed: Promise<OwnedExit>; label: string; overflow: Promise<void>; processId: number; stderr: () => string; stdout: () => string }} OwnedHandle */
/** @typedef {Readonly<{ code: number | null; signal: NodeJS.Signals | null; status: number | null; stderr: string; stdout: string }>} OwnedResult */
/** @typedef {Readonly<{ signal: NodeJS.Signals | null; status: number | null; stderr: string; stdout: string }>} CliStatusEvidence */
/** @typedef {Readonly<{ awaitResult: (handle: OwnedHandle, milliseconds: number) => Promise<OwnedResult>; cleanup: () => Promise<void>; close: () => Promise<void>; run: (input: OwnedInput) => Promise<OwnedResult>; start: (input: OwnedInput) => OwnedHandle; stop: (handle: OwnedHandle) => Promise<void>; throwIfInterrupted: () => void }>} OwnedProcessSupervisor */
/** @typedef {Readonly<{ pid: number; parentPid: number; startedAt: string }>} ProcessIdentity */
/** @typedef {Readonly<{ externalOverrides: Readonly<Record<string, string>>; packageKeys: readonly string[]; snapshotKeys: readonly string[] }>} RuntimeClosurePlan */
/** @typedef {Readonly<{ installedSha256: string; packageCount: number; sourceSha256: string; snapshotCount: number }>} RuntimeClosureIdentity */
/** @typedef {Readonly<{ packageCount: number; packages: readonly Readonly<{ name: string; version: string }>[]; platform: string; sha256: string }>} MaterializedPackageInventory */
/** @typedef {Readonly<{ artifact: Readonly<{ bytes: number; path: string; role: string; sha256: string }>; artifactPath: string; buildMetadata: Readonly<{ bytes: number; path: string; role: string; sha256: string }>; buildMetadataPath: string; missingReleaseEvidence: readonly string[]; protocolVersion: 1 | 2 | 3; releaseQualified: boolean; signingState: "missing_release_signature"; sourceRevision: string; targetTriple: string }>} VerifiedNativeArtifact */
/** @typedef {Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: "directory" | "file" }>} PackedEntry */
/** @typedef {"locally_observed_origin_main" | "unpublished_local_main"} SourceRevisionAuthority */
/** @typedef {Readonly<{ environment: NodeJS.ProcessEnv; finalDirectory: string; metadataCacheDirectory: string; pending: string; revision: string; runtimeRoot: string; sourceRevisionAuthority: SourceRevisionAuthority; sourceRoot: string; storeDirectory: string; temporaryRoot: string; toolchain: LocalToolchain }>} LocalArtifactContext */

/** @param {readonly string[]} argv */
export const parseLocalNpmArtifactArguments = (argv) => {
  if (argv.some((token) => Buffer.byteLength(token, "utf8") > 256)) {
    throw new Error("The local artifact argument is too large.");
  }
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: {
      [unpublishedLocalHeadOption]: { type: "boolean" },
    },
    strict: true,
  });
  if (positionals.length !== 1 || positionals[0] !== "create") {
    throw new Error(
      "Usage: local-npm-artifacts.mjs create [--unpublished-local-head]",
    );
  }
  return Object.freeze({
    command: "create",
    unpublishedLocalHead: values[unpublishedLocalHeadOption] === true,
  });
};

/** @param {Readonly<Record<string, string | undefined>>} source */
const selectInheritedEnvironment = (source) => {
  /** @type {NodeJS.ProcessEnv} */
  const selected = {};
  inheritedEnvironmentNames.forEach((name) => {
    const value = source[name];
    if (value !== undefined) selected[name] = value;
  });
  return selected;
};

/** @param {{ corepackHome: string; home: string; npmConfig: string }} input */
const forcedLocalEnvironment = (input) =>
  Object.fromEntries([
    ["CI", "true"],
    ["COREPACK_ENABLE_NETWORK", "0"],
    ["COREPACK_HOME", input.corepackHome],
    ["DO_NOT_TRACK", "1"],
    ["GIT_CONFIG_GLOBAL", "/dev/null"],
    ["GIT_CONFIG_NOSYSTEM", "1"],
    ["GIT_CONFIG_SYSTEM", "/dev/null"],
    ["GIT_TERMINAL_PROMPT", "0"],
    ["HOME", input.home],
    ["LANG", "en_US.UTF-8"],
    ["LC_ALL", "en_US.UTF-8"],
    ["NPM_CONFIG_AUDIT", "false"],
    ["NPM_CONFIG_FUND", "false"],
    ["NPM_CONFIG_IGNORE_SCRIPTS", "true"],
    ["NPM_CONFIG_OFFLINE", "true"],
    ["NPM_CONFIG_UPDATE_NOTIFIER", "false"],
    ["NPM_CONFIG_USERCONFIG", input.npmConfig],
    ["PATH", fixedExecutablePath],
    ["TURBO_TELEMETRY_DISABLED", "1"],
    ["USERPROFILE", input.home],
    ["XDG_CACHE_HOME", join(input.home, ".cache")],
    ["XDG_CONFIG_HOME", join(input.home, ".config")],
    ["XDG_DATA_HOME", join(input.home, ".local", "share")],
  ]);

/**
 * @param {Readonly<Record<string, string | undefined>>} source
 * @param {{ corepackHome: string; home: string; npmConfig: string }} input
 */
export const makeLocalArtifactEnvironment = (source, input) => {
  const selected = selectInheritedEnvironment(source);
  return {
    ...selected,
    ...forcedLocalEnvironment(input),
  };
};

/** @param {string} output @param {string} label */
export const assertStableVersionOutput = (output, label) => {
  if (output.trim() !== STABLE_NPM_VERSION) {
    throw new Error(`${label} did not report ${STABLE_NPM_VERSION}.`);
  }
};

/** @param {string} output @returns {ReadonlyArray<Readonly<{ pid: number; parentPid: number }>>} */
export const parseProcessTable = (output) =>
  Object.freeze(
    output
      .trim()
      .split("\n")
      .flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
        if (match === null) return [];
        const [pidText, parentPidText] = match.slice(1);
        if (pidText === undefined || parentPidText === undefined) return [];
        const pid = Number(pidText);
        const parentPid = Number(parentPidText);
        return Number.isSafeInteger(pid) && Number.isSafeInteger(parentPid)
          ? [Object.freeze({ parentPid, pid })]
          : [];
      }),
  );

/**
 * @param {ReadonlyArray<Readonly<{ pid: number; parentPid: number }>>} rows
 * @param {number} rootPid
 */
export const descendantProcessIds = (rows, rootPid) => {
  /** @param {ReadonlySet<number>} current @returns {ReadonlySet<number>} */
  const collect = (current) => {
    const additions = rows
      .filter(
        ({ parentPid, pid }) =>
          !current.has(pid) &&
          (parentPid === rootPid || current.has(parentPid)),
      )
      .map(({ pid }) => pid);
    if (additions.length === 0) return current;
    return collect(new Set([...current, ...additions]));
  };
  const descendants = collect(new Set());
  return Object.freeze(
    [...descendants].toSorted((left, right) => left - right),
  );
};

/** @param {string} command @param {readonly string[]} arguments_ @param {{ cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number }} [options] */
const runCaptured = (command, arguments_, options = {}) => {
  const result = spawnSync(command, [...arguments_], {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    maxBuffer: maximumCapturedOutputBytes,
    shell: false,
    timeout: options.timeout ?? commandTimeoutMilliseconds,
  });
  if (result.error !== undefined) throw result.error;
  return /** @type {CommandResult} */ ({
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  });
};

/** @param {CommandResult} result @param {string} label */
const requireSuccess = (result, label) => {
  if (result.status !== 0) {
    throw new Error(`${label} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
};

/** @param {string} path */
const requireRegularFile = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile()
  ) {
    throw new Error(`Required regular file is unavailable: ${path}`);
  }
  return realpathSync(path);
};

/** @param {string} root @param {string} path */
const requireContainedDirectory = (root, path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (metadata === undefined) {
    mkdirSync(path, { mode: 0o700 });
  } else if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(`The artifact output component is unsafe: ${path}`);
  }
  const relativePath = relative(realpathSync(root), realpathSync(path));
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    resolve(root, relativePath) !== resolve(path)
  ) {
    throw new Error(`The artifact output component escapes the repository.`);
  }
};

/** @param {string} root */
export const prepareLocalArtifactParent = (root) => {
  const rootMetadata = lstatSync(root);
  if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
    throw new Error("The artifact repository root is unsafe.");
  }
  const artifacts = join(root, ".artifacts");
  requireContainedDirectory(root, artifacts);
  const parent = join(artifacts, "npm-local");
  requireContainedDirectory(root, parent);
  return parent;
};

/** @param {string} name */
const resolveAdjacentTool = (name) => {
  const resolved = requireRegularFile(
    realpathSync(join(dirname(process.execPath), name)),
  );
  const prefix = realpathSync(join(dirname(process.execPath), ".."));
  const relativePath = relative(prefix, resolved);
  if (
    relativePath === "" ||
    relativePath.startsWith(`..${sep}`) ||
    relativePath === ".."
  ) {
    throw new Error(`${name} is outside the selected Node toolchain.`);
  }
  return resolved;
};

/** @param {string} pnpmCli @param {readonly string[]} arguments_ @param {{ cwd?: string; env?: NodeJS.ProcessEnv; supervisor: OwnedProcessSupervisor; visible?: boolean }} options */
const runPnpm = async (pnpmCli, arguments_, options) => {
  const commandArguments = [pnpmCli, ...arguments_];
  const label = `pnpm ${arguments_[0] ?? "command"}`;
  const result = await options.supervisor.run({
    arguments: commandArguments,
    command: process.execPath,
    cwd: options.cwd,
    environment: options.env,
    label,
    maximumOutputBytes:
      options.visible === true
        ? maximumVisibleOutputBytes
        : maximumCapturedOutputBytes,
    timeoutMilliseconds: commandTimeoutMilliseconds,
    visible: options.visible,
  });
  return requireSuccess(result, label);
};

/** @param {NodeJS.ProcessEnv} environment @returns {LocalToolchain} */
const assertToolchain = (environment) => {
  if (process.version !== `v${REQUIRED_NODE_VERSION}`) {
    throw new Error(`Run with Node ${REQUIRED_NODE_VERSION}.`);
  }
  const pnpmCli = resolveAdjacentTool("pnpm");
  const npmCli = resolveToolchainNpm();
  const pnpmVersion = requireSuccess(
    runCaptured(process.execPath, [pnpmCli, "--version"], {
      env: environment,
    }),
    "pnpm --version",
  );
  if (pnpmVersion !== REQUIRED_PNPM_VERSION) {
    throw new Error(`Run with pnpm ${REQUIRED_PNPM_VERSION}.`);
  }
  const npmVersion = requireSuccess(
    runCaptured(process.execPath, [npmCli, "--version"], { env: environment }),
    "npm --version",
  );
  if (!npmVersionPattern.test(npmVersion)) {
    throw new Error("Run with npm 11.5.0 or newer.");
  }
  return Object.freeze({ npmCli, npmVersion, pnpmCli, pnpmVersion });
};

/** @param {readonly string[]} arguments_ @param {NodeJS.ProcessEnv} environment @param {string} [cwd] */
const gitOutput = (arguments_, environment, cwd = repositoryRoot) =>
  requireSuccess(
    runCaptured("/usr/bin/git", ["-C", cwd, ...arguments_], {
      env: { ...environment, ["LC_ALL"]: "C" },
    }),
    "git",
  );

/** @param {NodeJS.ProcessEnv} environment @param {boolean} unpublishedLocalHead */
const assertGitIdentity = (environment, unpublishedLocalHead) => {
  /** @param {readonly string[]} arguments_ */
  const output = (arguments_) => gitOutput(arguments_, environment);
  if (output(["status", "--porcelain=v1", "--untracked-files=no"]) !== "") {
    throw new Error("Tracked repository changes must be committed first.");
  }
  if (output(["branch", "--show-current"]) !== "main") {
    throw new Error("Local stable artifacts must be built from main.");
  }
  const revision = output(["rev-parse", "HEAD"]);
  const originMain = output(["rev-parse", "refs/remotes/origin/main"]);
  if (
    !/^[0-9a-f]{40}$/u.test(revision) ||
    (revision !== originMain && !unpublishedLocalHead)
  ) {
    throw new Error(
      "HEAD must match the locally observed origin/main revision.",
    );
  }
  return Object.freeze({
    revision,
    sourceRevisionAuthority:
      revision === originMain
        ? "locally_observed_origin_main"
        : "unpublished_local_main",
  });
};

/** @param {string} home */
const prepareHome = (home) => {
  mkdirSync(home, { recursive: true });
  const npmConfig = join(home, "npmrc");
  writeFileSync(npmConfig, "offline=true\nignore-scripts=true\n", {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  chmodSync(npmConfig, 0o600);
  return npmConfig;
};

/** @param {{ arguments: readonly string[]; cwd: string; environment: NodeJS.ProcessEnv; label: string; supervisor: OwnedProcessSupervisor }} input */
const runOwnedGit = async (input) => {
  const result = await input.supervisor.run({
    arguments: input.arguments,
    command: "/usr/bin/git",
    cwd: input.cwd,
    environment: input.environment,
    label: input.label,
    maximumOutputBytes: maximumVisibleOutputBytes,
    timeoutMilliseconds: commandTimeoutMilliseconds,
    visible: true,
  });
  requireSuccess(result, input.label);
};

/** @param {{ environment: NodeJS.ProcessEnv; revision: string; sourceRoot: string; supervisor: OwnedProcessSupervisor }} input */
const cloneSource = async (input) => {
  await runOwnedGit({
    arguments: [
      "clone",
      "--no-checkout",
      "--no-tags",
      "--shared",
      repositoryRoot,
      input.sourceRoot,
    ],
    cwd: repositoryRoot,
    environment: input.environment,
    label: "git clone",
    supervisor: input.supervisor,
  });
  await runOwnedGit({
    arguments: ["checkout", "--detach", input.revision],
    cwd: input.sourceRoot,
    environment: input.environment,
    label: "git checkout",
    supervisor: input.supervisor,
  });
};

/** @param {string} path */
const readJsonObject = (path) => {
  const value = /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8")));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${path} must contain a JSON object.`);
  }
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {string} id @param {string} dependency @param {unknown} specifier */
const assertInstalledDependency = (id, dependency, specifier) => {
  if (typeof specifier !== "string") {
    throw new TypeError(`${id} has an invalid dependency specifier.`);
  }
  if (unsafeDependencyPattern.test(specifier)) {
    throw new TypeError(`${id} retained a local dependency specifier.`);
  }
  if (dependency.startsWith("@maiaos/") && specifier !== STABLE_NPM_VERSION) {
    throw new TypeError(`${id} did not retain the exact Maia version.`);
  }
};

/** @param {string} id @param {Record<string, unknown>} manifest */
const assertInstalledManifest = (id, manifest) => {
  if (manifest.name !== id || manifest.version !== STABLE_NPM_VERSION) {
    throw new TypeError(`${id} installed with the wrong identity.`);
  }
  const scripts =
    typeof manifest.scripts === "object" && manifest.scripts !== null
      ? /** @type {Record<string, unknown>} */ (manifest.scripts)
      : {};
  if (Object.keys(scripts).some((name) => lifecycleScripts.has(name))) {
    throw new TypeError(`${id} retained an install lifecycle script.`);
  }
  ["dependencies", "optionalDependencies", "peerDependencies"].forEach(
    (field) => {
      const dependencies = manifest[field];
      if (typeof dependencies !== "object" || dependencies === null) return;
      Object.entries(
        /** @type {Record<string, unknown>} */ (dependencies),
      ).forEach(([dependency, specifier]) => {
        assertInstalledDependency(id, dependency, specifier);
      });
    },
  );
};

/** @param {string} installRoot @param {{ entries: readonly import("node:fs").Dirent[]; virtualStore: string }} store @param {string} id */
const installedPackageCandidates = (installRoot, store, id) => {
  const [scope, name] = id.split("/");
  assert.ok(scope !== undefined && name !== undefined);
  return store.entries.flatMap((entry) => {
    if (!entry.isDirectory() || entry.isSymbolicLink()) return [];
    const packageIdentity = containedMaterializedDirectory(
      installRoot,
      join(store.virtualStore, entry.name, "node_modules", scope, name),
    );
    return packageIdentity === undefined ? [] : [packageIdentity];
  });
};

/** @param {string} installRoot @param {{ entries: readonly import("node:fs").Dirent[]; virtualStore: string }} store @param {string} id */
const requireInstalledPackageDirectoryFromStore = (installRoot, store, id) => {
  const candidates = installedPackageCandidates(installRoot, store, id);
  if (candidates.length !== 1) {
    throw new Error(`${id} did not materialize exactly once.`);
  }
  return /** @type {string} */ (candidates[0]);
};

/** @param {string} installRoot @param {string} id */
export const requireInstalledPackageDirectory = (installRoot, id) =>
  requireInstalledPackageDirectoryFromStore(
    installRoot,
    readMaterializedVirtualStore(installRoot),
    id,
  );

/** @param {string} installRoot @param {{ entries: readonly import("node:fs").Dirent[]; virtualStore: string }} store @param {string} id */
const assertInstalledPackage = (installRoot, store, id) => {
  const packageDirectory = requireInstalledPackageDirectoryFromStore(
    installRoot,
    store,
    id,
  );
  assertInstalledManifest(
    id,
    readJsonObject(join(packageDirectory, "package.json")),
  );
};

/** @param {string} installRoot */
export const assertInstalledClosure = (installRoot) => {
  const store = readMaterializedVirtualStore(installRoot);
  PUBLIC_NPM_PACKAGES.forEach(({ id }) => {
    assertInstalledPackage(installRoot, store, id);
  });
};

/** @typedef {{ installRoot: string; observed: Map<string, Readonly<{ name: string; version: string }>>; plan: RuntimeClosurePlan }} MaterializedInventoryState */

/** @param {string} installRoot @param {string} packageDirectory */
const containedMaterializedDirectory = (installRoot, packageDirectory) => {
  const metadata = lstatSync(packageDirectory, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isDirectory()
  ) {
    return;
  }
  const installIdentity = realpathSync(installRoot);
  const packageIdentity = realpathSync(packageDirectory);
  const relativePath = relative(installIdentity, packageIdentity);
  if (
    relativePath === "" ||
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`)
  ) {
    throw new Error("A materialized package escapes the install root.");
  }
  return packageIdentity;
};

/** @param {string} packageIdentity @param {string} expectedName */
const readMaterializedPackageIdentity = (packageIdentity, expectedName) => {
  const manifestPath = join(packageIdentity, "package.json");
  const manifestMetadata = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (
    manifestMetadata === undefined ||
    manifestMetadata.isSymbolicLink() ||
    !manifestMetadata.isFile() ||
    manifestMetadata.size <= 0 ||
    manifestMetadata.size > 64 * 1024
  ) {
    throw new Error(
      `Materialized package ${expectedName} has no bounded manifest.`,
    );
  }
  const manifest = readJsonObject(manifestPath);
  if (
    manifest.name !== expectedName ||
    typeof manifest.version !== "string" ||
    manifest.version.length === 0 ||
    manifest.version.length > 1024
  ) {
    throw new Error(
      `Materialized package ${expectedName} has an invalid identity.`,
    );
  }
  return Object.freeze({ name: expectedName, version: manifest.version });
};

/** @param {string} installRoot @param {string} packageDirectory @param {string} expectedName */
const requireContainedMaterializedPackage = (
  installRoot,
  packageDirectory,
  expectedName,
) => {
  const packageIdentity = containedMaterializedDirectory(
    installRoot,
    packageDirectory,
  );
  return packageIdentity === undefined
    ? undefined
    : readMaterializedPackageIdentity(packageIdentity, expectedName);
};

/** @param {MaterializedInventoryState} state @param {string} packageDirectory @param {string} expectedName */
const retainMaterializedPackage = (state, packageDirectory, expectedName) => {
  const identity = requireContainedMaterializedPackage(
    state.installRoot,
    packageDirectory,
    expectedName,
  );
  if (identity === undefined || identity.name.startsWith("@maiaos/")) return;
  const key = `${identity.name}@${identity.version}`;
  if (!state.plan.packageKeys.includes(key)) {
    throw new Error(`Materialized package ${key} is outside the source graph.`);
  }
  state.observed.set(key, identity);
  if (state.observed.size > 256) {
    throw new Error("The materialized package inventory is too large.");
  }
};

/** @param {MaterializedInventoryState} state @param {string} scopeDirectory @param {string} scope */
const inventoryMaterializedScope = (state, scopeDirectory, scope) => {
  const entries = readdirSync(scopeDirectory, { withFileTypes: true });
  if (entries.length > 256) {
    throw new Error("A materialized package scope is too large.");
  }
  entries.forEach((entry) => {
    if (!entry.isDirectory() || entry.isSymbolicLink()) return;
    retainMaterializedPackage(
      state,
      join(scopeDirectory, entry.name),
      `${scope}/${entry.name}`,
    );
  });
};

/** @param {MaterializedInventoryState} state @param {string} nodeModules */
const inventoryMaterializedNodeModules = (state, nodeModules) => {
  const entries = readdirSync(nodeModules, { withFileTypes: true });
  if (entries.length > 256) {
    throw new Error("A materialized package node_modules is too large.");
  }
  entries.forEach((entry) => {
    if (!entry.isDirectory() || entry.isSymbolicLink()) return;
    if (entry.name.startsWith("@")) {
      inventoryMaterializedScope(
        state,
        join(nodeModules, entry.name),
        entry.name,
      );
      return;
    }
    retainMaterializedPackage(state, join(nodeModules, entry.name), entry.name);
  });
};

/** @param {MaterializedInventoryState} state @param {string} virtualStore @param {import("node:fs").Dirent} entry */
const inventoryVirtualStoreEntry = (state, virtualStore, entry) => {
  if (!entry.isDirectory() || entry.isSymbolicLink()) return;
  const nodeModules = join(virtualStore, entry.name, "node_modules");
  const metadata = lstatSync(nodeModules, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isDirectory()
  ) {
    return;
  }
  inventoryMaterializedNodeModules(state, nodeModules);
};

/** @param {string} installRoot */
const readMaterializedVirtualStore = (installRoot) => {
  const virtualStore = join(installRoot, "node_modules", ".pnpm");
  const metadata = lstatSync(virtualStore, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isDirectory()
  ) {
    throw new Error("The materialized pnpm virtual store is unavailable.");
  }
  const entries = readdirSync(virtualStore, { withFileTypes: true });
  if (entries.length > 512) {
    throw new Error("The materialized pnpm virtual store is too large.");
  }
  return { entries, virtualStore };
};

/** @param {string} installRoot @param {RuntimeClosurePlan} plan */
export const inventoryMaterializedPackages = (installRoot, plan) => {
  const store = readMaterializedVirtualStore(installRoot);
  /** @type {Map<string, Readonly<{ name: string; version: string }>>} */
  const observed = new Map();
  const state = { installRoot, observed, plan };
  store.entries.forEach((entry) => {
    inventoryVirtualStoreEntry(state, store.virtualStore, entry);
  });
  const packages = Object.freeze(
    [...observed.values()].toSorted((left, right) =>
      `${left.name}@${left.version}`.localeCompare(
        `${right.name}@${right.version}`,
      ),
    ),
  );
  return Object.freeze({
    packageCount: packages.length,
    packages,
    platform: `${process.platform}-${process.arch}`,
    sha256: createHash("sha256").update(JSON.stringify(packages)).digest("hex"),
  });
};

const processTable = () => {
  if (process.platform === "win32") {
    throw new Error(
      "cleanup_unknown: process identity observation is unavailable",
    );
  }
  return parseProcessTable(
    requireSuccess(
      runCaptured("/bin/ps", ["-axo", "pid=,ppid="], { timeout: 5000 }),
      "process table observation",
    ),
  );
};

/** @param {number} pid @param {number} parentPid @returns {ProcessIdentity} */
const processIdentity = (pid, parentPid) => {
  const output = requireSuccess(
    runCaptured("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      timeout: 5000,
    }),
    "process identity observation",
  );
  if (output === "")
    throw new Error("cleanup_unknown: process identity was lost");
  return Object.freeze({ parentPid, pid, startedAt: output });
};

/** @param {number} rootPid */
const observeDescendantIdentities = (rootPid) => {
  const rows = processTable();
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  return descendantProcessIds(rows, rootPid).map((pid) => {
    const row = byPid.get(pid);
    if (row === undefined) {
      throw new Error("cleanup_unknown: descendant observation changed");
    }
    return processIdentity(pid, row.parentPid);
  });
};

/** @param {ReadonlyArray<ProcessIdentity>} left @param {ReadonlyArray<ProcessIdentity>} right */
const mergeProcessIdentities = (left, right) => {
  const byIdentity = new Map(
    [...left, ...right].map((identity) => [
      `${String(identity.pid)}:${identity.startedAt}`,
      identity,
    ]),
  );
  return Object.freeze([...byIdentity.values()]);
};

/** @param {ProcessIdentity} identity */
const identityStillExists = (identity) => {
  const result = runCaptured(
    "/bin/ps",
    ["-p", String(identity.pid), "-o", "lstart="],
    { timeout: 5000 },
  );
  if (result.status === 1 && result.stdout.trim() === "") return false;
  if (result.status !== 0) {
    throw new Error("cleanup_unknown: descendant re-observation failed");
  }
  return result.stdout.trim() === identity.startedAt;
};

/** @param {unknown} value */
export const isReadyCliStatusResult = (value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  const result = record.result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return false;
  }
  const status = /** @type {Record<string, unknown>} */ (result);
  return (
    record.ok === true &&
    status.command === "status" &&
    typeof status.instanceId === "string" &&
    status.instanceId.length > 0 &&
    status.lifecycle === "ready"
  );
};

/** @param {OwnedResult} result */
const cliStatusEvidence = (result) =>
  Object.freeze({
    signal: result.signal,
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  });

/** @param {string} cliPath @param {NodeJS.ProcessEnv} environment @param {OwnedProcessSupervisor} supervisor */
const readCliStatus = async (cliPath, environment, supervisor) => {
  const result = await supervisor.run({
    arguments: [cliPath, "status", "--json"],
    command: process.execPath,
    environment,
    label: "installed CLI status",
    maximumOutputBytes: maximumCapturedOutputBytes,
    timeoutMilliseconds: 5000,
  });
  const evidence = cliStatusEvidence(result);
  if (result.status !== 0) return { evidence };
  try {
    const value = /** @type {unknown} */ (JSON.parse(result.stdout));
    return isReadyCliStatusResult(value) ? { evidence, value } : { evidence };
  } catch {
    return { evidence };
  }
};

/** @param {string} cliPath @param {NodeJS.ProcessEnv} environment @param {OwnedProcessSupervisor} supervisor */
const waitForCliStatus = async (cliPath, environment, supervisor) => {
  const deadline = Date.now() + liveDeadlineMilliseconds;
  /** @param {CliStatusEvidence} [previousEvidence] */
  const poll = async (previousEvidence) => {
    if (Date.now() >= deadline) {
      throw new Error(
        `The installed CLI did not observe a ready node; final installed CLI status evidence: ${JSON.stringify(previousEvidence)}`,
      );
    }
    const observation = await readCliStatus(cliPath, environment, supervisor);
    if (observation.value !== undefined) return observation.value;
    await delay(250);
    return poll(observation.evidence);
  };
  return poll();
};

/** @param {NodeJS.ProcessEnv} environment @param {string} runtimeRoot */
const makeLiveEnvironment = (environment, runtimeRoot) => ({
  ...environment,
  ...Object.fromEntries([
    ["MAIA_CLI_TEST_MODE", "1"],
    ["MAIA_CLI_TEST_RUNTIME_ROOT", runtimeRoot],
    ["MAIA_NODE_TEST_MODE", "1"],
    ["MAIA_NODE_TEST_RUNTIME_ROOT", runtimeRoot],
  ]),
});

/** @param {string} installRoot */
const installedLivePaths = (installRoot) => {
  const sdkDirectory = requireInstalledPackageDirectory(
    installRoot,
    "@maiaos/sdk",
  );
  return {
    cliPath: join(installRoot, "node_modules/@maiaos/cli/dist/bin/maia.mjs"),
    nodePath: join(
      installRoot,
      "node_modules/@maiaos/node/dist/bin/maia-node.mjs",
    ),
    sdkPath: join(sdkDirectory, "dist/node/index.js"),
  };
};

/** @param {{ environment: NodeJS.ProcessEnv; installRoot: string; runtimeRoot: string; supervisor: OwnedProcessSupervisor }} input */
const startLiveBoundary = (input) => {
  const paths = installedLivePaths(input.installRoot);
  const liveEnvironment = makeLiveEnvironment(
    input.environment,
    input.runtimeRoot,
  );
  const handle = input.supervisor.start({
    arguments: [paths.nodePath, "--desktop", "--json"],
    command: process.execPath,
    cwd: input.installRoot,
    environment: liveEnvironment,
    label: "installed Maia node",
    maximumOutputBytes: maximumLiveOutputBytes,
  });
  return {
    cliPath: paths.cliPath,
    handle,
    liveEnvironment,
    runtimeRoot: input.runtimeRoot,
    sdkPath: paths.sdkPath,
  };
};

const installedSdkShutdownSource = `
import { pathToFileURL } from "node:url";
const [sdkPath, runtimeRoot, messageId] = process.argv.slice(1);
if (sdkPath === undefined || runtimeRoot === undefined || messageId === undefined) {
  throw new Error("The installed SDK probe arguments are unavailable.");
}
const loaded = await import(pathToFileURL(sdkPath).href);
if (typeof loaded.connectLocalNode !== "function") {
  throw new Error("The installed SDK connector is unavailable.");
}
const connection = await loaded.connectLocalNode({ runtimeRootOverride: runtimeRoot });
const result = await connection.client.shutdown({ messageId });
process.stdout.write(JSON.stringify(result));
`;

/** @param {{ liveEnvironment: NodeJS.ProcessEnv; runtimeRoot: string; sdkPath: string }} context @param {OwnedProcessSupervisor} supervisor */
const requestInstalledShutdown = async (context, supervisor) => {
  const result = await supervisor.run({
    arguments: [
      "--input-type=module",
      "--eval",
      installedSdkShutdownSource,
      context.sdkPath,
      context.runtimeRoot,
      `npm_local_shutdown_${randomUUID().replaceAll("-", "")}`,
    ],
    command: process.execPath,
    environment: context.liveEnvironment,
    label: "installed SDK shutdown probe",
    maximumOutputBytes: 64 * 1024,
    timeoutMilliseconds: 5000,
  });
  const output = requireSuccess(result, "installed SDK shutdown probe");
  const parsed = /** @type {unknown} */ (JSON.parse(output));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("The installed SDK shutdown result is invalid.");
  }
  return /** @type {{ accepted?: unknown; method?: unknown }} */ (parsed);
};

/** @param {{ cliPath: string; handle: OwnedHandle; liveEnvironment: NodeJS.ProcessEnv; runtimeRoot: string; sdkPath: string }} context @param {{ authenticatedShutdown: boolean; descendants: ReadonlyArray<ProcessIdentity> }} state @param {OwnedProcessSupervisor} supervisor */
const runLiveBoundary = async (context, state, supervisor) => {
  const pid = context.handle.processId;
  state.descendants = observeDescendantIdentities(pid);
  await waitForCliStatus(context.cliPath, context.liveEnvironment, supervisor);
  state.descendants = mergeProcessIdentities(
    state.descendants,
    observeDescendantIdentities(pid),
  );
  const shutdown = await requestInstalledShutdown(context, supervisor);
  if (!shutdown.accepted || shutdown.method !== "node.shutdown") {
    throw new Error("The installed SDK did not accept node shutdown.");
  }
  state.authenticatedShutdown = true;
  const exit = await supervisor.awaitResult(
    context.handle,
    liveDeadlineMilliseconds,
  );
  if (exit.code !== 0) throw new Error("The installed node exit was unclean.");
};

/** @param {{ handle: OwnedHandle }} context @param {{ descendants: ReadonlyArray<ProcessIdentity> }} state */
const liveBoundaryResult = (context, state) => {
  if (state.descendants.some(identityStillExists)) {
    throw new Error(
      "cleanup_unknown: an observed descendant identity survived",
    );
  }
  return Object.freeze({
    authenticatedShutdown: true,
    descendantCleanup: "observed_known_identities_absent",
    observationScope: "sampled_known_descendants_only",
    observedDescendantIdentities: state.descendants.length,
    status: "observed",
  });
};

/** @param {{ handle: OwnedHandle }} context */
const installedNodeEvidence = (context) =>
  Object.freeze({
    exitCode: context.handle.child.exitCode,
    signal: context.handle.child.signalCode,
    stderr: context.handle.stderr(),
    stdout: context.handle.stdout(),
  });

/** @param {{ handle: OwnedHandle }} context @param {string} message @param {unknown} [cause] */
const liveBoundaryFailure = (context, message, cause) =>
  new Error(
    `${message}; installed Maia node evidence: ${JSON.stringify(
      installedNodeEvidence(context),
    )}`,
    { cause },
  );

/** @param {{ handle: OwnedHandle }} context @param {{ authenticatedShutdown: boolean; descendants: ReadonlyArray<ProcessIdentity> }} state @param {OwnedProcessSupervisor} supervisor */
export const cleanupLiveBoundary = async (context, state, supervisor) => {
  try {
    /** @type {Error | undefined} */
    let observationFailure;
    if (context.handle.child.exitCode === null) {
      state.descendants = mergeProcessIdentities(
        state.descendants,
        observeDescendantIdentities(context.handle.processId),
      );
    } else if (!state.authenticatedShutdown) {
      observationFailure = liveBoundaryFailure(
        context,
        "cleanup_unknown: final descendant snapshot was lost",
      );
    }
    await supervisor.stop(context.handle);
    if (state.descendants.some(identityStillExists)) {
      return liveBoundaryFailure(
        context,
        "cleanup_unknown: an observed descendant survived",
      );
    }
    return observationFailure;
  } catch (error) {
    return liveBoundaryFailure(
      context,
      "cleanup_unknown: descendant cleanup was not proven",
      error,
    );
  }
};

/** @param {{ environment: NodeJS.ProcessEnv; installRoot: string; runtimeRoot: string; supervisor: OwnedProcessSupervisor }} input */
const qualifyLiveBoundary = async (input) => {
  const context = startLiveBoundary(input);
  const state = { authenticatedShutdown: false, descendants: [] };
  /** @type {Error | undefined} */
  let failure;
  try {
    await runLiveBoundary(context, state, input.supervisor);
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
  }
  const cleanupFailure = await cleanupLiveBoundary(
    context,
    state,
    input.supervisor,
  );
  if (cleanupFailure !== undefined && failure !== undefined) {
    throw new Error(`${failure.message}; ${cleanupFailure.message}`, {
      cause: new AggregateError(
        [failure, cleanupFailure],
        "Installed Maia node operation and cleanup both failed.",
      ),
    });
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  if (failure !== undefined) {
    throw liveBoundaryFailure(context, failure.message, failure);
  }
  return liveBoundaryResult(context, state);
};

/** @param {string} path */
const fileDigests = (path) => {
  const metadata = statSync(path);
  if (!metadata.isFile() || metadata.size <= 0) {
    throw new Error(`${path} is not a non-empty artifact.`);
  }
  const bytes = readFileSync(path);
  return Object.freeze({
    bytes: bytes.byteLength,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
};

/** @param {unknown} value @param {string} label @returns {Record<string, unknown>} */
const requireRecord = (value, label) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {Record<string, unknown>} record @param {string} field @param {string} label */
const requireRecordField = (record, field, label) =>
  requireRecord(record[field], `${label} ${field}`);

/** @param {string} path */
const readPnpmLockfile = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size <= 0 ||
    metadata.size > maximumLockfileBytes
  ) {
    throw new Error("The pnpm lockfile is unavailable or outside its bounds.");
  }
  return requireRecord(parseYaml(readFileSync(path, "utf8")), "pnpm lockfile");
};

/** @param {string} resolvedVersion */
const versionWithoutPeerContext = (resolvedVersion) =>
  resolvedVersion.includes("(")
    ? resolvedVersion.slice(0, resolvedVersion.indexOf("("))
    : resolvedVersion;

/** @param {unknown} value @param {string} label */
const requireResolvedVersion = (value, label) => {
  if (typeof value !== "string" || value.length === 0 || value.length > 1024) {
    throw new TypeError(`${label} has an invalid resolved version.`);
  }
  return value;
};

/** @param {string} name @param {unknown} value @param {string} label @returns {readonly [string, string]} */
const resolvedDependency = (name, value, label) => [
  name,
  requireResolvedVersion(value, `${label} ${name}`),
];

/** @param {Record<string, unknown>} record @param {string} label */
const resolvedDependencies = (record, label) =>
  ["dependencies", "optionalDependencies"].flatMap((field) => {
    const dependencies =
      record[field] === undefined
        ? {}
        : requireRecord(record[field], `${label} ${field}`);
    return Object.entries(dependencies).map(([name, value]) =>
      resolvedDependency(name, value, label),
    );
  });

/** @param {Record<string, unknown>} importers */
const publicRuntimeRoots = (importers) =>
  PUBLIC_NPM_PACKAGES.flatMap(({ directory }) => {
    const importer = requireRecord(importers[directory], directory);
    return ["dependencies", "optionalDependencies"].flatMap((field) => {
      const dependencies =
        importer[field] === undefined
          ? {}
          : requireRecord(importer[field], `${directory} ${field}`);
      return Object.entries(dependencies).flatMap(([name, rawDependency]) => {
        if (name.startsWith("@maiaos/")) return [];
        const dependency = requireRecord(rawDependency, `${directory} ${name}`);
        return [resolvedDependency(name, dependency.version, directory)];
      });
    });
  });

/** @param {string} name @param {string} version @param {Map<string, string>} versions */
const retainSingleVersion = (name, version, versions) => {
  const existingVersion = versions.get(name);
  if (existingVersion !== undefined && existingVersion !== version) {
    throw new Error(
      `${name} has multiple runtime versions in the source lock.`,
    );
  }
  versions.set(name, version);
};

/** @param {Record<string, unknown>} packages @param {Record<string, unknown>} snapshots @param {readonly (readonly [string, string])[]} roots */
const traverseRuntimeClosure = (packages, snapshots, roots) => {
  const packageKeys = new Set();
  const snapshotKeys = new Set();
  /** @type {Map<string, string>} */
  const versions = new Map();
  /** @param {readonly [string, string]} entry */
  const visit = ([name, resolvedVersion]) => {
    const snapshotKey = `${name}@${resolvedVersion}`;
    if (snapshotKeys.has(snapshotKey)) return;
    if (snapshotKeys.size >= 256)
      throw new Error("The runtime closure is too large.");
    const version = versionWithoutPeerContext(resolvedVersion);
    retainSingleVersion(name, version, versions);
    const packageKey = `${name}@${version}`;
    requireRecord(packages[packageKey], `source package ${packageKey}`);
    const snapshot = requireRecord(
      snapshots[snapshotKey],
      `source snapshot ${snapshotKey}`,
    );
    packageKeys.add(packageKey);
    snapshotKeys.add(snapshotKey);
    resolvedDependencies(snapshot, snapshotKey).forEach(visit);
  };
  roots.forEach(visit);
  return { packageKeys, snapshotKeys, versions };
};

/** @param {unknown} sourceLock */
export const deriveRuntimeClosurePlan = (sourceLock) => {
  const lock = requireRecord(sourceLock, "source lockfile");
  const importers = requireRecordField(lock, "importers", "source lockfile");
  const packages = requireRecordField(lock, "packages", "source lockfile");
  const snapshots = requireRecordField(lock, "snapshots", "source lockfile");
  const roots = publicRuntimeRoots(importers);
  const directNames = new Set(roots.map(([name]) => name));
  const { packageKeys, snapshotKeys, versions } = traverseRuntimeClosure(
    packages,
    snapshots,
    roots,
  );
  return Object.freeze({
    externalOverrides: Object.freeze(
      Object.fromEntries(
        [...versions.entries()]
          .filter(([name]) => !directNames.has(name))
          .toSorted(),
      ),
    ),
    packageKeys: Object.freeze([...packageKeys].toSorted()),
    snapshotKeys: Object.freeze([...snapshotKeys].toSorted()),
  });
};

/** @param {string} key */
const packageNameFromLockKey = (key) => {
  const separator = key.startsWith("@")
    ? key.indexOf("@", key.indexOf("/") + 1)
    : key.indexOf("@");
  if (separator <= 0)
    throw new TypeError("The installed lock has an invalid key.");
  return key.slice(0, separator);
};

/** @param {Record<string, unknown>} packages @param {readonly string[]} keys */
const requireRegistryIntegrity = (packages, keys) => {
  keys.forEach((key) => {
    const package_ = requireRecord(packages[key], `installed package ${key}`);
    const resolution = requireRecord(
      package_.resolution,
      `installed package ${key} resolution`,
    );
    if (
      typeof resolution.integrity !== "string" ||
      !resolution.integrity.startsWith("sha512-")
    ) {
      throw new Error(`Installed package ${key} has no registry integrity.`);
    }
  });
};

/** @param {Record<string, unknown>} lock @param {string} label */
const closureSections = (lock, label) => ({
  packages: requireRecordField(lock, "packages", label),
  snapshots: requireRecordField(lock, "snapshots", label),
});

/** @param {Record<string, unknown>} section */
const externalLockKeys = (section) =>
  Object.keys(section)
    .filter((key) => !packageNameFromLockKey(key).startsWith("@maiaos/"))
    .toSorted();

/** @param {unknown} value @param {string} label */
const withoutImporterContext = (value, label) =>
  Object.fromEntries(
    Object.entries(requireRecord(value, label))
      .filter(([field]) => field !== "dev" && field !== "optional")
      .map(([field, fieldValue]) => [field, normalizeJson(fieldValue)]),
  );

/** @param {unknown} value @returns {unknown} */
function normalizeJson(value) {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(/** @type {Record<string, unknown>} */ (value))
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([field, fieldValue]) => [field, normalizeJson(fieldValue)]),
  );
}

/** @param {{ packages: Record<string, unknown>; snapshots: Record<string, unknown> }} sections @param {readonly string[]} packageKeys @param {readonly string[]} snapshotKeys */
const closureIdentity = (sections, packageKeys, snapshotKeys) => {
  const closure = {
    packages: Object.fromEntries(
      packageKeys.map((key) => [
        key,
        withoutImporterContext(sections.packages[key], key),
      ]),
    ),
    snapshots: Object.fromEntries(
      snapshotKeys.map((key) => [
        key,
        withoutImporterContext(sections.snapshots[key], key),
      ]),
    ),
  };
  return Object.freeze({
    closure,
    sha256: createHash("sha256").update(JSON.stringify(closure)).digest("hex"),
  });
};

/** @param {unknown} sourceLock @param {unknown} installedLock @param {RuntimeClosurePlan} plan */
export const verifyRuntimeClosure = (sourceLock, installedLock, plan) => {
  const source = requireRecord(sourceLock, "source lockfile");
  const installed = requireRecord(installedLock, "installed lockfile");
  const sourceSections = closureSections(source, "source lockfile");
  const installedSections = closureSections(installed, "installed lockfile");
  const packageKeys = externalLockKeys(installedSections.packages);
  const snapshotKeys = externalLockKeys(installedSections.snapshots);
  assert.deepEqual(packageKeys, plan.packageKeys);
  assert.deepEqual(snapshotKeys, plan.snapshotKeys);
  requireRegistryIntegrity(installedSections.packages, packageKeys);
  const sourceIdentity = closureIdentity(
    sourceSections,
    packageKeys,
    snapshotKeys,
  );
  const installedIdentity = closureIdentity(
    installedSections,
    packageKeys,
    snapshotKeys,
  );
  assert.deepEqual(installedIdentity.closure, sourceIdentity.closure);
  return Object.freeze({
    installedSha256: installedIdentity.sha256,
    packageCount: packageKeys.length,
    snapshotCount: snapshotKeys.length,
    sourceSha256: sourceIdentity.sha256,
  });
};

/** @param {{ externalClosure: RuntimeClosureIdentity; materializedPackages: MaterializedPackageInventory; nativeArtifacts: readonly Record<string, unknown>[]; packages: readonly Record<string, unknown>[]; revision: string; sourceRevisionAuthority?: SourceRevisionAuthority; toolchain: LocalToolchain; liveBoundary: Record<string, unknown> }} input */
export const makeLocalArtifactManifest = (input) =>
  Object.freeze({
    createdAt: new Date().toISOString(),
    evidence: localArtifactEvidence(
      input.sourceRevisionAuthority ?? "locally_observed_origin_main",
    ),
    externalClosure: input.externalClosure,
    liveBoundary: input.liveBoundary,
    materializedPackages: input.materializedPackages,
    nativeArtifacts: input.nativeArtifacts,
    nodeVersion: REQUIRED_NODE_VERSION,
    npmVersion: input.toolchain.npmVersion,
    packages: input.packages,
    pnpmVersion: input.toolchain.pnpmVersion,
    releaseQualified: false,
    revision: input.revision,
    schemaVersion: LOCAL_NPM_ARTIFACT_SCHEMA_VERSION,
    version: STABLE_NPM_VERSION,
  });

/** @param {SourceRevisionAuthority} sourceRevisionAuthority */
const localArtifactEvidence = (sourceRevisionAuthority) => ({
  cleanHost: false,
  installedDependencyClosure: "normalized_source_resolved_lock_graph",
  materializedDependencyInventory:
    "observed_platform_subset_of_source_resolved_graph",
  networkRegistryAccess:
    "package_manager_offline_configured_observation_unavailable",
  ordinaryProductComposition: false,
  packageMetadataCache: "existing_host_cache_unqualified",
  packageStore: "existing_host_store_integrity_verified_unqualified",
  processContainment: "direct_child_only_no_descendant_containment",
  registryProvenance: false,
  sourceLockfileTrust: "exact_source_revision",
  sourceRevisionAuthority,
  stagedLockfile: "source_validated_not_rewritten",
  testRuntimeRootAuthority: true,
});

/** @param {readonly { file: string; id: string }[]} tarballs @param {string} artifactDirectory */
const tarballSpecifiers = (tarballs, artifactDirectory) =>
  Object.fromEntries(
    tarballs.map(({ file, id }) => [
      id,
      `file:${join(artifactDirectory, file)}`,
    ]),
  );

/** @param {string} installRoot @param {Readonly<Record<string, string>>} specifiers */
const writeInstallManifest = (installRoot, specifiers) => {
  const dependencies = Object.fromEntries(
    ["@maiaos/cli", "@maiaos/node"].map((id) => {
      const specifier = specifiers[id];
      if (specifier === undefined) throw new Error(`Missing tarball ${id}.`);
      return [id, specifier];
    }),
  );
  const manifest = {
    dependencies,
    name: "maia-local-artifact-verification",
    packageManager: `pnpm@${REQUIRED_PNPM_VERSION}`,
    private: true,
    version: "0.0.0",
  };
  writeFileSync(
    join(installRoot, "package.json"),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { encoding: "utf8", mode: 0o644 },
  );
};

/** @param {string} installRoot @param {RuntimeClosurePlan} plan @param {Readonly<Record<string, string>>} specifiers */
const writeInstallWorkspace = (installRoot, plan, specifiers) => {
  const overrides = Object.fromEntries(
    [
      ...Object.entries(plan.externalOverrides),
      ...Object.entries(specifiers),
    ].toSorted(([left], [right]) => left.localeCompare(right)),
  );
  writeFileSync(
    join(installRoot, "pnpm-workspace.yaml"),
    stringifyYaml({ overrides, packages: ["."] }),
    { encoding: "utf8", mode: 0o644 },
  );
};

/** @param {string} installRoot @param {NodeJS.ProcessEnv} environment @param {OwnedProcessSupervisor} supervisor */
const assertInstalledVersions = async (
  installRoot,
  environment,
  supervisor,
) => {
  const binaries = [
    ["maia", "node_modules/@maiaos/cli/dist/bin/maia.mjs"],
    ["maia-node", "node_modules/@maiaos/node/dist/bin/maia-node.mjs"],
  ];
  await Promise.all(
    binaries.map(async ([label, relativePath]) => {
      assert.ok(label !== undefined && relativePath !== undefined);
      const commandLabel = `${label} --version`;
      const result = await supervisor.run({
        arguments: [join(installRoot, relativePath), "--version"],
        command: process.execPath,
        cwd: installRoot,
        environment,
        label: commandLabel,
        maximumOutputBytes: 64 * 1024,
        timeoutMilliseconds: 10_000,
      });
      assertStableVersionOutput(requireSuccess(result, commandLabel), label);
    }),
  );
};

/** @param {{ environment: NodeJS.ProcessEnv; installRoot: string; pnpmCli: string; storeDirectory: string; supervisor: OwnedProcessSupervisor }} input */
const resolveOfflineTarballs = async (input) => {
  await runPnpm(
    input.pnpmCli,
    [
      "install",
      "--lockfile-only",
      "--offline",
      "--ignore-scripts",
      "--no-frozen-lockfile",
      "--store-dir",
      input.storeDirectory,
    ],
    {
      cwd: input.installRoot,
      env: input.environment,
      supervisor: input.supervisor,
      visible: true,
    },
  );
};

/** @param {{ environment: NodeJS.ProcessEnv; installRoot: string; pnpmCli: string; storeDirectory: string; supervisor: OwnedProcessSupervisor }} input */
const materializeOfflineTarballs = async (input) => {
  await runPnpm(
    input.pnpmCli,
    [
      "install",
      "--frozen-lockfile",
      "--offline",
      "--ignore-scripts",
      "--store-dir",
      input.storeDirectory,
    ],
    {
      cwd: input.installRoot,
      env: input.environment,
      supervisor: input.supervisor,
      visible: true,
    },
  );
};

/** @param {NodeJS.ProcessEnv} environment @param {string} metadataCacheDirectory */
const withMetadataCache = (environment, metadataCacheDirectory) =>
  Object.fromEntries([
    ...Object.entries(environment).filter(
      ([name]) => name !== "XDG_CACHE_HOME",
    ),
    ["XDG_CACHE_HOME", metadataCacheDirectory],
  ]);

/** @param {{ artifactDirectory: string; environment: NodeJS.ProcessEnv; metadataCacheDirectory: string; runtimeRoot: string; sourceRoot: string; tarballs: readonly { file: string; id: string }[]; temporaryRoot: string }} input */
const prepareIsolatedInstall = (input) => {
  const installRoot = join(input.temporaryRoot, "install");
  mkdirSync(installRoot);
  const sourceLock = readPnpmLockfile(join(input.sourceRoot, "pnpm-lock.yaml"));
  const plan = deriveRuntimeClosurePlan(sourceLock);
  const specifiers = tarballSpecifiers(input.tarballs, input.artifactDirectory);
  writeInstallManifest(installRoot, specifiers);
  writeInstallWorkspace(installRoot, plan, specifiers);
  return {
    installRoot,
    plan,
    runtimeRoot: input.runtimeRoot,
    sourceLock,
  };
};

/** @param {{ environment: NodeJS.ProcessEnv; prepared: { installRoot: string; plan: RuntimeClosurePlan; runtimeRoot: string; sourceLock: Record<string, unknown> }; supervisor: OwnedProcessSupervisor }} input */
const qualifyMaterializedInstall = async (input) => {
  assertInstalledClosure(input.prepared.installRoot);
  const materializedPackages = inventoryMaterializedPackages(
    input.prepared.installRoot,
    input.prepared.plan,
  );
  await assertInstalledVersions(
    input.prepared.installRoot,
    input.environment,
    input.supervisor,
  );
  const liveBoundary = await qualifyLiveBoundary({
    environment: input.environment,
    installRoot: input.prepared.installRoot,
    runtimeRoot: input.prepared.runtimeRoot,
    supervisor: input.supervisor,
  });
  return { liveBoundary, materializedPackages };
};

/** @param {{ artifactDirectory: string; environment: NodeJS.ProcessEnv; metadataCacheDirectory: string; pnpmCli: string; runtimeRoot: string; sourceRoot: string; storeDirectory: string; supervisor: OwnedProcessSupervisor; tarballs: readonly { file: string; id: string; version: string }[]; temporaryRoot: string }} input */
const qualifyInstall = async (input) => {
  const prepared = prepareIsolatedInstall(input);
  const installInput = {
    ...input,
    environment: withMetadataCache(
      input.environment,
      input.metadataCacheDirectory,
    ),
    installRoot: prepared.installRoot,
  };
  await resolveOfflineTarballs(installInput);
  const externalClosure = verifyRuntimeClosure(
    prepared.sourceLock,
    readPnpmLockfile(join(prepared.installRoot, "pnpm-lock.yaml")),
    prepared.plan,
  );
  await materializeOfflineTarballs(installInput);
  const materialized = await qualifyMaterializedInstall({
    environment: input.environment,
    prepared,
    supervisor: input.supervisor,
  });
  return Object.freeze({ externalClosure, ...materialized });
};

/** @param {NodeJS.ProcessEnv} environment */
export const makeStoreDiscoveryEnvironment = (environment) => {
  const userHome = homedir();
  const selected = {
    ...environment,
    ...Object.fromEntries([
      ["HOME", userHome],
      ["USERPROFILE", userHome],
    ]),
  };
  ["XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"].forEach((name) =>
    Reflect.deleteProperty(selected, name),
  );
  return selected;
};

/** @param {LocalToolchain} toolchain @param {NodeJS.ProcessEnv} environment @param {OwnedProcessSupervisor} supervisor */
const resolveOfflineStore = async (toolchain, environment, supervisor) => {
  const storeDirectory = await runPnpm(toolchain.pnpmCli, ["store", "path"], {
    cwd: repositoryRoot,
    env: makeStoreDiscoveryEnvironment(environment),
    supervisor,
  });
  const metadata = lstatSync(storeDirectory, { throwIfNoEntry: false });
  if (
    metadata === undefined ||
    metadata.isSymbolicLink() ||
    !metadata.isDirectory()
  ) {
    throw new Error(`The offline pnpm store is unavailable: ${storeDirectory}`);
  }
  return storeDirectory;
};

const resolveOfflineMetadataCache = () => {
  const candidates = [
    Reflect.get(process.env, "XDG_CACHE_HOME"),
    process.platform === "darwin"
      ? join(homedir(), "Library", "Caches")
      : undefined,
    join(homedir(), ".cache"),
  ].filter((value) => value !== undefined);
  const cacheDirectory = candidates.find((candidate) => {
    const metadata = lstatSync(join(candidate, "pnpm", "v11", "metadata"), {
      throwIfNoEntry: false,
    });
    return (
      metadata !== undefined &&
      !metadata.isSymbolicLink() &&
      metadata.isDirectory()
    );
  });
  if (cacheDirectory === undefined) {
    throw new Error("The offline pnpm package metadata cache is unavailable.");
  }
  return cacheDirectory;
};

/** @param {string} revision */
const resolveArtifactDestinations = (revision) => {
  const artifactParent = prepareLocalArtifactParent(repositoryRoot);
  const finalDirectory = join(
    artifactParent,
    `${STABLE_NPM_VERSION}-${revision.slice(0, 12)}`,
  );
  if (existsSync(finalDirectory)) {
    throw new Error(`${finalDirectory} already exists.`);
  }
  return { artifactParent, finalDirectory };
};

/** @param {string} temporaryRoot */
const prepareLocalArtifactEnvironment = (temporaryRoot) => {
  const home = join(temporaryRoot, "home");
  return makeLocalArtifactEnvironment(process.env, {
    corepackHome: join(homedir(), ".cache", "node", "corepack"),
    home,
    npmConfig: prepareHome(home),
  });
};

/** @param {{ runtimeRoot: string; supervisor: OwnedProcessSupervisor; temporaryRoot: string; unpublishedLocalHead: boolean }} input @returns {Promise<LocalArtifactContext>} */
const createLocalArtifactContext = async (input) => {
  const environment = prepareLocalArtifactEnvironment(input.temporaryRoot);
  const toolchain = assertToolchain(environment);
  const { revision, sourceRevisionAuthority } = assertGitIdentity(
    environment,
    input.unpublishedLocalHead,
  );
  const destinations = resolveArtifactDestinations(revision);
  const storeDirectory = await resolveOfflineStore(
    toolchain,
    environment,
    input.supervisor,
  );
  return {
    environment,
    finalDirectory: destinations.finalDirectory,
    metadataCacheDirectory: resolveOfflineMetadataCache(),
    pending: mkdtempSync(join(destinations.artifactParent, ".pending-")),
    revision,
    runtimeRoot: input.runtimeRoot,
    sourceRevisionAuthority,
    sourceRoot: join(input.temporaryRoot, "source"),
    storeDirectory,
    temporaryRoot: input.temporaryRoot,
    toolchain,
  };
};

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor */
const installStagedSource = (context, supervisor) =>
  runPnpm(
    context.toolchain.pnpmCli,
    [
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--offline",
      "--trust-lockfile",
      "--store-dir",
      context.storeDirectory,
    ],
    {
      cwd: context.sourceRoot,
      env: context.environment,
      supervisor,
      visible: true,
    },
  );

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor */
const prepareStagedSource = async (context, supervisor) => {
  await cloneSource({
    environment: context.environment,
    revision: context.revision,
    sourceRoot: context.sourceRoot,
    supervisor,
  });
  await installStagedSource(context, supervisor);
  await runPnpm(context.toolchain.pnpmCli, ["check"], {
    cwd: context.sourceRoot,
    env: context.environment,
    supervisor,
    visible: true,
  });
  prepareStableNpmPackages({ root: context.sourceRoot });
};

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor */
const buildStagedPackages = async (context, supervisor) => {
  await runPnpm(
    context.toolchain.pnpmCli,
    [
      "--config.verify-deps-before-run=false",
      "--filter",
      "@maiaos/node...",
      "--filter",
      "@maiaos/cli...",
      "build",
    ],
    {
      cwd: context.sourceRoot,
      env: context.environment,
      supervisor,
      visible: true,
    },
  );
  const release = verifyReleaseManifest(
    join(context.sourceRoot, "services/node/dist/bin/maia-node.release.json"),
    context.sourceRoot,
  );
  if (release.releaseQualified) {
    throw new Error(
      "The local node release manifest made an unsupported claim.",
    );
  }
  return release;
};

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor */
const packStagedPackages = async (context, supervisor) => {
  await PUBLIC_NPM_PACKAGES.reduce(
    (pending, { directory }) =>
      pending.then(async () => {
        await runPnpm(
          context.toolchain.pnpmCli,
          ["--dir", directory, "pack", "--pack-destination", context.pending],
          {
            cwd: context.sourceRoot,
            env: context.environment,
            supervisor,
            visible: true,
          },
        );
      }),
    Promise.resolve(),
  );
  return verifyStableNpmTarballs({ directory: context.pending });
};

const packedNodePrefix = "services/node/";
const packedNativePathPattern =
  /^package\/dist\/bin\/maia-process-host-(?:darwin-arm64|linux-x64|win32-x64)(?:\.exe)?(?:\.build\.json)?$/u;

/** @param {string} sourcePath */
const packedNodePath = (sourcePath) => {
  if (
    !sourcePath.startsWith(packedNodePrefix) ||
    sourcePath.includes("\\") ||
    sourcePath.split("/").includes("..")
  ) {
    throw new Error("The native artifact path is outside @maiaos/node.");
  }
  return `package/${sourcePath.slice(packedNodePrefix.length)}`;
};

/** @param {readonly PackedEntry[]} entries @param {string} path */
const requirePackedNativeEntry = (entries, path) => {
  const entry = entries.find((candidate) => candidate.path === path);
  if (entry?.type !== "file" || entry.body === undefined || entry.size <= 0) {
    throw new Error(`The packed native artifact is unavailable: ${path}`);
  }
  return entry;
};

/** @param {PackedEntry} entry */
const packedEntryDigest = (entry) =>
  createHash("sha256")
    .update(entry.body ?? Buffer.alloc(0))
    .digest("hex");

/** @param {PackedEntry} entry @param {{ bytes: number; sha256: string }} identity @param {readonly number[]} allowedModes */
const assertPackedNativeIdentity = (entry, identity, allowedModes) => {
  if (
    !allowedModes.includes(entry.mode) ||
    entry.size !== identity.bytes ||
    packedEntryDigest(entry) !== identity.sha256
  ) {
    throw new Error(
      `The packed native artifact identity changed: ${entry.path}`,
    );
  }
};

/** @param {readonly VerifiedNativeArtifact[]} nativeArtifacts */
const expectedPackedNativePaths = (nativeArtifacts) =>
  nativeArtifacts
    .flatMap(({ artifact, buildMetadata }) => [
      packedNodePath(artifact.path),
      packedNodePath(buildMetadata.path),
    ])
    .toSorted();

/** @param {readonly PackedEntry[]} entries */
const observedPackedNativePaths = (entries) =>
  entries
    .filter(
      ({ path, type }) => type === "file" && packedNativePathPattern.test(path),
    )
    .map(({ path }) => path)
    .toSorted();

/** @param {readonly PackedEntry[]} entries @param {readonly VerifiedNativeArtifact[]} nativeArtifacts */
const assertPackedNativeSet = (entries, nativeArtifacts) => {
  assert.deepEqual(
    observedPackedNativePaths(entries),
    expectedPackedNativePaths(nativeArtifacts),
    "The packed native artifact set differs from the verified release manifest.",
  );
};

/** @param {PackedEntry} entry @param {{ sha256: string }} identity */
const packedNativeProjection = (entry, identity) =>
  Object.freeze({
    bytes: entry.size,
    mode: entry.mode.toString(8),
    path: entry.path.slice("package/".length),
    sha256: identity.sha256,
  });

/** @param {readonly PackedEntry[]} entries @param {VerifiedNativeArtifact} native @param {string} revision */
const bindPackedNativeArtifact = (entries, native, revision) => {
  if (native.releaseQualified || native.sourceRevision !== revision) {
    throw new Error("The packed native artifact source identity is invalid.");
  }
  const artifact = requirePackedNativeEntry(
    entries,
    packedNodePath(native.artifact.path),
  );
  const buildMetadata = requirePackedNativeEntry(
    entries,
    packedNodePath(native.buildMetadata.path),
  );
  assertPackedNativeIdentity(
    artifact,
    native.artifact,
    native.targetTriple === "win32-x64" ? [0o644, 0o755] : [0o755],
  );
  assertPackedNativeIdentity(buildMetadata, native.buildMetadata, [0o644]);
  return Object.freeze({
    artifact: packedNativeProjection(artifact, native.artifact),
    buildMetadata: packedNativeProjection(buildMetadata, native.buildMetadata),
    missingReleaseEvidence: Object.freeze([...native.missingReleaseEvidence]),
    protocolVersion: native.protocolVersion,
    releaseQualified: false,
    signingState: native.signingState,
    sourceRevision: native.sourceRevision,
    targetTriple: native.targetTriple,
  });
};

/**
 * Binds the source-verified manifest to the bytes and executable mode retained
 * by the @maiaos/node archive. No extraction occurs, so archive paths stay
 * inert.
 *
 * @param {readonly PackedEntry[]} entries
 * @param {readonly VerifiedNativeArtifact[]} nativeArtifacts
 * @param {string} revision
 */
export const bindPackedNativeArtifacts = (
  entries,
  nativeArtifacts,
  revision,
) => {
  assertPackedNativeSet(entries, nativeArtifacts);
  return Object.freeze(
    nativeArtifacts
      .map((native) => bindPackedNativeArtifact(entries, native, revision))
      .toSorted((left, right) =>
        left.targetTriple.localeCompare(right.targetTriple),
      ),
  );
};

/** @param {LocalArtifactContext} context @param {readonly { archive: Record<string, unknown>; file: string; id: string; version: string }[]} tarballs */
const describeLocalTarballs = (context, tarballs) =>
  tarballs.map(({ archive, file, id, version }) =>
    Object.freeze({
      archive,
      file,
      id,
      ...fileDigests(join(context.pending, file)),
      version,
    }),
  );

/** @param {LocalArtifactContext} context @param {readonly { file: string; id: string }[]} tarballs @param {readonly VerifiedNativeArtifact[]} nativeArtifacts */
const readPackedNativeArtifacts = (context, tarballs, nativeArtifacts) => {
  const nodeTarball = tarballs.find(({ id }) => id === "@maiaos/node");
  if (nodeTarball === undefined) {
    throw new Error("The @maiaos/node tarball is unavailable.");
  }
  return bindPackedNativeArtifacts(
    inspectNpmTarball(join(context.pending, nodeTarball.file)).entries,
    nativeArtifacts,
    context.revision,
  );
};

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor @param {readonly { archive: Record<string, unknown>; file: string; id: string; version: string }[]} tarballs */
const qualifyImmutableTarballs = async (context, supervisor, tarballs) => {
  const before = describeLocalTarballs(context, tarballs);
  const qualification = await qualifyInstall({
    ...context,
    artifactDirectory: context.pending,
    pnpmCli: context.toolchain.pnpmCli,
    supervisor,
    tarballs,
  });
  const packages = describeLocalTarballs(context, tarballs);
  assert.deepEqual(
    packages,
    before,
    "Tarball bytes changed during isolated install qualification.",
  );
  return { packages, qualification };
};

/** @param {LocalArtifactContext} context @param {OwnedProcessSupervisor} supervisor */
const assembleLocalArtifacts = async (context, supervisor) => {
  await prepareStagedSource(context, supervisor);
  const release = await buildStagedPackages(context, supervisor);
  const tarballs = await packStagedPackages(context, supervisor);
  const nativeArtifacts = readPackedNativeArtifacts(
    context,
    tarballs,
    release.nativeArtifacts,
  );
  const { packages, qualification } = await qualifyImmutableTarballs(
    context,
    supervisor,
    tarballs,
  );
  return makeLocalArtifactManifest({
    externalClosure: qualification.externalClosure,
    liveBoundary: qualification.liveBoundary,
    materializedPackages: qualification.materializedPackages,
    nativeArtifacts,
    packages,
    revision: context.revision,
    sourceRevisionAuthority: context.sourceRevisionAuthority,
    toolchain: context.toolchain,
  });
};

/** @param {LocalArtifactContext} context @param {Record<string, unknown>} manifest */
const persistLocalArtifacts = (context, manifest) => {
  writeFileSync(
    join(context.pending, "local-artifacts.json"),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o644 },
  );
  renameSync(context.pending, context.finalDirectory);
  process.stdout.write(
    `${JSON.stringify({ directory: context.finalDirectory, manifest })}\n`,
  );
};

/** @param {unknown} failure */
const normalizeFailure = (failure) =>
  failure instanceof Error ? failure : new Error(String(failure));

/** @param {{ pending: string | undefined; runtimeRoot: string | undefined; supervisor: OwnedProcessSupervisor; supervisorClosed: boolean; temporaryRoot: string }} input */
const finishLocalArtifactCleanup = async (input) => {
  /** @type {Error | undefined} */
  let cleanupFailure;
  if (!input.supervisorClosed) {
    try {
      await input.supervisor.close();
    } catch (error) {
      cleanupFailure = normalizeFailure(error);
    }
  }
  if (input.pending !== undefined) {
    rmSync(input.pending, { force: true, recursive: true });
  }
  if (input.runtimeRoot !== undefined) {
    rmSync(input.runtimeRoot, { force: true, recursive: true });
  }
  rmSync(input.temporaryRoot, { force: true, recursive: true });
  return cleanupFailure;
};

/** @param {Error | undefined} cleanupFailure @param {Error | undefined} operationFailure */
const requireSuccessfulLocalArtifactRun = (
  cleanupFailure,
  operationFailure,
) => {
  if (cleanupFailure !== undefined && operationFailure !== undefined) {
    throw new Error(`${operationFailure.message}; ${cleanupFailure.message}`, {
      cause: new AggregateError(
        [operationFailure, cleanupFailure],
        "Artifact operation and cleanup both failed.",
      ),
    });
  }
  if (cleanupFailure !== undefined) throw cleanupFailure;
  if (operationFailure !== undefined) throw operationFailure;
};

export const createLocalArtifactTemporaryRoot = () =>
  realpathSync(mkdtempSync(join(tmpdir(), "maia-npm-local-")));

export const createLocalArtifactRuntimeRoot = () =>
  realpathSync(
    mkdtempSync(
      join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "mnr-"),
    ),
  );

/** @param {LocalArtifactContext} context @param {Record<string, unknown>} manifest @param {OwnedProcessSupervisor} supervisor */
const completeLocalArtifactOperation = async (
  context,
  manifest,
  supervisor,
) => {
  await supervisor.cleanup();
  supervisor.throwIfInterrupted();
  await supervisor.close();
  persistLocalArtifacts(context, manifest);
};

/** @param {{ unpublishedLocalHead: boolean }} options */
const createLocalArtifacts = async (options) => {
  const temporaryRoot = createLocalArtifactTemporaryRoot();
  const supervisor = createOwnedProcessSupervisor();
  let supervisorClosed = false;
  let pending, runtimeRoot;
  /** @type {Error | undefined} */
  let operationFailure;
  try {
    runtimeRoot = createLocalArtifactRuntimeRoot();
    const context = await createLocalArtifactContext({
      runtimeRoot,
      supervisor,
      temporaryRoot,
      unpublishedLocalHead: options.unpublishedLocalHead,
    });
    pending = context.pending;
    const manifest = await assembleLocalArtifacts(context, supervisor);
    await completeLocalArtifactOperation(context, manifest, supervisor);
    supervisorClosed = true;
  } catch (error) {
    operationFailure = normalizeFailure(error);
  }
  const cleanupFailure = await finishLocalArtifactCleanup({
    pending,
    runtimeRoot,
    supervisor,
    supervisorClosed,
    temporaryRoot,
  });
  requireSuccessfulLocalArtifactRun(cleanupFailure, operationFailure);
};

/** @param {readonly string[]} argv */
export const runLocalNpmArtifactCli = async (argv) => {
  const options = parseLocalNpmArtifactArguments(argv);
  await createLocalArtifacts(options);
};

if (isDirectRun(import.meta.url)) {
  try {
    await runLocalNpmArtifactCli(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
