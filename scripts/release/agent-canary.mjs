import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { parse as parseYaml } from "yaml";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  assertPublicMarkdown,
  inspectNpmTarball,
  REQUIRED_NODE_VERSION,
} from "./canary-packages.mjs";
import {
  readRegistryIntegrityWithRetry,
  scrubReleaseEnvironment,
} from "./manual-npm-canary.mjs";

export const AGENT_CANARY_PACKAGE = "@maiaos/agent";
export const AGENT_CANARY_TAG = "canary";
export const AGENT_CANARY_REGISTRY = "https://registry.npmjs.org/";

const agentDirectory = "packages/agent";
const artifactManifestName = "agent-canary.json";
const attemptMarkerName = "agent-canary-publish-attempt.json";
const artifactSchema = "maia.agent-canary/v1alpha1";
const attemptSchema = "maia.agent-canary-publish-attempt/v1alpha1";
const planSchema = "maia.agent-canary-plan/v1alpha1";
const commandTimeoutMilliseconds = 10 * 60 * 1000;
const commandOutputBytes = 1024 * 1024;
const registryAttempts = 5;
const propagationAttempts = 61;
const propagationDelayMilliseconds = 5000;
const maximumArtifactBytes = 256 * 1024 * 1024;
const maximumTextBytes = 32 * 1024 * 1024;
const canaryVersionPattern =
  /^\d+\.\d+\.\d+-canary\.[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/u;
const integrityPattern = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;
const allowedDistributionSuffixes = Object.freeze([
  ".d.ts",
  ".d.ts.map",
  ".js",
  ".js.map",
  ".json",
]);
const lifecycleScripts = new Set([
  "dependencies",
  "install",
  "postdependencies",
  "postinstall",
  "postpack",
  "postprepare",
  "postpublish",
  "predependencies",
  "preinstall",
  "prepack",
  "prepare",
  "preprepare",
  "prepublish",
  "prepublishOnly",
  "publish",
]);
const platformModules = new Set([
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
]);
/** @type {Readonly<Record<string, string | Readonly<Record<string, string>>>>} */
const expectedExports = Object.freeze(
  Object.fromEntries([
    [
      ".",
      Object.freeze({
        import: "./dist/index.js",
        types: "./dist/index.d.ts",
      }),
    ],
    ["./managed-worker", "./dist/managed-worker/main.js"],
    [
      "./managed-worker/protocol",
      Object.freeze({
        import: "./dist/managed-worker/protocol.js",
        types: "./dist/managed-worker/protocol.d.ts",
      }),
    ],
  ]),
);
/** @type {Readonly<Record<string, string>>} */
const expectedBin = Object.freeze(
  Object.fromEntries([["maia-agent-worker", "./dist/managed-worker/main.js"]]),
);
const runtimeDependencies = Object.freeze([
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "effect",
  "typebox",
]);
const sensitiveContentPatterns = Object.freeze([
  /\bnpm_[A-Za-z0-9]{20,}\b/u,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/u,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/u,
  /_authToken\s*=/u,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/u,
  /(?:\/Users\/[^/\r\n]+|\/home\/[^/\r\n]+|[A-Za-z]:\\Users\\[^\\\r\n]+)/u,
]);

/** @typedef {Record<string, unknown>} JsonObject */
/** @typedef {Readonly<{ status: number | null; stderr: string; stdout: string }>} CommandResult */
/** @typedef {Readonly<{ integrity: string | undefined; canaryTag: string | undefined; latestTag: string | undefined }>} RegistrySnapshot */
/** @typedef {Readonly<{ bytes: number; file: string; integrity: string; sha256: string; entrySha256: string; packageClosureSha256: string; archive: Readonly<{ entryCount: number; inventorySha256: string }> }>} AgentArtifact */
/** @typedef {Readonly<{ action: string; artifact: Readonly<{ entrySha256: string; file: string; integrity: string; packageClosureSha256: string; sha256: string }>; observed: Readonly<{ canaryTag: string; integrity: string; latestTag: string }>; operation: string; package: string; provenance: boolean; releaseQualified: boolean; schemaVersion: string; tag: string; version: string }>} PublicationPlan */
/** @typedef {Readonly<{ artifact: AgentArtifact; attempted: boolean; directory: string; version: string }>} AgentArtifacts */
/** @typedef {(command: string, arguments_: ReadonlyArray<string>, options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; stdio?: "inherit" }) => CommandResult} CommandRunner */

/** @param {unknown} value @param {string} label @returns {JsonObject} */
const requireObject = (value, label) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return /** @type {JsonObject} */ (value);
};

