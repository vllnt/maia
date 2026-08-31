import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  prepareNpmPackages,
  PUBLIC_NPM_PACKAGES,
  REQUIRED_NODE_VERSION,
  REQUIRED_PNPM_VERSION,
  verifyNpmTarballs,
} from "./canary-packages.mjs";

const npmRegistry = "https://registry.npmjs.org/";
const npmScope = "@maiaos";
const requiredNpmVersion = Object.freeze([11, 5, 1]);
const commandOutputBytes = 1024 * 1024;
const commandTimeoutMilliseconds = 30 * 60 * 1000;
const registryPropagationAttempts = 61;
const registryPropagationDelayMilliseconds = 5000;
const registryReadAttempts = 5;
const allowedMfaModes = new Set(["auth-and-writes"]);
const allowedOrgRoles = new Set(["admin", "developer", "member", "owner"]);
const sensitiveEnvironmentName =
  /(?:^|_)(?:auth|credential|otp|password|secret|token)(?:_|$)/iu;

/**
 * @typedef {Readonly<{ status: number | null; stderr: string; stdout: string }>} CommandResult
 * @typedef {Readonly<{ file: string; id: string; integrity: string; sha256: string; bytes: number; version: string }>} ReleaseTarball
 * @typedef {Readonly<{ id: string; state: "already-published-exact" | "publish"; version: string }>} PublicationPlanEntry
 * @typedef {Readonly<{ state: "observed"; value: string | undefined }> | Readonly<{ error: unknown; state: "failed" }>} RegistryIntegrityObservation
 */

export const MANUAL_CANARY_PACKAGE_NAMES = Object.freeze(
  PUBLIC_NPM_PACKAGES.map(({ id }) => id),
);

/** @param {string} revision */
export const manualCanaryVersionFromRevision = (revision) => {
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    throw new TypeError("The manual canary revision must be a full Git SHA.");
  }
  return `0.1.0-canary.${revision.slice(0, 7)}.manual.1`;
};

/** @param {string} version */
export const manualCanaryConfirmation = (version) =>
  `publish @maiaos ${version} canary without registry provenance`;

/** @param {string} path */
const fileDigests = (path) => {
  const bytes = readFileSync(path);
  return Object.freeze({
    bytes: bytes.byteLength,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
};

/** @param {unknown} value @param {string} label */
const requireObject = (value, label) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return /** @type {Record<string, unknown>} */ (value);
};

/** @param {string} value @param {string} label @returns {unknown} */
const parseJson = (value, label) => {
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(value));
    return parsed;
  } catch {
    throw new TypeError(`${label} did not return bounded JSON.`);
  }
};

/** @param {CommandResult} result @param {string} label */
const requireSuccess = (result, label) => {
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw new Error(`${label} failed${detail === "" ? "." : `: ${detail}`}`);
  }
  return result.stdout.trim();
};

/**
 * @param {string} command
 * @param {ReadonlyArray<string>} arguments_
 * @param {{ cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number }} [options]
 * @returns {CommandResult}
 */
const runCaptured = (command, arguments_, options = {}) => {
  const result = spawnSync(command, [...arguments_], {
    cwd: options.cwd,
    encoding: "utf8",
    env: options.env,
    maxBuffer: commandOutputBytes,
    shell: false,
    timeout: options.timeout ?? commandTimeoutMilliseconds,
  });
  if (result.error !== undefined) throw result.error;
  return Object.freeze({
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  });
};

/**
 * @param {string} command
 * @param {ReadonlyArray<string>} arguments_
 * @param {{ cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number }} [options]
 */