/** @param {unknown} value @param {string} label */
const requireString = (value, label) => {
  if (typeof value !== "string" || value === "") {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
  return value;
};

/** @param {string} value @param {string} label */
const parseJson = (value, label) => {
  try {
    return /** @type {unknown} */ (JSON.parse(value));
  } catch (error) {
    throw new TypeError(`${label} must contain JSON.`, { cause: error });
  }
};

/** @param {string} value @param {string} label */
const parseYamlObject = (value, label) => {
  const parsed = /** @type {unknown} */ (parseYaml(value));
  return requireObject(parsed, label);
};

/** @param {string} version */
export const assertAgentCanaryVersion = (version) => {
  if (!canaryVersionPattern.test(version)) {
    throw new TypeError(
      "The agent release version must be an explicit prerelease containing -canary.",
    );
  }
  return version;
};

/** @param {string} dependency @param {{ dependencies: JsonObject; catalog: JsonObject; lockCatalog: JsonObject; importerDependencies: JsonObject }} input @returns {readonly [string, string]} */
const resolveCatalogDependency = (dependency, input) => {
  if (input.dependencies[dependency] !== "catalog:") {
    throw new TypeError(`${dependency} must use the default catalog.`);
  }
  const catalogVersion = requireString(
    input.catalog[dependency],
    `${dependency} workspace catalog version`,
  );
  const locked = requireObject(
    input.lockCatalog[dependency],
    `${dependency} locked catalog`,
  );
  const imported = requireObject(
    input.importerDependencies[dependency],
    `${dependency} lock importer entry`,
  );
  const importedVersion = requireString(
    imported.version,
    `${dependency} importer version`,
  ).split("(", 1)[0];
  if (
    locked.specifier !== catalogVersion ||
    imported.specifier !== "catalog:" ||
    locked.version !== catalogVersion ||
    importedVersion !== catalogVersion
  ) {
    throw new TypeError(`${dependency} catalog and lock versions disagree.`);
  }
  return [dependency, catalogVersion];
};

/** @param {JsonObject} sourceManifest */
const agentRuntimeDependencies = (sourceManifest) => {
  const dependencies = requireObject(
    sourceManifest.dependencies,
    "agent dependencies",
  );
  if (
    !isDeepStrictEqual(
      Object.keys(dependencies).toSorted(),
      runtimeDependencies,
    )
  ) {
    throw new TypeError("The agent runtime dependency set changed.");
  }
  return dependencies;
};

/** @param {{ sourceManifest: JsonObject; workspace: JsonObject; lockfile: JsonObject }} input */
const agentCatalogContext = (input) => {
  const dependencies = agentRuntimeDependencies(input.sourceManifest);
  const catalogs = requireObject(input.lockfile.catalogs, "lockfile catalogs");
  const importers = requireObject(
    input.lockfile.importers,
    "lockfile importers",
  );
  const importer = requireObject(
    importers[agentDirectory],
    "agent lock importer",
  );
  return {
    catalog: requireObject(input.workspace.catalog, "workspace catalog"),
    dependencies,
    importerDependencies: requireObject(
      importer.dependencies,
      "agent lock dependencies",
    ),
    lockCatalog: requireObject(catalogs.default, "default lock catalog"),
  };
};

/** @param {{ sourceManifest: JsonObject; workspace: JsonObject; lockfile: JsonObject }} input */
export const resolveAgentCatalogDependencies = (input) => {
  const context = agentCatalogContext(input);
  return Object.freeze(
    Object.fromEntries(
      runtimeDependencies.map((dependency) =>
        resolveCatalogDependency(dependency, context),
      ),
    ),
  );
};

/** @param {string} version @param {Readonly<Record<string, string>>} dependencies */
export const makeAgentReleaseManifest = (version, dependencies) => ({
  bin: expectedBin,
  dependencies,
  engines: { node: REQUIRED_NODE_VERSION },
  exports: expectedExports,
  files: ["dist", "README.md"],
  name: AGENT_CANARY_PACKAGE,
  publishConfig: { access: "public" },
  sideEffects: false,
  type: "module",
  version: assertAgentCanaryVersion(version),
});

/** @param {JsonObject} manifest @param {string} label */
const assertNoLifecycleScripts = (manifest, label) => {
  const scripts =
    manifest.scripts === undefined
      ? {}
      : requireObject(manifest.scripts, `${label} scripts`);
  Object.keys(scripts).forEach((name) => {
    if (lifecycleScripts.has(name)) {
      throw new TypeError(`${label} contains lifecycle script ${name}.`);
    }
  });
};

/** @param {JsonObject} sourceManifest */
const assertAgentSourceManifest = (sourceManifest) => {
  if (
    sourceManifest.name !== AGENT_CANARY_PACKAGE ||
    sourceManifest.version !== "0.0.0" ||
    sourceManifest.type !== "module" ||
    sourceManifest.sideEffects !== false ||
    !isDeepStrictEqual(sourceManifest.exports, expectedExports) ||
    !isDeepStrictEqual(sourceManifest.bin, expectedBin) ||
    !isDeepStrictEqual(sourceManifest.files, ["dist", "README.md"]) ||
    !isDeepStrictEqual(sourceManifest.publishConfig, { access: "public" }) ||
    !isDeepStrictEqual(sourceManifest.engines, { node: REQUIRED_NODE_VERSION })
  ) {
    throw new TypeError("The agent source manifest contract changed.");
  }
  assertNoLifecycleScripts(sourceManifest, AGENT_CANARY_PACKAGE);
};

/** @param {string} path */
const readBoundedJson = (path) => {
  const status = lstatSync(path);
  if (
    status.isSymbolicLink() ||
    !status.isFile() ||
    status.size <= 0 ||
    status.size > maximumTextBytes
  ) {
    throw new TypeError(`${path} must be a bounded regular JSON file.`);
  }
  return requireObject(parseJson(readFileSync(path, "utf8"), path), path);
};

/** @param {string} path */
const readRepositoryInputs = (path) => {
  const sourceManifest = readBoundedJson(
    join(path, agentDirectory, "package.json"),
  );
  assertAgentSourceManifest(sourceManifest);
  const workspacePath = join(path, "pnpm-workspace.yaml");
  const lockfilePath = join(path, "pnpm-lock.yaml");
  const workspace = parseYamlObject(
    readFileSync(workspacePath, "utf8"),
    workspacePath,
  );
  const lockfile = parseYamlObject(
    readFileSync(lockfilePath, "utf8"),
    lockfilePath,
  );
  const dependencies = resolveAgentCatalogDependencies({
    lockfile,
    sourceManifest,
    workspace,
  });
  return Object.freeze({ dependencies, sourceManifest });
};

/** @param {string} path @param {string} label */
const assertSafeRelativePath = (path, label) => {
  const components = path.split("/");
  if (
    path === "" ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    components.some(
      (component) =>
        component === "" || component === "." || component === "..",
    )
  ) {
    throw new TypeError(`${label} contains unsafe path ${path}.`);
  }
};

/** @param {string} path */
const isAllowedDistributionPath = (path) => {
  if (!path.startsWith("package/dist/")) return false;
  const relativePath = path.slice("package/dist/".length);
  assertSafeRelativePath(relativePath, "agent tarball");
  return allowedDistributionSuffixes.some((suffix) =>
    relativePath.endsWith(suffix),
  );
};

/** @param {string} content @param {string} label */
const assertNoCredentialRisk = (content, label) => {
  if (sensitiveContentPatterns.some((pattern) => pattern.test(content))) {
    throw new Error(`${label} contains credential or private-path risk.`);
  }
};

/** @param {ReadonlyArray<Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} entries */
const archiveEntriesByPath = (entries) => {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  entries.forEach((entry) => {
    const allowed =
      entry.path === "package/package.json" ||
      entry.path === "package/README.md" ||
      entry.path === "package" ||
      entry.path === "package/dist" ||
      isAllowedDistributionPath(entry.path);
    if (!allowed) {
      throw new TypeError(
        `Agent tarball contains unexpected path ${entry.path}.`,
      );
    }
    if (
      (entry.path === "package" || entry.path === "package/dist") &&
      entry.type !== "directory"
    ) {
      throw new TypeError(`Agent tarball has invalid directory ${entry.path}.`);
    }
    if (
      entry.path !== "package" &&
      entry.path !== "package/dist" &&
      (entry.type !== "file" || entry.body === undefined)
    ) {
      throw new TypeError(`Agent tarball has non-regular file ${entry.path}.`);
    }
  });
  return byPath;
};

/** @param {ReadonlyMap<string, Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} byPath @param {string} target @param {boolean} executable */
const requirePackedTarget = (byPath, target, executable) => {
  if (!target.startsWith("./")) {
    throw new TypeError(`Agent manifest has unsafe target ${target}.`);
  }
  const path = `package/${target.slice(2)}`;
  const entry = byPath.get(path);
  if (entry?.type !== "file" || entry.body === undefined) {
    throw new TypeError(`Agent tarball is missing required file ${path}.`);
  }
  if (executable && entry.mode !== 0o755) {
    throw new TypeError(`Agent tarball executable ${path} is not mode 755.`);
  }
  return entry;
};

/** @param {string} path @param {string} label */
const assertSafeMetadataPath = (path, label) => {
  if (
    path === "" ||
    isAbsolute(path) ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes("//") ||
    path.split("/").some((component) => component === "" || component === ".")
  ) {
    throw new TypeError(`${label} contains unsafe path ${path}.`);
  }
};

/** @param {unknown} value */
const assertWorkerImport = (value) => {
  const entry = requireObject(value, "managed worker import");
  if (
    typeof entry.external !== "boolean" ||
    typeof entry.path !== "string" ||
    (entry.external && !platformModules.has(entry.path))
  ) {
    throw new TypeError("The managed worker bundle has a non-platform import.");
  }
};

/** @param {JsonObject} output @param {number} workerBytes */
const assertWorkerOutput = (output, workerBytes) => {
  const entryPoint = requireString(
    output.entryPoint,
    "managed worker entry point",
  );
  assertSafeMetadataPath(entryPoint, "managed worker entry point");
  if (
    !entryPoint.endsWith("src/managed-worker/main.ts") ||
    output.bytes !== workerBytes ||
    !Array.isArray(output.imports)
  ) {
    throw new TypeError("The managed worker output does not match its bundle.");
  }
  output.imports.forEach(assertWorkerImport);
};

/** @param {JsonObject} metafile @param {number} workerBytes */
export const assertManagedWorkerBundleClosure = (metafile, workerBytes) => {
  const inputs = requireObject(
    metafile.inputs,
    "managed worker metafile inputs",
  );
  const outputs = requireObject(
    metafile.outputs,
    "managed worker metafile outputs",
  );
  if (Object.keys(inputs).length === 0 || Object.keys(outputs).length !== 1) {
    throw new TypeError(
      "The managed worker metafile has an invalid bundle graph.",
    );
  }
  Object.keys(inputs).forEach((path) => {
    assertSafeMetadataPath(path, "worker input");
  });
  assertWorkerOutput(
    requireObject(Object.values(outputs)[0], "managed worker output"),
    workerBytes,
  );
};

/** @param {Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>} entry */
const assertSourceMap = (entry) => {
  if (!entry.path.endsWith(".map")) return;
  const sourceMap = requireObject(
    parseJson(entry.body?.toString("utf8") ?? "", entry.path),
    entry.path,
  );
  if (
    sourceMap.sourcesContent !== undefined ||
    !Array.isArray(sourceMap.sources)
  ) {
    throw new TypeError(
      `${entry.path} contains source code or invalid sources.`,
    );
  }
  sourceMap.sources.forEach((source) => {
    const path = requireString(source, `${entry.path} source`);
    if (isAbsolute(path) || path.includes("\\") || path.includes("\0")) {
      throw new TypeError(`${entry.path} contains an unsafe source reference.`);
    }
  });
};

/** @param {Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>} entry */
const assertPackedFileContent = (entry) => {
  if (entry.type !== "file" || entry.body === undefined) return;
  if (entry.size > maximumTextBytes) {
    throw new RangeError(`Agent tarball file is too large: ${entry.path}.`);
  }
  assertNoCredentialRisk(entry.body.toString("utf8"), entry.path);
  assertSourceMap(entry);
};

/** @param {ReadonlyMap<string, Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} byPath */
const assertAgentTargets = (byPath) => {
  const targets = [
    ...Object.values(expectedExports).flatMap((value) =>
      typeof value === "string" ? [value] : Object.values(value),
    ),
    ...Object.values(expectedBin),
  ];
  const executable = new Set(
    /** @type {ReadonlyArray<string>} */ (Object.values(expectedBin)),
  );
  targets.forEach((target) => {
    requirePackedTarget(byPath, target, executable.has(target));
  });
};

/** @param {Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>} entry */
const closureEntry = (entry) => ({
  byteCount: entry.size,
  executable: (entry.mode & 0o111) !== 0,
  relativePath: entry.path.slice("package/".length),
  sha256: createHash("sha256")
    .update(entry.body ?? Buffer.alloc(0))
    .digest("hex"),
});

/** @param {ReadonlyArray<Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} entries */
const packageClosureSha256 = (entries) => {
  const closure = entries
    .filter(
      ({ path, type }) =>
        type === "file" &&
        (path === "package/package.json" ||
          path === "package/README.md" ||
          path.startsWith("package/dist/")),
    )
    .map(closureEntry)
    .toSorted((left, right) =>
      left.relativePath.localeCompare(right.relativePath),
    );
  return createHash("sha256").update(JSON.stringify(closure)).digest("hex");
};

/** @param {ReadonlyMap<string, Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} byPath */
const inspectWorkerClosure = (byPath) => {
  const worker = requirePackedTarget(
    byPath,
    "./dist/managed-worker/main.js",
    true,
  );
  const metafile = requirePackedTarget(
    byPath,
    "./dist/managed-worker/main.meta.json",
    false,
  );
  const parsed = parseJson(
    metafile.body?.toString("utf8") ?? "",
    metafile.path,
  );
  assertManagedWorkerBundleClosure(
    requireObject(parsed, metafile.path),
    worker.size,
  );
  return createHash("sha256")
    .update(worker.body ?? Buffer.alloc(0))
    .digest("hex");
};

/** @param {ReadonlyArray<Readonly<{ body?: Buffer; mode: number; path: string; size: number; type: string }>>} entries */
const inspectAgentArchiveEntries = (entries) => {
  const byPath = archiveEntriesByPath(entries);
  const readme = requirePackedTarget(byPath, "./README.md", false);
  requirePackedTarget(byPath, "./package.json", false);
  assertPublicMarkdown(
    readme.body?.toString("utf8") ?? "",
    "agent package README",
  );
  assertAgentTargets(byPath);
  entries.forEach(assertPackedFileContent);
  return Object.freeze({
    entrySha256: inspectWorkerClosure(byPath),
    packageClosureSha256: packageClosureSha256(entries),
  });
};

/** @param {{ tarballPath: string; version: string; dependencies: Readonly<Record<string, string>> }} input */
export const inspectAgentCanaryTarball = ({
  dependencies,
  tarballPath,
  version,
}) => {
  assertAgentCanaryVersion(version);
  const inspected = inspectNpmTarball(tarballPath);
  const expectedManifest = makeAgentReleaseManifest(version, dependencies);
  if (!isDeepStrictEqual(inspected.manifest, expectedManifest)) {
    throw new TypeError(
      "The packed agent manifest does not match the exact release contract.",
    );
  }
  assertNoLifecycleScripts(inspected.manifest, "packed agent");
  const closure = inspectAgentArchiveEntries(inspected.entries);
  const bytes = readFileSync(tarballPath);
  return Object.freeze({
    archive: inspected.archive,
    bytes: bytes.byteLength,
    entrySha256: closure.entrySha256,
    file: basename(tarballPath),
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    packageClosureSha256: closure.packageClosureSha256,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
};

/** @param {string} path @param {string} label */
const assertRegularDirectory = (path, label) => {
  const status = lstatSync(path);
  if (status.isSymbolicLink() || !status.isDirectory()) {
    throw new TypeError(`${label} must be a regular directory.`);
  }
};

/** @param {string} source @param {string} target */
const copyRegularTree = (source, target) => {
  assertRegularDirectory(source, source);
  mkdirSync(target, { mode: 0o755 });
  readdirSync(source)
    .toSorted()
    .forEach((name) => {
      assertSafeRelativePath(name, source);
      const from = join(source, name);
      const to = join(target, name);
      const status = lstatSync(from);
      if (status.isSymbolicLink())
        throw new TypeError(`${from} must not be a symlink.`);
      if (status.isDirectory()) {
        copyRegularTree(from, to);
        return;
      }
      if (!status.isFile() || status.size > maximumTextBytes) {
        throw new TypeError(`${from} must be a bounded regular file.`);
      }
      writeFileSync(to, readFileSync(from), { mode: status.mode & 0o777 });
    });
};

/** @param {string} path @param {string} label */
const requireAbsolutePath = (path, label) => {
  if (!isAbsolute(path) || resolve(path) !== path || path.includes("\0")) {
    throw new TypeError(`${label} must be an absolute normalized path.`);
  }
  return path;
};

/** @param {string} path @param {boolean} ignoreScripts */
const writeIsolatedNpmConfig = (path, ignoreScripts) => {
  writeFileSync(
    path,
    `registry=${AGENT_CANARY_REGISTRY}\n${ignoreScripts ? "ignore-scripts=true\n" : ""}`,
    { encoding: "utf8", mode: 0o600 },
  );
  chmodSync(path, 0o600);
};

const environmentAllowlist = Object.freeze([
  "LANG",
  "LC_ALL",
  "PATH",
  "SHELL",
  "TERM",
  "TMPDIR",
]);

/** @param {Readonly<Record<string, string | undefined>>} source @param {string} home @param {string} userConfig */
export const makeAgentReleaseEnvironment = (source, home, userConfig) => {
  const scrubbed = /** @type {NodeJS.ProcessEnv} */ (
    scrubReleaseEnvironment(source)
  );
  const environment = /** @type {NodeJS.ProcessEnv} */ ({});
  environmentAllowlist.forEach((name) => {
    if (scrubbed[name] !== undefined) environment[name] = scrubbed[name];
  });
  environment.HOME = home;
  environment.NPM_CONFIG_CACHE = join(home, ".npm-cache");
  environment.npm_config_cache = join(home, ".npm-cache");
  environment.NPM_CONFIG_GLOBALCONFIG = join(home, "global.npmrc");
  environment.npm_config_globalconfig = join(home, "global.npmrc");
  environment.NPM_CONFIG_REGISTRY = AGENT_CANARY_REGISTRY;
  environment.npm_config_registry = AGENT_CANARY_REGISTRY;
  environment.NPM_CONFIG_USERCONFIG = userConfig;
  environment.npm_config_userconfig = userConfig;
  return environment;
};

/** @param {string} command @param {ReadonlyArray<string>} arguments_ @param {{ cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; stdio?: "inherit" }} [options] */
const runCommand = (command, arguments_, options = {}) => {
  const result = spawnSync(command, [...arguments_], {
    cwd: options.cwd,
    encoding: options.stdio === "inherit" ? undefined : "utf8",
    env: options.env,
    maxBuffer: commandOutputBytes,
    shell: false,
    stdio: options.stdio,
    timeout: options.timeout ?? commandTimeoutMilliseconds,
  });
  if (result.error !== undefined) throw result.error;
  const commandResult = Object.freeze({
    status: result.status,
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    stdout: typeof result.stdout === "string" ? result.stdout : "",
  });
  if (options.stdio === "inherit" && commandResult.status !== 0) {
    throw new Error(
      `${command} failed with status ${String(commandResult.status)}.`,
    );
  }
  return commandResult;
};

/** @param {CommandResult} result @param {string} label */
const requireSuccess = (result, label) => {
  if (result.status !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    throw new Error(`${label} failed${detail === "" ? "." : `: ${detail}`}`);
  }
  return result.stdout.trim();
};

/** @param {string} outputDirectory */
const assertNewArtifactDirectory = (outputDirectory) => {
  requireAbsolutePath(outputDirectory, "artifact directory");
  const parent = dirname(outputDirectory);
  assertRegularDirectory(parent, "artifact parent");
  if (realpathSync(parent) !== parent) {
    throw new TypeError("The artifact parent must not traverse a symlink.");
  }
  try {
    lstatSync(outputDirectory);
    throw new Error(`${outputDirectory} already exists.`);
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }
  return parent;
};

/** @param {{ temporary: string; root: string; version: string; dependencies: Readonly<Record<string, string>> }} input */
const stageAgentPackage = (input) => {
  const packageRoot = join(input.temporary, "package");
  mkdirSync(packageRoot, { mode: 0o755 });
  const sourceRoot = join(input.root, agentDirectory);
  const readmePath = join(sourceRoot, "README.md");
  const status = lstatSync(readmePath);
  if (status.isSymbolicLink() || !status.isFile()) {
    throw new TypeError("The agent README must be a regular file.");
  }
  writeFileSync(join(packageRoot, "README.md"), readFileSync(readmePath), {
    mode: 0o644,
  });
  copyRegularTree(join(sourceRoot, "dist"), join(packageRoot, "dist"));
  const manifest = makeAgentReleaseManifest(input.version, input.dependencies);
  writeFileSync(
    join(packageRoot, "package.json"),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    {
      encoding: "utf8",
      mode: 0o644,
    },
  );
  return packageRoot;
};

/** @param {string} temporary */
const makePreparationEnvironment = (temporary) => {
  const home = join(temporary, "home");
  mkdirSync(home, { mode: 0o700 });
  const userConfig = join(home, "user.npmrc");
  writeIsolatedNpmConfig(userConfig, true);
  writeIsolatedNpmConfig(join(home, "global.npmrc"), true);
  return makeAgentReleaseEnvironment(process.env, home, userConfig);
};

/** @param {string} pending @param {string} version @param {Readonly<Record<string, string>>} dependencies */
const preparedManifest = (pending, version, dependencies) => {
  const expectedFile = `maiaos-agent-${version}.tgz`;
  if (!isDeepStrictEqual(readdirSync(pending), [expectedFile])) {
    throw new Error("npm pack did not produce the exact agent tarball.");
  }
  const artifact = inspectAgentCanaryTarball({
    dependencies,
    tarballPath: join(pending, expectedFile),
    version,
  });
  return Object.freeze({
    artifact,
    package: AGENT_CANARY_PACKAGE,
    provenance: false,
    releaseQualified: false,
    schemaVersion: artifactSchema,
    tag: AGENT_CANARY_TAG,
    version,
  });
};

/** @param {{ dependencies: Readonly<Record<string, string>>; pending: string; root: string; run: CommandRunner; temporary: string; version: string }} input */
const assemblePreparedArtifacts = (input) => {
  const packageRoot = stageAgentPackage(input);
  const environment = makePreparationEnvironment(input.temporary);
  const arguments_ = [
    "pack",
    "--ignore-scripts",
    "--json",
    `--pack-destination=${input.pending}`,
  ];
  requireSuccess(
    input.run("npm", arguments_, { cwd: packageRoot, env: environment }),
    "npm pack",
  );
  const manifest = preparedManifest(
    input.pending,
    input.version,
    input.dependencies,
  );
  writeFileSync(
    join(input.pending, artifactManifestName),
    `${JSON.stringify(manifest, undefined, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o644,
    },
  );
  return manifest;
};

/** @param {string} outputDirectory @param {string} version @param {{ run?: CommandRunner; root?: string }} [dependencies_] */
export const prepareAgentCanary = (
  outputDirectory,
  version,
  dependencies_ = {},
) => {
  assertAgentCanaryVersion(version);
  const parent = assertNewArtifactDirectory(outputDirectory);
  const root = dependencies_.root ?? repositoryRoot;
  const { dependencies } = readRepositoryInputs(root);
  const pending = mkdtempSync(join(parent, ".agent-canary-pending-"));
  const temporary = mkdtempSync(join(tmpdir(), "maia-agent-canary-"));
  try {
    const manifest = assemblePreparedArtifacts({
      dependencies,
      pending,
      root,
      run: dependencies_.run ?? runCommand,
      temporary,
      version,
    });
    renameSync(pending, outputDirectory);
    return manifest;
  } finally {
    rmSync(pending, { force: true, recursive: true });
    rmSync(temporary, { force: true, recursive: true });
  }
};

/** @param {string} directory @param {ReadonlyArray<string>} names */
const assertArtifactFiles = (directory, names) => {
  names.forEach((name) => {
    const status = lstatSync(join(directory, name));
    if (status.isSymbolicLink() || !status.isFile() || status.size <= 0) {
      throw new TypeError(`Artifact ${name} must be a regular file.`);
    }
    if (status.size > maximumArtifactBytes) {
      throw new RangeError(`Artifact ${name} exceeds its size bound.`);
    }
  });
};

/** @param {string} directory @param {string} expectedFile */
const assertArtifactInventory = (directory, expectedFile) => {
  const names = readdirSync(directory).toSorted();
  const base = [artifactManifestName, expectedFile].toSorted();
  const attempted = [...base, attemptMarkerName].toSorted();
  if (!isDeepStrictEqual(names, base) && !isDeepStrictEqual(names, attempted)) {
    throw new TypeError("The artifact directory contains unexpected files.");
  }
  assertArtifactFiles(directory, names);
  return names.includes(attemptMarkerName);
};

/** @param {AgentArtifact} artifact @param {string} version @param {string} latestTag */
const expectedAttemptMarker = (artifact, version, latestTag) => ({
  integrity: artifact.integrity,
  latestTag,
  operation: "publish",
  package: AGENT_CANARY_PACKAGE,
  schemaVersion: attemptSchema,
  sha256: artifact.sha256,
  tag: AGENT_CANARY_TAG,
  version,
});

/** @param {string} directory @param {AgentArtifact} artifact @param {string} version */
const assertAttemptMarker = (directory, artifact, version) => {
  const marker = readBoundedJson(join(directory, attemptMarkerName));
  const latestTag = requireString(marker.latestTag, "attempt latest tag");
  if (
    !isDeepStrictEqual(
      marker,
      expectedAttemptMarker(artifact, version, latestTag),
    )
  ) {
    throw new TypeError(
      "The publication attempt marker has the wrong identity.",
    );
  }
  return latestTag;
};

/** @param {string} directory */
const assertArtifactDirectory = (directory) => {
  requireAbsolutePath(directory, "artifact directory");
  assertRegularDirectory(directory, "artifact directory");
  if (realpathSync(directory) !== directory) {
    throw new TypeError("The artifact directory must not traverse a symlink.");
  }
};

/** @param {AgentArtifact} artifact @param {string} version */
const expectedArtifactManifest = (artifact, version) => ({
  artifact,
  package: AGENT_CANARY_PACKAGE,
  provenance: false,
  releaseQualified: false,
  schemaVersion: artifactSchema,
  tag: AGENT_CANARY_TAG,
  version,
});

/** @param {string} directory @param {string} version */
export const inspectAgentCanaryArtifacts = (directory, version) => {
  assertAgentCanaryVersion(version);
  assertArtifactDirectory(directory);
  const expectedFile = `maiaos-agent-${version}.tgz`;
  const attempted = assertArtifactInventory(directory, expectedFile);
  const manifest = readBoundedJson(join(directory, artifactManifestName));
  const { dependencies } = readRepositoryInputs(repositoryRoot);
  const artifact = inspectAgentCanaryTarball({
    dependencies,
    tarballPath: join(directory, expectedFile),
    version,
  });
  const expected = expectedArtifactManifest(artifact, version);
  if (!isDeepStrictEqual(manifest, expected)) {
    throw new TypeError(
      "The agent artifact manifest does not bind the exact tarball.",
    );
  }
  if (attempted) assertAttemptMarker(directory, artifact, version);
  return Object.freeze({ attempted, directory, ...expected });
};

/** @param {AgentArtifact} artifact @param {RegistrySnapshot} snapshot @param {string} version */
const publicationAction = (artifact, snapshot, version) => {
  if (snapshot.integrity === undefined) {
    if (snapshot.canaryTag === version) {
      throw new Error(
        "The canary tag points to a version whose integrity is unavailable.",
      );
    }
    return "publish";
  }
  if (snapshot.integrity !== artifact.integrity) {
    throw new Error(
      `${AGENT_CANARY_PACKAGE}@${version} already has different bytes.`,
    );
  }
  if (snapshot.canaryTag !== version) {
    throw new Error(
      "The immutable version exists but its canary tag conflicts.",
    );
  }
  return "already-published-exact";
};

/** @param {AgentArtifact} artifact */
const publicationArtifactIdentity = (artifact) =>
  Object.freeze({
    entrySha256: artifact.entrySha256,
    file: artifact.file,
    integrity: artifact.integrity,
    packageClosureSha256: artifact.packageClosureSha256,
    sha256: artifact.sha256,
  });

/** @param {{ artifact: AgentArtifact; version: string; snapshot: RegistrySnapshot }} input */
export const makeAgentPublicationPlan = ({ artifact, snapshot, version }) => {
  assertAgentCanaryVersion(version);
  if (
    !integrityPattern.test(artifact.integrity) ||
    !digestPattern.test(artifact.sha256)
  ) {
    throw new TypeError("The agent artifact has invalid digests.");
  }
  if (snapshot.latestTag === version) {
    throw new Error("The canary version must never be the latest tag.");
  }
  return Object.freeze({
    action: publicationAction(artifact, snapshot, version),
    artifact: publicationArtifactIdentity(artifact),
    observed: Object.freeze({
      canaryTag: snapshot.canaryTag ?? "missing",
      integrity: snapshot.integrity ?? "missing",
      latestTag: snapshot.latestTag ?? "missing",
    }),
    operation: "publish",
    package: AGENT_CANARY_PACKAGE,
    provenance: false,
    releaseQualified: false,
    schemaVersion: planSchema,
    tag: AGENT_CANARY_TAG,
    version,
  });
};

/** @param {PublicationPlan} plan */
export const normalizedAgentPublicationPlan = (plan) => JSON.stringify(plan);

/** @param {PublicationPlan} plan */
export const agentCanaryConfirmation = (plan) => {
  const planSha256 = createHash("sha256")
    .update(normalizedAgentPublicationPlan(plan))
    .digest("hex");
  return `publish ${AGENT_CANARY_PACKAGE}@${plan.version} tag ${AGENT_CANARY_TAG} integrity ${plan.artifact.integrity} plan ${planSha256}`;
};

/** @param {string} answer @param {PublicationPlan} plan */
export const assertAgentCanaryConfirmation = (answer, plan) => {
  if (answer !== agentCanaryConfirmation(plan)) {
    throw new Error(
      "Agent canary confirmation did not match; nothing was published.",
    );
  }
};

/** @param {CommandResult} result */
const isRegistryNotFound = (result) =>
  result.status !== 0 && /(?:E404|404 Not Found)/u.test(result.stderr);

/** @param {CommandResult} result @param {string} label */
export const parseRegistryIntegrityResult = (
  result,
  label = "registry integrity",
) => {
  if (isRegistryNotFound(result)) return;
  const parsed = parseJson(requireSuccess(result, label), label);
  if (typeof parsed !== "string" || !integrityPattern.test(parsed)) {
    throw new TypeError(`${label} returned invalid integrity.`);
  }
  return parsed;
};

/** @param {CommandResult} result */
export const parseRegistryTagsResult = (result) => {
  if (isRegistryNotFound(result)) return Object.freeze({});
  const parsed = requireObject(
    parseJson(requireSuccess(result, "registry tags"), "registry tags"),
    "registry tags",
  );
  Object.entries(parsed).forEach(([tag, value]) => {
    if (!/^[a-z][a-z0-9-]*$/u.test(tag) || typeof value !== "string") {
      throw new TypeError("Registry returned invalid distribution tags.");
    }
  });
  return Object.freeze(parsed);
};

/** @template T @param {() => T} observe @param {{ attempts: number; delayMilliseconds: number; wait: (milliseconds: number) => Promise<unknown> }} options @param {number} attempt @returns {Promise<T>} */
const observeRegistryAttempt = async (observe, options, attempt) => {
  try {
    return observe();
  } catch (error) {
    if (attempt >= options.attempts) {
      throw new Error("Agent registry state remained unavailable.", {
        cause: error,
      });
    }
    await options.wait(options.delayMilliseconds);
    return observeRegistryAttempt(observe, options, attempt + 1);
  }
};

/** @template T @param {() => T} observe @param {{ attempts?: number; delayMilliseconds?: number; wait?: (milliseconds: number) => Promise<unknown> }} [options] @returns {Promise<T>} */
const observeRegistryWithRetry = (observe, options = {}) =>
  observeRegistryAttempt(
    observe,
    {
      attempts: options.attempts ?? registryAttempts,
      delayMilliseconds:
        options.delayMilliseconds ?? propagationDelayMilliseconds,
      wait: options.wait ?? delay,
    },
    1,
  );

/** @param {{ version: string; environment: NodeJS.ProcessEnv; cwd: string; run: CommandRunner }} input */
const readRegistryIntegrity = (input) =>
  readRegistryIntegrityWithRetry({
    id: AGENT_CANARY_PACKAGE,
    readIntegrity: () =>
      parseRegistryIntegrityResult(
        input.run(
          "npm",
          [
            "view",
            `${AGENT_CANARY_PACKAGE}@${input.version}`,
            "dist.integrity",
            "--json",
            `--registry=${AGENT_CANARY_REGISTRY}`,
          ],
          { cwd: input.cwd, env: input.environment },
        ),
      ),
  });

/** @param {{ environment: NodeJS.ProcessEnv; cwd: string; run: CommandRunner }} input */
const readRegistryTags = (input) =>
  observeRegistryWithRetry(() =>
    parseRegistryTagsResult(
      input.run(
        "npm",
        [
          "view",
          AGENT_CANARY_PACKAGE,
          "dist-tags",
          "--json",
          `--registry=${AGENT_CANARY_REGISTRY}`,
        ],
        { cwd: input.cwd, env: input.environment },
      ),
    ),
  );

/** @param {{ version: string; environment: NodeJS.ProcessEnv; cwd: string; run?: CommandRunner }} options */
const readRegistrySnapshot = async (options) => {
  const input = { ...options, run: options.run ?? runCommand };
  const integrity = await readRegistryIntegrity(input);
  const observedTags = await readRegistryTags(input);
  const tags = /** @type {Readonly<Record<string, string>>} */ (observedTags);
  return Object.freeze({
    canaryTag: typeof tags.canary === "string" ? tags.canary : undefined,
    integrity,
    latestTag: typeof tags.latest === "string" ? tags.latest : undefined,
  });
};

/** @param {{ snapshot: RegistrySnapshot; expectedIntegrity: string; expectedLatest: string | undefined; version: string }} input */
const classifyPublicationSnapshot = (input) => {
  const { expectedIntegrity, expectedLatest, snapshot, version } = input;
  if (snapshot.latestTag !== expectedLatest) {
    throw new Error(
      "The protected latest tag changed during canary publication.",
    );
  }
  if (
    snapshot.integrity !== undefined &&
    snapshot.integrity !== expectedIntegrity
  ) {
    throw new Error("The agent canary was published with different bytes.");
  }
  if (
    snapshot.integrity === expectedIntegrity &&
    snapshot.canaryTag === version
  ) {
    return snapshot;
  }
  if (
    snapshot.integrity === expectedIntegrity &&
    snapshot.canaryTag !== undefined
  ) {
    throw new Error("The published agent canary tag conflicts.");
  }
};

/** @param {unknown} [cause] */
const unverifiablePublication = (cause) =>
  new Error(
    "Agent publication remained unverifiable; do not republish blindly.",
    {
      ...(cause === undefined ? {} : { cause }),
    },
  );

/** @param {{ expectedIntegrity: string; expectedLatest: string | undefined; version: string; observe: () => RegistrySnapshot | Promise<RegistrySnapshot>; attempts: number; delayMilliseconds: number; wait: (milliseconds: number) => Promise<unknown> }} input @param {number} attempt @returns {Promise<RegistrySnapshot>} */
const waitForPublicationAttempt = async (input, attempt) => {
  try {
    const verified = classifyPublicationSnapshot({
      expectedIntegrity: input.expectedIntegrity,
      expectedLatest: input.expectedLatest,
      snapshot: await input.observe(),
      version: input.version,
    });
    if (verified !== undefined) return verified;
  } catch (error) {
    if (
      error instanceof Error &&
      /different bytes|tag changed|tag conflicts/u.test(error.message)
    ) {
      throw error;
    }
    if (attempt >= input.attempts) throw unverifiablePublication(error);
  }
  if (attempt >= input.attempts) throw unverifiablePublication();
  await input.wait(input.delayMilliseconds);
  return waitForPublicationAttempt(input, attempt + 1);
};

/** @param {{ expectedIntegrity: string; expectedLatest: string | undefined; version: string; observe: () => RegistrySnapshot | Promise<RegistrySnapshot>; attempts?: number; delayMilliseconds?: number; wait?: (milliseconds: number) => Promise<unknown> }} input */
export const waitForAgentPublication = (input) =>
  waitForPublicationAttempt(
    {
      ...input,
      attempts: input.attempts ?? propagationAttempts,
      delayMilliseconds:
        input.delayMilliseconds ?? propagationDelayMilliseconds,
      wait: input.wait ?? delay,
    },
    1,
  );

/** @param {string} directory @param {AgentArtifact} artifact */
export const assertAgentTarballIdentity = (directory, artifact) => {
  const path = join(directory, artifact.file);
  const status = lstatSync(path);
  if (
    status.isSymbolicLink() ||
    !status.isFile() ||
    status.size !== artifact.bytes
  ) {
    throw new TypeError("The agent tarball changed before publication.");
  }
  const bytes = readFileSync(path);
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (integrity !== artifact.integrity || sha256 !== artifact.sha256) {
    throw new TypeError("The agent tarball changed before publication.");
  }
  return path;
};

/** @param {string} directory @param {AgentArtifact} artifact @param {PublicationPlan} plan */
const writeAttemptMarker = (directory, artifact, plan) => {
  const path = join(directory, attemptMarkerName);
  const descriptor = openSync(path, "wx", 0o644);
  try {
    writeFileSync(
      descriptor,
      `${JSON.stringify(expectedAttemptMarker(artifact, plan.version, plan.observed.latestTag), undefined, 2)}\n`,
    );
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  const directoryDescriptor = openSync(directory, "r");
  try {
    fsyncSync(directoryDescriptor);
  } finally {
    closeSync(directoryDescriptor);
  }
};

/** @param {string} directory @param {AgentArtifact} artifact @param {PublicationPlan} plan */
const hasAttemptMarker = (directory, artifact, plan) => {
  if (!existsSync(join(directory, attemptMarkerName))) return false;
  if (
    assertAttemptMarker(directory, artifact, plan.version) !==
    plan.observed.latestTag
  ) {
    throw new Error(
      "The protected latest tag changed since the prior publication attempt.",
    );
  }
  return true;
};

/** @param {{ artifact: AgentArtifact; version: string; observe: () => RegistrySnapshot | Promise<RegistrySnapshot>; initialSnapshot: RegistrySnapshot; waitOptions?: { attempts?: number; delayMilliseconds?: number; wait?: (milliseconds: number) => Promise<unknown> } }} input */
const verifyPublication = (input) =>
  waitForAgentPublication({
    expectedIntegrity: input.artifact.integrity,
    expectedLatest: input.initialSnapshot.latestTag,
    observe: input.observe,
    version: input.version,
    ...input.waitOptions,
  });

/** @param {{ artifact: AgentArtifact; version: string; initialSnapshot: RegistrySnapshot; observe: () => RegistrySnapshot | Promise<RegistrySnapshot>; publish: (tarballPath: string) => void; waitOptions?: { attempts?: number; delayMilliseconds?: number; wait?: (milliseconds: number) => Promise<unknown> } }} input @param {string} tarballPath */
const publishAndReconcile = async (input, tarballPath) => {
  try {
    input.publish(tarballPath);
  } catch (publishError) {
    try {
      await verifyPublication(input);
      return "recovered-exact";
    } catch (verificationError) {
      throw new AggregateError(
        [publishError, verificationError],
        `${AGENT_CANARY_PACKAGE} publish failed and exact registry state was not recovered.`,
      );
    }
  }
  await verifyPublication(input);
  return "published";
};

/** @param {PublicationPlan} confirmed @param {PublicationPlan} current */
const assertUnchangedPlan = (confirmed, current) => {
  if (
    normalizedAgentPublicationPlan(current) !==
    normalizedAgentPublicationPlan(confirmed)
  ) {
    throw new Error(
      "Registry state changed after confirmation; nothing was published.",
    );
  }
};

/** @param {{ artifact: AgentArtifact; directory: string; version: string; initialSnapshot: RegistrySnapshot; confirmation: string; observe: () => RegistrySnapshot | Promise<RegistrySnapshot>; publish: (tarballPath: string) => void; waitOptions?: { attempts?: number; delayMilliseconds?: number; wait?: (milliseconds: number) => Promise<unknown> } }} input */
export const executeAgentPublication = async (input) => {
  const plan = makeAgentPublicationPlan({
    artifact: input.artifact,
    snapshot: input.initialSnapshot,
    version: input.version,
  });
  assertAgentCanaryConfirmation(input.confirmation, plan);
  const current = makeAgentPublicationPlan({
    artifact: input.artifact,
    snapshot: await input.observe(),
    version: input.version,
  });
  assertUnchangedPlan(plan, current);
  const attempted = hasAttemptMarker(input.directory, input.artifact, plan);
  if (plan.action === "already-published-exact") {
    return Object.freeze({ plan, state: "already-published-exact" });
  }
  if (attempted) {
    throw new Error(
      "A prior publication attempt is unresolved; do not republish blindly.",
    );
  }
  const tarballPath = assertAgentTarballIdentity(
    input.directory,
    input.artifact,
  );
  writeAttemptMarker(input.directory, input.artifact, plan);
  const state = await publishAndReconcile(input, tarballPath);
  return Object.freeze({ plan, state });
};

/** @param {string} path */
const assertExplicitNpmConfig = (path) => {
  requireAbsolutePath(path, "npm config path");
  const status = lstatSync(path);
  if (
    status.isSymbolicLink() ||
    !status.isFile() ||
    status.size <= 0 ||
    status.size > 64 * 1024 ||
    (status.mode & 0o077) !== 0
  ) {
    throw new TypeError(
      "The explicit npm config must be a bounded mode-600 regular file.",
    );
  }
  if (realpathSync(path) !== path) {
    throw new TypeError("The explicit npm config must not traverse a symlink.");
  }
};

/** @param {string | undefined} suppliedConfig @param {(input: { environment: NodeJS.ProcessEnv; home: string }) => Promise<unknown>} run */
const withNpmEnvironment = async (suppliedConfig, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-agent-canary-npm-"));
  try {
    const home = join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    const globalConfig = join(home, "global.npmrc");
    writeIsolatedNpmConfig(globalConfig, false);
    const userConfig = suppliedConfig ?? join(home, "user.npmrc");
    if (suppliedConfig === undefined) writeIsolatedNpmConfig(userConfig, false);
    else assertExplicitNpmConfig(suppliedConfig);
    const environment = makeAgentReleaseEnvironment(
      process.env,
      home,
      userConfig,
    );
    return await run({ environment, home });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {AgentArtifacts} artifacts @param {NodeJS.ProcessEnv} environment @param {string} cwd */
const planFromRegistry = async (artifacts, environment, cwd) =>
  makeAgentPublicationPlan({
    artifact: artifacts.artifact,
    snapshot: await readRegistrySnapshot({
      cwd,
      environment,
      version: artifacts.version,
    }),
    version: artifacts.version,
  });

/** @param {PublicationPlan} plan */
const printPlan = (plan) => {
  console.log(JSON.stringify(plan, undefined, 2));
  console.log(`Confirmation: ${agentCanaryConfirmation(plan)}`);
  console.warn(
    "This canary has no registry provenance and is not release-qualified.",
  );
};

/** @param {PublicationPlan} plan */
const requestConfirmation = async (plan) => {
  const expected = agentCanaryConfirmation(plan);
  const reader = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = await reader.question(`Type exactly "${expected}": `);
    assertAgentCanaryConfirmation(answer, plan);
    return answer;
  } finally {
    reader.close();
  }
};

/** @param {string} tarballPath @param {NodeJS.ProcessEnv} environment @param {string} cwd */
const publishTarball = (tarballPath, environment, cwd) => {
  const arguments_ = [
    "publish",
    tarballPath,
    "--access=public",
    "--ignore-scripts",
    "--provenance=false",
    `--registry=${AGENT_CANARY_REGISTRY}`,
    `--tag=${AGENT_CANARY_TAG}`,
  ];
  requireSuccess(
    runCommand("npm", arguments_, { cwd, env: environment, stdio: "inherit" }),
    "npm publish",
  );
};

/** @param {{ artifacts: AgentArtifacts; confirmation: string; initialSnapshot: RegistrySnapshot; environment: NodeJS.ProcessEnv; cwd: string }} input */
const executeCliPublication = (input) =>
  executeAgentPublication({
    artifact: input.artifacts.artifact,
    confirmation: input.confirmation,
    directory: input.artifacts.directory,
    initialSnapshot: input.initialSnapshot,
    observe: () =>
      readRegistrySnapshot({
        cwd: input.cwd,
        environment: input.environment,
        version: input.artifacts.version,
      }),
    publish: (tarballPath) => {
      publishTarball(tarballPath, input.environment, input.cwd);
      console.log(
        "npm publish returned successfully; reconciling exact registry state.",
      );
    },
    version: input.artifacts.version,
  });

/** @param {AgentArtifacts} artifacts @param {string} state */
const printPublicationResult = (artifacts, state) => {
  console.log(
    JSON.stringify({
      package: AGENT_CANARY_PACKAGE,
      provenance: false,
      releaseQualified: false,
      state,
      tag: AGENT_CANARY_TAG,
      version: artifacts.version,
    }),
  );
};

/** @param {{ artifacts: AgentArtifacts; cwd: string; environment: NodeJS.ProcessEnv }} input */
const runConfirmedPublication = async ({ artifacts, cwd, environment }) => {
  const initialSnapshot = await readRegistrySnapshot({
    cwd,
    environment,
    version: artifacts.version,
  });
  const plan = makeAgentPublicationPlan({
    artifact: artifacts.artifact,
    snapshot: initialSnapshot,
    version: artifacts.version,
  });
  printPlan(plan);
  const confirmation = await requestConfirmation(plan);
  const result = await executeCliPublication({
    artifacts,
    confirmation,
    cwd,
    environment,
    initialSnapshot,
  });
  printPublicationResult(artifacts, result.state);
};

/** @param {string} directory @param {string} version @param {string} npmConfig */
const publishCli = async (directory, version, npmConfig) => {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Agent canary publication requires an interactive terminal.",
    );
  }
  const artifacts = inspectAgentCanaryArtifacts(directory, version);
  await withNpmEnvironment(npmConfig, ({ environment, home }) =>
    runConfirmedPublication({ artifacts, cwd: home, environment }),
  );
};

/** @returns {{ command: string; directory: string; npmConfig: string | undefined; version: string }} */
const parseCliInput = () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      directory: { type: "string" },
      ["npm-config"]: { type: "string" },
      version: { type: "string" },
    },
  });
  if (
    positionals.length !== 1 ||
    values.directory === undefined ||
    values.version === undefined
  ) {
    throw new Error(
      "Expected prepare, inspect, plan, or publish with --directory and --version.",
    );
  }
  return {
    command: positionals[0] ?? "",
    directory: values.directory,
    npmConfig: values["npm-config"],
    version: values.version,
  };
};

/** @param {{ command: string; directory: string; npmConfig: string | undefined; version: string }} input */
const runReadCli = async (input) => {
  if (input.command === "prepare") {
    if (input.npmConfig !== undefined)
      throw new Error("prepare does not accept --npm-config.");
    console.log(
      JSON.stringify(prepareAgentCanary(input.directory, input.version)),
    );
    return true;
  }
  const artifacts = inspectAgentCanaryArtifacts(input.directory, input.version);
  if (input.command === "inspect") {
    if (input.npmConfig !== undefined)
      throw new Error("inspect does not accept --npm-config.");
    console.log(JSON.stringify(artifacts, undefined, 2));
    return true;
  }
  if (input.command !== "plan") return false;
  if (input.npmConfig !== undefined)
    throw new Error("plan does not accept --npm-config.");
  await withNpmEnvironment(undefined, async ({ environment, home }) => {
    printPlan(await planFromRegistry(artifacts, environment, home));
  });
  return true;
};

const runCli = async () => {
  const input = parseCliInput();
  if (await runReadCli(input)) return;
  if (input.command !== "publish") {
    throw new Error("Expected prepare, inspect, plan, or publish.");
  }
  if (input.npmConfig === undefined) {
    throw new Error("publish requires an explicit --npm-config path.");
  }
  await publishCli(input.directory, input.version, input.npmConfig);
};

if (isDirectRun(import.meta.url)) await runCli();