const runInteractive = (command, arguments_, options = {}) => {
  const result = spawnSync(command, [...arguments_], {
    cwd: options.cwd,
    env: options.env,
    shell: false,
    stdio: "inherit",
    timeout: options.timeout ?? commandTimeoutMilliseconds,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} failed with status ${String(result.status)}.`);
  }
};

/** @param {Readonly<Record<string, string | undefined>>} environment @returns {NodeJS.ProcessEnv} */
export const scrubReleaseEnvironment = (environment) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      ([name, value]) =>
        value !== undefined && !sensitiveEnvironmentName.test(name),
    ),
  );

const environmentAllowlist = Object.freeze([
  "BROWSER",
  "DISPLAY",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
  "USER",
  "XDG_RUNTIME_DIR",
]);

/** @param {NodeJS.ProcessEnv} source @returns {NodeJS.ProcessEnv} */
const selectReleaseEnvironment = (source) =>
  Object.fromEntries(
    environmentAllowlist.flatMap((name) =>
      source[name] === undefined ? [] : [[name, source[name]]],
    ),
  );

/** @param {string} home @param {string} userConfig @returns {NodeJS.ProcessEnv} */
const makeBuildEnvironment = (home, userConfig) => ({
  ...selectReleaseEnvironment(scrubReleaseEnvironment(process.env)),
  ["CI"]: "true",
  ["DO_NOT_TRACK"]: "1",
  ["HOME"]: home,
  ["NPM_CONFIG_USERCONFIG"]: userConfig,
  ["TURBO_TELEMETRY_DISABLED"]: "1",
  ["XDG_CACHE_HOME"]: join(home, ".cache"),
  ["XDG_CONFIG_HOME"]: join(home, ".config"),
  ["XDG_DATA_HOME"]: join(home, ".local", "share"),
});

/** @param {string} userConfig @returns {NodeJS.ProcessEnv} */
const makeAuthenticationEnvironment = (userConfig) => ({
  ...selectReleaseEnvironment(scrubReleaseEnvironment(process.env)),
  ["HOME"]: process.env.HOME,
  ["NPM_CONFIG_USERCONFIG"]: userConfig,
});

/** @param {CommandResult} result */
const isRegistryNotFound = (result) =>
  result.status !== 0 && /(?:E404|404 Not Found)/u.test(result.stderr);

/**
 * @param {string} id
 * @param {CommandResult} result
 */
export const classifyPackageNameResult = (id, result) => {
  if (isRegistryNotFound(result)) {
    return Object.freeze({ id, state: "unregistered", versions: [] });
  }
  const output = requireSuccess(result, `Registry name check for ${id}`);
  const value = parseJson(output, `Registry name check for ${id}`);
  let versions = [];
  if (Array.isArray(value)) versions = value;
  if (typeof value === "string") versions = [value];
  if (!versions.every((version) => typeof version === "string")) {
    throw new TypeError(`${id} returned invalid registry versions.`);
  }
  return Object.freeze({
    id,
    state: "registered",
    versions: Object.freeze([...versions]),
  });
};

/** @param {NodeJS.ProcessEnv} environment */
const inspectPackageNames = (environment) =>
  Object.freeze(
    MANUAL_CANARY_PACKAGE_NAMES.map((id) =>
      classifyPackageNameResult(
        id,
        runCaptured(
          "npm",
          ["view", id, "versions", "--json", `--registry=${npmRegistry}`],
          { env: environment },
        ),
      ),
    ),
  );

/** @param {ReadonlyArray<{ id: string; state: string; versions: ReadonlyArray<string> }>} names */
const printPackageNames = (names) => {
  console.log("Exact manual-canary package names, in publication order:");
  names.forEach(({ id, state, versions }) => {
    const suffix =
      state === "unregistered"
        ? "unregistered"
        : `registered (${versions.join(", ")})`;
    console.log(`  ${id}: ${suffix}`);
  });
};

/** @param {string} value */
const parseVersionTuple = (value) => {
  if (!/^\d+\.\d+\.\d+$/u.test(value)) {
    throw new TypeError(`Invalid semantic version: ${value}`);
  }
  return value.split(".").map(Number);
};

/** @param {ReadonlyArray<number>} actual @param {ReadonlyArray<number>} required */
const versionAtLeast = (actual, required) => {
  const [actualMajor = -1, actualMinor = -1, actualPatch = -1] = actual;
  const [requiredMajor = -1, requiredMinor = -1, requiredPatch = -1] = required;
  return (
    actualMajor > requiredMajor ||
    (actualMajor === requiredMajor &&
      (actualMinor > requiredMinor ||
        (actualMinor === requiredMinor && actualPatch >= requiredPatch)))
  );
};

const assertToolchain = () => {
  if (process.version !== `v${REQUIRED_NODE_VERSION}`) {
    throw new Error(`Run this release with Node ${REQUIRED_NODE_VERSION}.`);
  }
  const pnpm = requireSuccess(runCaptured("pnpm", ["--version"]), "pnpm");
  if (pnpm !== REQUIRED_PNPM_VERSION) {
    throw new Error(`Run this release with pnpm ${REQUIRED_PNPM_VERSION}.`);
  }
  const npm = requireSuccess(runCaptured("npm", ["--version"]), "npm");
  if (!versionAtLeast(parseVersionTuple(npm), requiredNpmVersion)) {
    throw new Error("Run this release with npm 11.5.1 or newer.");
  }
};

/** @param {ReadonlyArray<string>} arguments_ @param {string} label */
const gitOutput = (arguments_, label) =>
  requireSuccess(
    runCaptured("git", arguments_, { cwd: repositoryRoot }),
    label,
  );

const assertGitIdentity = () => {
  const trackedStatus = gitOutput(
    ["status", "--porcelain=v1", "--untracked-files=no"],
    "git status",
  );
  if (trackedStatus !== "") {
    throw new Error("Tracked repository changes must be committed first.");
  }
  if (gitOutput(["branch", "--show-current"], "git branch") !== "main") {
    throw new Error("The first release must use main.");
  }
  const revision = gitOutput(["rev-parse", "HEAD"], "git revision");
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    throw new Error("The release revision must be a full Git SHA.");
  }
  const remote = gitOutput(
    ["ls-remote", "--exit-code", "origin", "refs/heads/main"],
    "remote main lookup",
  );
  if (remote.split(/\s+/u)[0] !== revision) {
    throw new Error("Local HEAD must exactly match origin/main.");
  }
  return revision;
};

/** @param {{ sourceRoot: string; artifactDirectory: string; environment: NodeJS.ProcessEnv; version: string }} input */
const packCanary = ({
  artifactDirectory,
  environment,
  sourceRoot,
  version,
}) => {
  prepareNpmPackages({ root: sourceRoot, version });
  PUBLIC_NPM_PACKAGES.forEach(({ directory }) => {
    runInteractive(
      "pnpm",
      ["--dir", directory, "pack", "--pack-destination", artifactDirectory],
      { cwd: sourceRoot, env: environment },
    );
  });
  return verifyNpmTarballs({ directory: artifactDirectory, version });
};

/** @param {string} sourceRoot @param {NodeJS.ProcessEnv} environment @param {string} version */
const buildCanary = (sourceRoot, environment, version) => {
  runInteractive("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: sourceRoot,
    env: environment,
  });
  runInteractive("pnpm", ["check"], { cwd: sourceRoot, env: environment });
  runInteractive(
    "pnpm",
    ["--filter", "@maiaos/node...", "--filter", "@maiaos/cli...", "build"],
    {
      cwd: sourceRoot,
      env: {
        ...environment,
        ["MAIA_NPM_CANARY_VERSION"]: version,
      },
    },
  );
};

/** @param {{ root: string; environment: NodeJS.ProcessEnv; packagePath: string; label: string }} input */
const packedVersion = ({ environment, label, packagePath, root }) =>
  requireSuccess(
    runCaptured(process.execPath, [join(root, packagePath), "--version"], {
      cwd: root,
      env: environment,
    }),
    label,
  );

/** @param {{ root: string; artifactDirectory: string; environment: NodeJS.ProcessEnv; tarballs: ReadonlyArray<ReleaseTarball> }} input */
const installReleaseTarballs = ({
  artifactDirectory,
  environment,
  root,
  tarballs,
}) => {
  writeFileSync(
    join(root, "package.json"),
    `${JSON.stringify({ name: "maia-release-verification", private: true, version: "0.0.0" })}\n`,
    { encoding: "utf8", mode: 0o644 },
  );
  runInteractive(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      ...tarballs.map(({ file }) => join(artifactDirectory, file)),
    ],
    { cwd: root, env: environment },
  );
};

/** @param {string} root @param {NodeJS.ProcessEnv} environment @param {string} version */
const assertPackedVersions = (root, environment, version) => {
  const candidates = [
    {
      label: "packed maia --version",
      packagePath: "node_modules/@maiaos/cli/dist/bin/maia.mjs",
    },
    {
      label: "packed maia-node --version",
      packagePath: "node_modules/@maiaos/node/dist/bin/maia-node.mjs",
    },
  ];
  candidates.forEach(({ label, packagePath }) => {
    assert.equal(
      packedVersion({ environment, label, packagePath, root }),
      version,
    );
  });
};

/** @param {{ artifactDirectory: string; environment: NodeJS.ProcessEnv; tarballs: ReadonlyArray<ReleaseTarball>; version: string }} input */
const verifyCleanInstall = ({
  artifactDirectory,
  environment,
  tarballs,
  version,
}) => {
  const root = mkdtempSync(join(tmpdir(), "maia-npm-canary-install-"));
  try {
    installReleaseTarballs({
      artifactDirectory,
      environment,
      root,
      tarballs,
    });
    assertPackedVersions(root, environment, version);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} artifactDirectory @param {ReadonlyArray<{ file: string; id: string; version: string }>} packed */
const describeTarballs = (artifactDirectory, packed) =>
  Object.freeze(
    packed.map(({ file, id, version }) =>
      Object.freeze({
        file,
        id,
        ...fileDigests(join(artifactDirectory, file)),
        version,
      }),
    ),
  );

/** @param {string} revision */
const canaryArtifactDirectory = (revision) =>
  resolve(
    repositoryRoot,
    ".artifacts",
    "npm-canary-manual",
    manualCanaryVersionFromRevision(revision),
  );

/** @param {string} path @param {boolean} ignoreScripts */
const writeIsolatedNpmConfig = (path, ignoreScripts) => {
  const scriptPolicy = ignoreScripts ? "ignore-scripts=true\n" : "";
  writeFileSync(path, `registry=${npmRegistry}\n${scriptPolicy}`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(path, 0o600);
};

/** @param {string} revision @param {ReadonlyArray<ReleaseTarball>} tarballs @param {string} version */
const makeCanaryManifest = (revision, tarballs, version) =>
  Object.freeze({
    createdAt: new Date().toISOString(),
    nodeVersion: REQUIRED_NODE_VERSION,
    npmRegistry,
    packages: tarballs,
    pnpmVersion: REQUIRED_PNPM_VERSION,
    provenance: false,
    releaseQualified: false,
    revision,
    schemaVersion: "maia.npm-manual-canary/v1alpha1",
    version,
  });

/** @param {{ environment: NodeJS.ProcessEnv; revision: string; sourceRoot: string }} input */
const cloneCanarySource = ({ environment, revision, sourceRoot }) => {
  runInteractive(
    "git",
    [
      "clone",
      "--no-checkout",
      "--no-tags",
      "--shared",
      repositoryRoot,
      sourceRoot,
    ],
    { env: environment },
  );
  runInteractive("git", ["checkout", "--detach", revision], {
    cwd: sourceRoot,
    env: environment,
  });
};

/** @param {{ revision: string; pending: string; temporary: string; version: string }} input */
const assembleCanaryArtifacts = ({ pending, revision, temporary, version }) => {
  const sourceRoot = join(temporary, "source");
  const home = join(temporary, "home");
  mkdirSync(home);
  const userConfig = join(home, ".npmrc");
  writeIsolatedNpmConfig(userConfig, true);
  const environment = makeBuildEnvironment(home, userConfig);
  cloneCanarySource({ environment, revision, sourceRoot });
  buildCanary(sourceRoot, environment, version);
  const packed = packCanary({
    artifactDirectory: pending,
    environment,
    sourceRoot,
    version,
  });
  const tarballs = describeTarballs(pending, packed);
  verifyCleanInstall({
    artifactDirectory: pending,
    environment,
    tarballs,
    version,
  });
  return makeCanaryManifest(revision, tarballs, version);
};

/** @param {string} pending @param {string} finalDirectory @param {Readonly<Record<string, unknown>>} manifest */
const persistCanaryArtifacts = (pending, finalDirectory, manifest) => {
  writeFileSync(
    join(pending, "manual-canary.json"),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o644 },
  );
  renameSync(pending, finalDirectory);
};

/** @param {string} revision */
const createCanaryArtifacts = (revision) => {
  const version = manualCanaryVersionFromRevision(revision);
  const finalDirectory = canaryArtifactDirectory(revision);
  if (existsSync(finalDirectory)) {
    throw new Error(
      `${finalDirectory} already exists; use --reuse-artifacts after reviewing it.`,
    );
  }
  const parent = resolve(repositoryRoot, ".artifacts", "npm-canary-manual");
  mkdirSync(parent, { recursive: true });
  const pending = mkdtempSync(join(parent, ".pending-"));
  const temporary = mkdtempSync(join(tmpdir(), "maia-npm-manual-canary-"));
  try {
    const manifest = assembleCanaryArtifacts({
      pending,
      revision,
      temporary,
      version,
    });
    persistCanaryArtifacts(pending, finalDirectory, manifest);
    return Object.freeze({ directory: finalDirectory, manifest });
  } finally {
    rmSync(pending, { force: true, recursive: true });
    rmSync(temporary, { force: true, recursive: true });
  }
};

/** @param {string} directory @param {string} revision */
const readReusableManifest = (directory, revision) => {
  if (!existsSync(directory)) {
    throw new Error(`Missing regular artifact directory: ${directory}`);
  }
  const directoryStatus = lstatSync(directory);
  if (directoryStatus.isSymbolicLink() || !directoryStatus.isDirectory()) {
    throw new Error(`Missing regular artifact directory: ${directory}`);
  }
  const manifestPath = join(directory, "manual-canary.json");
  if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink()) {
    throw new Error(`Missing regular release manifest: ${manifestPath}`);
  }
  const manifest = requireObject(
    parseJson(readFileSync(manifestPath, "utf8"), manifestPath),
    manifestPath,
  );
  if (
    manifest.version !== manualCanaryVersionFromRevision(revision) ||
    manifest.revision !== revision ||
    manifest.provenance !== false ||
    manifest.releaseQualified !== false ||
    !Array.isArray(manifest.packages)
  ) {
    throw new Error("The reusable canary manifest has the wrong identity.");
  }
  return manifest;
};

/** @param {string} directory @param {ReadonlyArray<ReleaseTarball>} tarballs @param {string} version */
const verifyReusableInstall = (directory, tarballs, version) => {
  const temporary = mkdtempSync(join(tmpdir(), "maia-npm-canary-reuse-"));
  try {
    const home = join(temporary, "home");
    mkdirSync(home);
    const userConfig = join(home, ".npmrc");
    writeIsolatedNpmConfig(userConfig, true);
    verifyCleanInstall({
      artifactDirectory: directory,
      environment: makeBuildEnvironment(home, userConfig),
      tarballs,
      version,
    });
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
};

/** @param {string} revision */
const reuseCanaryArtifacts = (revision) => {
  const directory = canaryArtifactDirectory(revision);
  const manifest = readReusableManifest(directory, revision);
  const version = manualCanaryVersionFromRevision(revision);
  const verified = verifyNpmTarballs({ directory, version });
  const tarballs = describeTarballs(directory, verified);
  assert.deepEqual(manifest.packages, tarballs);
  verifyReusableInstall(directory, tarballs, version);
  return Object.freeze({ directory, manifest });
};

/** @param {unknown} value */
export const extractMfaMode = (value) => {
  if (typeof value === "string") return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  return ["tfa", "two-factor auth", "twoFactorAuth"]
    .map((key) => {
      const candidate = record[key];
      if (typeof candidate === "string") return candidate;
      if (
        typeof candidate !== "object" ||
        candidate === null ||
        Array.isArray(candidate)
      ) {
        return;
      }
      const mode = /** @type {Record<string, unknown>} */ (candidate).mode;
      return typeof mode === "string" ? mode : undefined;
    })
    .find((candidate) => candidate !== undefined);
};

/** @param {unknown} value @param {string} username @returns {string | undefined} */
export const extractOrgRole = (value, username) => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const entries = /** @type {ReadonlyArray<unknown>} */ (value);
    const member = entries.find((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return false;
      }
      const record = /** @type {Record<string, unknown>} */ (entry);
      return record.username === username || record.name === username;
    });
    if (member === undefined) return;
    const role = /** @type {Record<string, unknown>} */ (member).role;
    return typeof role === "string" ? role : undefined;
  }
  if (typeof value !== "object" || value === null) return;
  const role = /** @type {Record<string, unknown>} */ (value)[username];
  return typeof role === "string" ? role : undefined;
};

/** @param {string} username @param {NodeJS.ProcessEnv} environment */
const assertNpmScopeMembership = (username, environment) => {
  if (username === npmScope.slice(1)) return;
  const membership = runCaptured(
    "npm",
    [
      "org",
      "ls",
      npmScope.slice(1),
      username,
      "--json",
      `--registry=${npmRegistry}`,
    ],
    { env: environment },
  );
  const value = parseJson(
    requireSuccess(membership, `${npmScope} membership check`),
    `${npmScope} membership check`,
  );
  const role = extractOrgRole(value, username);
  if (role === undefined || !allowedOrgRoles.has(role)) {
    throw new Error(`${username} has no recognized ${npmScope} role.`);
  }
};

/** @param {NodeJS.ProcessEnv} environment */
const assertNpmMfa = (environment) => {
  const profile = requireSuccess(
    runCaptured(
      "npm",
      ["profile", "get", "tfa", "--json", `--registry=${npmRegistry}`],
      { env: environment },
    ),
    "npm MFA profile check",
  );
  const mode = extractMfaMode(parseJson(profile, "npm MFA profile check"));
  if (mode === undefined || !allowedMfaModes.has(mode)) {
    throw new Error(
      "The npm account must enable auth-and-writes two-factor authentication.",
    );
  }
};

/** @param {string} username @param {NodeJS.ProcessEnv} environment */
const assertNpmIdentity = (username, environment) => {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/u.test(username)) {
    throw new Error("npm returned an invalid authenticated username.");
  }
  assertNpmScopeMembership(username, environment);
  assertNpmMfa(environment);
};

/** @param {string} id @param {string} version @param {NodeJS.ProcessEnv} environment */
const registryIntegrity = (id, version, environment) => {
  const result = runCaptured(
    "npm",
    [
      "view",
      `${id}@${version}`,
      "dist.integrity",
      "--json",
      `--registry=${npmRegistry}`,
    ],
    { env: environment },
  );
  if (isRegistryNotFound(result)) return;
  const value = parseJson(
    requireSuccess(result, `Registry integrity check for ${id}`),
    `Registry integrity check for ${id}`,
  );
  if (typeof value !== "string" || !value.startsWith("sha512-")) {
    throw new Error(`${id} returned an invalid registry integrity.`);
  }
  return value;
};

/** @param {() => string | undefined} readIntegrity @returns {RegistryIntegrityObservation} */
const observeRegistryIntegrity = (readIntegrity) => {
  try {
    return Object.freeze({ state: "observed", value: readIntegrity() });
  } catch (error) {
    return Object.freeze({ error, state: "failed" });
  }
};

/** @param {string} id @param {RegistryIntegrityObservation} observation */
const publicationIntegrityError = (id, observation) =>
  new Error(`${id} publication integrity remained unverifiable.`, {
    ...(observation.state === "failed" ? { cause: observation.error } : {}),
  });

/** @param {{ attempt: number; attempts: number; id: string; reason: string }} input */
const printRegistryRetry = ({ attempt, attempts, id, reason }) => {
  console.log(
    `${id} registry integrity ${reason}; retrying ${String(attempt)}/${String(attempts - 1)}.`,
  );
};

/**
 * @param {{ attempt?: number; attempts?: number; delayMilliseconds?: number; id: string; readIntegrity: () => string | undefined; wait?: (milliseconds: number) => Promise<unknown> }} input
 * @returns {Promise<string | undefined>}
 */
export const readRegistryIntegrityWithRetry = async ({
  attempt = 1,
  attempts = registryReadAttempts,
  delayMilliseconds = registryPropagationDelayMilliseconds,
  id,
  readIntegrity,
  wait = delay,
}) => {
  const observation = observeRegistryIntegrity(readIntegrity);
  if (observation.state === "observed") return observation.value;
  if (attempt >= attempts) {
    throw new Error(`${id} registry integrity check repeatedly failed.`, {
      cause: observation.error,
    });
  }
  printRegistryRetry({ attempt, attempts, id, reason: "check failed" });
  await wait(delayMilliseconds);
  return readRegistryIntegrityWithRetry({
    attempt: attempt + 1,
    attempts,
    delayMilliseconds,
    id,
    readIntegrity,
    wait,
  });
};

/**
 * @param {{ attempt?: number; attempts?: number; delayMilliseconds?: number; expected: string; id: string; readIntegrity: () => string | undefined; wait?: (milliseconds: number) => Promise<unknown> }} input
 * @returns {Promise<string>}
 */
export const waitForPublicationIntegrity = async ({
  attempt = 1,
  attempts = registryPropagationAttempts,
  delayMilliseconds = registryPropagationDelayMilliseconds,
  expected,
  id,
  readIntegrity,
  wait = delay,
}) => {
  const observation = observeRegistryIntegrity(readIntegrity);
  if (observation.state === "observed" && observation.value === expected)
    return expected;
  if (observation.state === "observed" && observation.value !== undefined)
    throw new Error(`${id} was published with different bytes.`);
  if (attempt >= attempts) throw publicationIntegrityError(id, observation);
  const reason =
    observation.state === "failed" ? "check failed" : "is unavailable";
  printRegistryRetry({ attempt, attempts, id, reason });
  await wait(delayMilliseconds);
  return waitForPublicationIntegrity({
    attempt: attempt + 1,
    attempts,
    delayMilliseconds,
    expected,
    id,
    readIntegrity,
    wait,
  });
};

/**
 * @param {ReadonlyArray<ReleaseTarball>} tarballs
 * @param {Readonly<Record<string, string | undefined>>} registryIntegrities
 * @returns {ReadonlyArray<PublicationPlanEntry>}
 */
export const makePublicationPlan = (tarballs, registryIntegrities) =>
  Object.freeze(
    tarballs.map(({ id, integrity, version }) => {
      const published = registryIntegrities[id];
      if (published !== undefined && published !== integrity) {
        throw new Error(`${id}@${version} already has different bytes.`);
      }
      return Object.freeze({
        id,
        state: published === undefined ? "publish" : "already-published-exact",
        version,
      });
    }),
  );

/** @param {string} answer @param {string} version */
export const assertCanaryConfirmation = (answer, version) => {
  if (answer !== manualCanaryConfirmation(version)) {
    throw new Error(
      "Release confirmation did not match; nothing was published.",
    );
  }
};

/** @param {NodeJS.ProcessEnv} environment @param {ReadonlyArray<ReleaseTarball>} tarballs */
const planPublication = async (environment, tarballs) => {
  const entries = await Promise.all(
    tarballs.map(async ({ id, version }) => [
      id,
      await readRegistryIntegrityWithRetry({
        id,
        readIntegrity: () => registryIntegrity(id, version, environment),
      }),
    ]),
  );
  const integrities = /** @type {Record<string, string | undefined>} */ (
    Object.fromEntries(entries)
  );
  return makePublicationPlan(tarballs, integrities);
};

/** @param {string} path @param {NodeJS.ProcessEnv} environment */
const publishPackageTarball = (path, environment) => {
  runInteractive(
    "npm",
    [
      "publish",
      path,
      "--access=public",
      "--ignore-scripts",
      `--registry=${npmRegistry}`,
      "--tag=canary",
    ],
    { env: environment },
  );
};

/**
 * @param {{ id: string; publish: () => void; verify: () => Promise<string> }} input
 * @returns {Promise<"published" | "recovered-exact">}
 */
export const publishWithIntegrityRecovery = async ({ id, publish, verify }) => {
  try {
    publish();
  } catch (publishError) {
    try {
      await verify();
      return "recovered-exact";
    } catch (verificationError) {
      throw new AggregateError(
        [publishError, verificationError],
        `${id} publish failed and exact registry bytes were not recovered.`,
      );
    }
  }
  await verify();
  return "published";
};

/** @param {{ artifactDirectory: string; environment: NodeJS.ProcessEnv; item: PublicationPlanEntry; tarballs: ReadonlyArray<ReleaseTarball> }} input */
const publishTarball = async ({
  artifactDirectory,
  environment,
  item,
  tarballs,
}) => {
  if (item.state === "already-published-exact") {
    console.log(`Skipping exact existing ${item.id}@${item.version}.`);
    return;
  }
  const tarball = tarballs.find(({ id }) => id === item.id);
  if (tarball === undefined) throw new Error(`Missing tarball for ${item.id}.`);
  const state = await publishWithIntegrityRecovery({
    id: item.id,
    publish: () => {
      publishPackageTarball(join(artifactDirectory, tarball.file), environment);
    },
    verify: () =>
      waitForPublicationIntegrity({
        expected: tarball.integrity,
        id: item.id,
        readIntegrity: () =>
          registryIntegrity(item.id, item.version, environment),
      }),
  });
  console.log(`${item.id}@${item.version}: ${state}.`);
  return item.id;
};

/** @param {{ artifactDirectory: string; environment: NodeJS.ProcessEnv; tarballs: ReadonlyArray<ReleaseTarball>; plan: ReadonlyArray<PublicationPlanEntry> }} input */
const publishTarballs = async (input) =>
  Object.freeze(
    await input.plan.reduce(
      async (publishedIds, item) => {
        const published = await publishedIds;
        const id = await publishTarball({ ...input, item });
        return id === undefined ? published : [...published, id];
      },
      Promise.resolve(/** @type {string[]} */ ([])),
    ),
  );

const verifyPublicPackageNames = () => {
  const root = mkdtempSync(join(tmpdir(), "maia-npm-public-"));
  try {
    const userConfig = join(root, ".npmrc");
    writeIsolatedNpmConfig(userConfig, false);
    printPackageNames(
      inspectPackageNames(makeBuildEnvironment(root, userConfig)),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} revision @param {boolean} reuseArtifacts */
const selectCanaryArtifacts = (revision, reuseArtifacts) => {
  const artifacts = reuseArtifacts
    ? reuseCanaryArtifacts(revision)
    : createCanaryArtifacts(revision);
  const manifest = requireObject(artifacts.manifest, "release manifest");
  if (
    !Array.isArray(manifest.packages) ||
    typeof manifest.version !== "string"
  ) {
    throw new TypeError("The canary manifest has no package list or version.");
  }
  return Object.freeze({
    ...artifacts,
    tarballs: /** @type {ReadonlyArray<ReleaseTarball>} */ (manifest.packages),
    version: manifest.version,
  });
};

/** @param {{ directory: string; tarballs: ReadonlyArray<ReleaseTarball> }} artifacts */
const printArtifactSummary = (artifacts) => {
  console.log(`Verified exact artifacts in ${artifacts.directory}`);
  artifacts.tarballs.forEach(({ bytes, file, sha256: digest }) => {
    console.log(`  ${file}: ${String(bytes)} bytes sha256:${digest}`);
  });
  console.warn(
    "This local MFA canary has no npm registry provenance and remains releaseQualified:false.",
  );
};

/** @param {NodeJS.ProcessEnv} environment */
const openNpmLogin = (environment) => {
  runInteractive(
    "npm",
    [
      "login",
      "--auth-type=web",
      `--registry=${npmRegistry}`,
      `--scope=${npmScope}`,
    ],
    { env: environment, timeout: 10 * 60 * 1000 },
  );
};

/** @param {NodeJS.ProcessEnv} environment */
const verifyNpmLogin = (environment) => {
  const username = requireSuccess(
    runCaptured("npm", ["whoami", `--registry=${npmRegistry}`], {
      env: environment,
    }),
    "npm whoami",
  );
  assertNpmIdentity(username, environment);
  return username;
};

/** @param {string} version */
const requestCanaryConfirmation = async (version) => {
  const confirmation = manualCanaryConfirmation(version);
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await reader.question(
      `Type exactly "${confirmation}" to publish the canary: `,
    );
    assertCanaryConfirmation(answer, version);
  } finally {
    reader.close();
  }
};

/** @param {{ artifacts: { directory: string; tarballs: ReadonlyArray<ReleaseTarball>; version: string }; environment: NodeJS.ProcessEnv; revision: string; username: string }} input */
const publishAuthenticatedCanary = async ({
  artifacts,
  environment,
  revision,
  username,
}) => {
  const plan = await planPublication(environment, artifacts.tarballs);
  console.log(`Authenticated npm identity: ${username}`);
  plan.forEach(({ id, state }) => {
    console.log(`  ${id}: ${state}`);
  });
  await requestCanaryConfirmation(artifacts.version);
  const published = await publishTarballs({
    artifactDirectory: artifacts.directory,
    environment,
    plan,
    tarballs: artifacts.tarballs,
  });
  console.log(
    JSON.stringify({
      artifactDirectory: artifacts.directory,
      packageNames: MANUAL_CANARY_PACKAGE_NAMES,
      provenance: false,
      published,
      releaseQualified: false,
      revision,
      version: artifacts.version,
    }),
  );
};

/** @param {unknown} value @param {string} message */
const toError = (value, message) =>
  value instanceof Error ? value : new Error(message);

/** @param {NodeJS.ProcessEnv} environment */
const logoutNpm = (environment) => {
  try {
    runInteractive("npm", ["logout", `--registry=${npmRegistry}`], {
      env: environment,
      timeout: 60_000,
    });
  } catch (error) {
    return toError(error, "Unknown npm logout failure.");
  }
};

/** @param {{ artifacts: { directory: string; tarballs: ReadonlyArray<ReleaseTarball>; version: string }; revision: string }} input */
const runAuthenticationSession = async ({ artifacts, revision }) => {
  const root = mkdtempSync(join(tmpdir(), "maia-npm-auth-"));
  const userConfig = join(root, ".npmrc");
  writeIsolatedNpmConfig(userConfig, false);
  const environment = makeAuthenticationEnvironment(userConfig);
  let authenticated = false;
  let operationError;
  try {
    openNpmLogin(environment);
    authenticated = true;
    const username = verifyNpmLogin(environment);
    await publishAuthenticatedCanary({
      artifacts,
      environment,
      revision,
      username,
    });
  } catch (error) {
    operationError = toError(error, "Unknown npm canary failure.");
  }
  const logoutError = authenticated ? logoutNpm(environment) : undefined;
  rmSync(root, { force: true, recursive: true });
  if (operationError !== undefined) throw operationError;
  if (logoutError !== undefined) {
    throw new Error(
      "Packages may be published, but npm credential revocation failed; inspect the npm access-token page immediately.",
      { cause: logoutError },
    );
  }
};

/** @param {boolean} reuseArtifacts */
const runPublish = async (reuseArtifacts) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Manual npm publication requires an interactive terminal.");
  }
  assertToolchain();
  const revision = assertGitIdentity();
  verifyPublicPackageNames();
  const artifacts = selectCanaryArtifacts(revision, reuseArtifacts);
  printArtifactSummary(artifacts);
  await runAuthenticationSession({ artifacts, revision });
};

const runNames = () => {
  assertToolchain();
  verifyPublicPackageNames();
};

const runCli = async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      ["reuse-artifacts"]: { default: false, type: "boolean" },
    },
  });
  if (positionals.length !== 1) {
    throw new Error("Expected verify-names or publish.");
  }
  if (positionals[0] === "verify-names") {
    if (values["reuse-artifacts"]) {
      throw new Error("verify-names does not accept --reuse-artifacts.");
    }
    runNames();
    return;
  }
  if (positionals[0] === "publish") {
    await runPublish(values["reuse-artifacts"]);
    return;
  }
  throw new Error("Expected verify-names or publish.");
};

if (isDirectRun(import.meta.url)) await runCli();
