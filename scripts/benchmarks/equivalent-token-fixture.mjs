import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers";
import { parseArgs } from "node:util";

import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { isolatedGitFixtureEnvironment } from "../lib/git-fixture-environment.mjs";

import {
  assertSafeFixtureGitPath,
  assertSafeHelperOwnedPath,
  assertSafeOutputPath,
  isCaseFoldedInside,
  realExistingPath,
} from "./equivalent-token-paths.mjs";
import {
  BENCHMARK_VERSION,
  compactStableJson,
  FIXTURE_SCHEMA_VERSION,
  parseEquivalentTokenFixture,
  REQUIRED_FIXTURE_PROJECT_COUNT,
  REQUIRED_NODE_VERSION,
  REQUIRED_ORCA_APP_VERSION,
  spawnMeasuredProcess,
} from "./equivalent-token-performance.mjs";

export const HELPER_SCHEMA_VERSION =
  "maia.benchmark/equivalent-token-fixture-helper-v1";
export const JOURNAL_SCHEMA_VERSION =
  "maia.benchmark/equivalent-token-fixture-journal-v1";
export const PROCESS_TIMEOUT_MS = 8000;
export const KILL_GRACE_MS = 1000;
export const MAX_PREFIX_BYTES = 1024;
export const MAX_PATH_BYTES = 4096;
export const DEFAULT_FIXTURE_ID = "equivalent-inventory-3";
export const DEFAULT_PROJECT_NAMES = Object.freeze(["alpha", "beta", "gamma"]);
const README_BYTES = "equivalent-inventory-3\n";
const NAME_PATTERN = /^[a-z0-9-]{1,32}$/u;
const GIT_AUTHOR_NAME = "Maia Equivalent Fixture";
const GIT_AUTHOR_EMAIL = "equivalent-fixture@maia.invalid";
const GIT_IDENTITY_DATE = "1970-01-01T00:00:00 +0000";
const redactedChildEnvironmentNames = new Set([
  "ORCA_CLOUD_AUTH_TOKEN",
  "ORCA_PAIRING_CODE",
]);
const helperModes = /** @type {[string, ...string[]]} */ ([
  "populate",
  "import",
  "verify",
  "teardown",
  "status",
]);
const helperReasons = /** @type {[string, ...string[]]} */ ([
  "artifact_missing",
  "cleanup_unknown",
  "fixture_cardinality_mismatch",
  "fixture_git_identity_unavailable",
  "fixture_identity_mismatch",
  "fixture_invalid",
  "import_not_accepted",
  "import_outcome_unknown",
  "maia_inventory_not_isolated",
  "maia_node_unavailable",
  "node_runtime_unsupported",
  "orca_cli_not_on_path",
  "orca_identity_unresolved",
  "orca_inventory_not_isolated",
  "orca_runtime_unavailable",
  "orca_version_mismatch",
  "platform_unsupported",
  "prefix_conflict",
  "prefix_invalid",
  "prefix_required",
  "runner_interrupted",
]);
const helperStates = /** @type {[string, ...string[]]} */ ([
  "failed",
  "imported",
  "interrupted",
  "populated",
  "torn_down",
  "verified",
]);
const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

/**
 * @typedef {object} HelperSpawnRequest
 * @property {readonly string[]} argv
 * @property {string} command
 * @property {string} cwd
 * @property {Readonly<NodeJS.ProcessEnv>} env
 * @property {"preflight"} purpose
 * @property {"maia" | "orca"} side
 */

/**
 * @typedef {object} HelperSpawnResult
 * @property {number} [elapsedMs]
 * @property {number} [exitCode]
 * @property {string} [signal]
 * @property {string} [stderr]
 * @property {string} [stdout]
 * @property {boolean} [timedOut]
 */

/**
 * @typedef {(
 *   request: HelperSpawnRequest,
 *   trackChild?: (child: import("node:child_process").ChildProcess) => void,
 * ) => HelperSpawnResult | Promise<HelperSpawnResult>} HelperSpawnSample
 */

/**
 * @typedef {object} HelperOptions
 * @property {boolean} [acceptIsolatedImport]
 * @property {string} [fixtureId]
 * @property {string} [journalPath]
 * @property {string} [manifestPath]
 * @property {string} [maiaRuntimeRoot]
 * @property {string} [mode]
 * @property {readonly string[]} [names]
 * @property {string} [nodeRuntime]
 * @property {string} [orcaEnvironment]
 * @property {string} [platform]
 * @property {string} [prefix]
 * @property {boolean} [purgeMaiaRuntimeRoot]
 * @property {(interrupt: () => void) => void} [registerInterrupt]
 * @property {string} [root]
 * @property {HelperSpawnSample} [spawnSample]
 */

/**
 * @typedef {object} JournalMaia
 * @property {string} [commandId]
 * @property {"new" | "duplicate"} [delivery]
 * @property {string} [projectId]
 * @property {string} [receiptId]
 */

/**
 * @typedef {object} JournalOrca
 * @property {string} [projectId]
 * @property {string} [repoId]
 */

/**
 * @typedef {object} JournalProject
 * @property {string} gitPath
 * @property {string} [head]
 * @property {JournalMaia} [maia]
 * @property {string} name
 * @property {JournalOrca} [orca]
 * @property {"creating" | "ready" | "removed"} state
 */

/**
 * @typedef {object} Journal
 * @property {string} createdAt
 * @property {string} id
 * @property {string} [lastReason]
 * @property {string} [lastVerb]
 * @property {string} [maiaRuntimeRoot]
 * @property {readonly string[]} names
 * @property {string} [orcaEnvironment]
 * @property {string} prefix
 * @property {readonly JournalProject[]} projects
 * @property {string} schemaVersion
 * @property {string} state
 */

/**
 * @typedef {object} HelperSession
 * @property {() => void} onInterrupt
 * @property {(child: import("node:child_process").ChildProcess) => void} rememberChild
 * @property {() => boolean} wasInterrupted
 */

/**
 * @typedef {object} PlaneResidue
 * @property {boolean} cleanupUnknown
 * @property {"present" | "removed" | "unknown"} gitTrees
 * @property {"remain" | "purged_with_runtime_root" | "unknown"} maiaRegistrations
 * @property {"remain" | "unsupported_no_repo_rm" | "unknown"} orcaRegistrations
 */

/**
 * @typedef {object} HelperContext
 * @property {string} fixtureId
 * @property {string} journalPath
 * @property {string} manifestPath
 * @property {string} mode
 * @property {readonly string[]} names
 * @property {string} prefix
 * @property {string} root
 */

/**
 * @typedef {object} ListedItem
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} [path]
 */

/** @param {unknown} value */
const asRecord = (value) =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;

/** @param {unknown} value @param {string} key */
const readString = (value, key) => {
  const field = asRecord(value)?.[key];
  return typeof field === "string" ? field : undefined;
};

/** @template T @param {import("effect/Schema").ConstraintDecoder<T>} schema */
const decoder = (schema) =>
  Schema.decodeUnknownSync(schema, strictDecodeOptions);

const journalMaiaSchema = Schema.Struct({
  commandId: Schema.optionalKey(Schema.String),
  delivery: Schema.optionalKey(Schema.Literals(["new", "duplicate"])),
  projectId: Schema.optionalKey(Schema.String),
  receiptId: Schema.optionalKey(Schema.String),
});
const journalOrcaSchema = Schema.Struct({
  projectId: Schema.optionalKey(Schema.String),
  repoId: Schema.optionalKey(Schema.String),
});
const journalProjectSchema = Schema.Struct({
  gitPath: Schema.String,
  head: Schema.optionalKey(Schema.String),
  maia: Schema.optionalKey(journalMaiaSchema),
  name: Schema.String,
  orca: Schema.optionalKey(journalOrcaSchema),
  state: Schema.Literals(["creating", "ready", "removed"]),
});
const journalSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  lastReason: Schema.optionalKey(Schema.String),
  lastVerb: Schema.optionalKey(Schema.Literals(helperModes)),
  maiaRuntimeRoot: Schema.optionalKey(Schema.String),
  names: Schema.Array(Schema.String).check(
    Schema.isLengthBetween(
      REQUIRED_FIXTURE_PROJECT_COUNT,
      REQUIRED_FIXTURE_PROJECT_COUNT,
    ),
  ),
  orcaEnvironment: Schema.optionalKey(Schema.String),
  prefix: Schema.String,
  projects: Schema.Array(journalProjectSchema).check(
    Schema.isLengthBetween(
      REQUIRED_FIXTURE_PROJECT_COUNT,
      REQUIRED_FIXTURE_PROJECT_COUNT,
    ),
  ),
  schemaVersion: Schema.Literal(JOURNAL_SCHEMA_VERSION),
  state: Schema.Literals(helperStates),
});
const planeResidueSchema = Schema.Struct({
  cleanupUnknown: Schema.Boolean,
  gitTrees: Schema.Literals(["present", "removed", "unknown"]),
  maiaRegistrations: Schema.Literals([
    "remain",
    "purged_with_runtime_root",
    "unknown",
  ]),
  orcaRegistrations: Schema.Literals([
    "remain",
    "unsupported_no_repo_rm",
    "unknown",
  ]),
});
const helperResultSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  claim: Schema.Literal("No performance win is claimed."),
  cleanupUnknown: Schema.Boolean,
  journalPath: Schema.optionalKey(Schema.String),
  manifestPath: Schema.optionalKey(Schema.String),
  mode: Schema.Literals(helperModes),
  nodeRuntime: Schema.String,
  planeResidue: Schema.optionalKey(planeResidueSchema),
  prefix: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.Literals(helperReasons)),
  schemaVersion: Schema.Literal(HELPER_SCHEMA_VERSION),
  state: Schema.Literals(helperStates),
  winClaim: Schema.Literal(false),
});

export const decodeEquivalentTokenFixtureJournal = decoder(journalSchema);
export const decodeEquivalentTokenFixtureHelperResult =
  decoder(helperResultSchema);

/** @param {unknown} value */
export const parseEquivalentTokenFixtureJournal = (value) =>
  decodeEquivalentTokenFixtureJournal(value);

const fixtureGitEnvironment = () => ({
  ...isolatedGitFixtureEnvironment(),
  ...Object.fromEntries([
    ["GIT_AUTHOR_DATE", GIT_IDENTITY_DATE],
    ["GIT_AUTHOR_EMAIL", GIT_AUTHOR_EMAIL],
    ["GIT_AUTHOR_NAME", GIT_AUTHOR_NAME],
    ["GIT_COMMITTER_DATE", GIT_IDENTITY_DATE],
    ["GIT_COMMITTER_EMAIL", GIT_AUTHOR_EMAIL],
    ["GIT_COMMITTER_NAME", GIT_AUTHOR_NAME],
  ]),
});

/** @param {readonly string[]} arguments_ @param {string} cwd */
const runFixtureGit = (arguments_, cwd) => {
  const result = spawnSync("git", arguments_, {
    cwd,
    encoding: "utf8",
    env: fixtureGitEnvironment(),
    timeout: PROCESS_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    throw new Error("fixture_git_identity_unavailable");
  }
  return typeof result.stdout === "string" ? result.stdout : "";
};

/** @param {string} path */
const readGitHead = (path) => {
  try {
    const head = runFixtureGit(["rev-parse", "HEAD"], path).replace(
      /[\n\r]+$/u,
      "",
    );
    return /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(head) ? head : undefined;
  } catch {
    return;
  }
};

/** @param {string} path @param {string} data */
const writeAtomicJson = (path, data) => {
  const temporary = `${path}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = openSync(temporary, "w", 0o600);
  try {
    writeSync(handle, data);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temporary, path);
};

/** @param {string} path @param {unknown} value */
const writeAtomicDocument = (path, value) => {
  writeAtomicJson(path, `${compactStableJson(value)}\n`);
};

/** @param {string} journalPath @param {Journal} journal */
const persistJournalDocument = (journalPath, journal) => {
  writeAtomicDocument(journalPath, journal);
  return journal;
};

/** @param {Journal} journal */
const assignMutationCommandIds = (journal) => ({
  ...journal,
  lastVerb: /** @type {const} */ ("import"),
  projects: journal.projects.map((project) => ({
    ...project,
    maia: {
      ...project.maia,
      commandId: project.maia?.commandId ?? newCommandId(project.name),
    },
  })),
});

/** @param {unknown} error */
const failClosedReason = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  return helperReasons.includes(message) ? message : "fixture_invalid";
};

/** @param {string} prefix @param {string} path */
const assertInsidePrefix = (prefix, path) => {
  const resolvedPrefix = resolve(prefix);
  const resolvedPath = resolve(path);
  if (!isCaseFoldedInside(resolvedPath, resolvedPrefix)) {
    throw new Error("prefix_invalid");
  }
  const realPrefix = realExistingPath(resolvedPrefix) ?? resolvedPrefix;
  const realPath = realExistingPath(resolvedPath) ?? resolvedPath;
  if (!isCaseFoldedInside(realPath, realPrefix)) {
    throw new Error("prefix_invalid");
  }
};

/** @param {string} path @param {number} limit */
const assertBoundedPath = (path, limit) => {
  if (Buffer.byteLength(path) > limit) {
    throw new Error("prefix_invalid");
  }
};

/** @param {string} prefix @param {string} root */
const assertSafePrefix = (prefix, root) => {
  assertBoundedPath(prefix, MAX_PREFIX_BYTES);
  assertSafeHelperOwnedPath(prefix, root, "prefix_invalid");
};

/** @param {string} path @param {string} prefix @param {string} root */
const assertSafeDocumentPath = (path, prefix, root) => {
  if (!isAbsolute(path) || Buffer.byteLength(path) > MAX_PATH_BYTES) {
    throw new Error("prefix_invalid");
  }
  assertSafeHelperOwnedPath(path, root, "prefix_invalid");
  assertSafeOutputPath(path, { root });
  assertInsidePrefix(prefix, path);
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new Error("prefix_invalid");
  }
};

/** @param {string} name */
const validProjectName = (name) => NAME_PATTERN.test(name);

/** @param {readonly string[] | undefined} names */
const normalizeNames = (names) => {
  const resolved = names ?? DEFAULT_PROJECT_NAMES;
  if (resolved.length !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    throw new Error("fixture_invalid");
  }
  if (new Set(resolved).size !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    throw new Error("fixture_invalid");
  }
  if (!resolved.every(validProjectName)) {
    throw new Error("fixture_invalid");
  }
  return resolved;
};

/** @param {NodeJS.ProcessEnv} [source] */
export const redactPlaneEnvironment = (source = process.env) =>
  Object.fromEntries(
    Object.entries(source).filter(
      ([name, value]) =>
        typeof value === "string" &&
        !name.startsWith("GIT_") &&
        !redactedChildEnvironmentNames.has(name),
    ),
  );

const planeChildEnvironment = () => redactPlaneEnvironment();

/** @param {string} runtimeRoot */
const maiaChildEnvironment = (runtimeRoot) => ({
  ...planeChildEnvironment(),
  ...Object.fromEntries([
    ["MAIA_CLI_TEST_MODE", "1"],
    ["MAIA_CLI_TEST_RUNTIME_ROOT", runtimeRoot],
  ]),
});

/** @param {readonly (string | undefined)[]} left @param {readonly string[]} right */
const sameIdSet = (left, right) => {
  if (left.length !== right.length || left.includes(undefined)) return false;
  const expected = new Set(right);
  const observed = new Set(/** @type {readonly string[]} */ (left));
  return (
    expected.size === right.length &&
    observed.size === left.length &&
    [...expected].every((id) => observed.has(id))
  );
};

/** @param {string} name */
const stubMaiaProjectId = (name) => `prj_unimported_${name}`;
/** @param {string} name */
const stubOrcaProjectId = (name) => `orca_unimported_${name}`;
/** @param {string} name */
const stubOrcaRepoId = (name) => `repo_unimported_${name}`;

/** @param {string} name */
const newCommandId = (name) =>
  `command_${name}_${randomBytes(4).toString("hex")}`;

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly journalPath: string;
 *   readonly manifestPath: string;
 *   readonly mode: string;
 *   readonly nodeRuntime: string;
 *   readonly planeResidue?: {
 *     readonly cleanupUnknown: boolean;
 *     readonly gitTrees: "present" | "removed" | "unknown";
 *     readonly maiaRegistrations: "remain" | "purged_with_runtime_root" | "unknown";
 *     readonly orcaRegistrations: "remain" | "unsupported_no_repo_rm" | "unknown";
 *   };
 *   readonly prefix?: string;
 *   readonly reason?: string;
 *   readonly state: string;
 * }} input
 */
const helperDocument = (input) => {
  const cleanupUnknown = input.planeResidue?.cleanupUnknown === true;
  return decodeEquivalentTokenFixtureHelperResult({
    benchmarkVersion: BENCHMARK_VERSION,
    claim: "No performance win is claimed.",
    cleanupUnknown,
    journalPath: input.journalPath,
    manifestPath: input.manifestPath,
    mode: input.mode,
    nodeRuntime: input.nodeRuntime,
    ...(input.planeResidue === undefined
      ? {}
      : { planeResidue: input.planeResidue }),
    ...(input.prefix === undefined ? {} : { prefix: input.prefix }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    schemaVersion: HELPER_SCHEMA_VERSION,
    state: input.state,
    winClaim: false,
  });
};

const createChildTracker = () => {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let currentChild;
  return {
    current: () => currentChild,
    /** @param {import("node:child_process").ChildProcess} child */
    remember: (child) => {
      currentChild = child;
      const forget = () => {
        if (currentChild === child) currentChild = undefined;
      };
      child.once("exit", forget);
      child.once("error", forget);
    },
  };
};

/** @param {import("node:child_process").ChildProcess} child */
const childStillRunning = (child) =>
  child.exitCode == undefined && child.signalCode == undefined;

/** @param {import("node:child_process").ChildProcess} child */
const terminateChild = (child) => {
  if (!childStillRunning(child)) return;
  child.kill("SIGTERM");
  const killer = setTimeout(() => {
    if (childStillRunning(child)) child.kill("SIGKILL");
  }, KILL_GRACE_MS);
  killer.unref();
};

/**
 * @param {{
 *   readonly options: HelperOptions;
 * }} input
 */
const createHelperSession = (input) => {
  let interrupted = false;
  const tracker = createChildTracker();
  const onInterrupt = () => {
    interrupted = true;
    const child = tracker.current();
    if (child === undefined) return;
    terminateChild(child);
  };
  input.options.registerInterrupt?.(onInterrupt);
  return {
    onInterrupt,
    rememberChild: tracker.remember,
    wasInterrupted: () => interrupted,
  };
};

/** @param {string} path */
const listDirectoryNames = (path) => {
  if (!existsSync(path)) return [];
  return readdirSync(path);
};

/** @param {string} prefix */
const prefixHasForeignContent = (prefix) => {
  const names = listDirectoryNames(prefix);
  return names.some(
    (name) =>
      name !== "journal.json" && name !== "manifest.json" && name !== "repos",
  );
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly names: readonly string[];
 *   readonly prefix: string;
 * }} input
 * @returns {Journal}
 */
const emptyJournal = (input) => ({
  createdAt: new Date(0).toISOString(),
  id: input.fixtureId,
  names: [...input.names],
  prefix: input.prefix,
  projects: input.names.map((name) => ({
    gitPath: join(input.prefix, "repos", name),
    name,
    state: /** @type {const} */ ("creating"),
  })),
  schemaVersion: JOURNAL_SCHEMA_VERSION,
  state: /** @type {const} */ ("failed"),
});

/** @param {string} journalPath */
const loadJournal = (journalPath) => {
  if (!existsSync(journalPath)) return;
  try {
    return parseEquivalentTokenFixtureJournal(
      JSON.parse(readFileSync(journalPath, "utf8")),
    );
  } catch {
    throw new Error("prefix_conflict");
  }
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly journalPath: string;
 *   readonly names: readonly string[];
 *   readonly prefix: string;
 * }} input
 */
const loadOrCreateJournal = (input) => {
  const existing = loadJournal(input.journalPath);
  if (existing === undefined) {
    if (prefixHasForeignContent(input.prefix)) {
      throw new Error("prefix_conflict");
    }
    return emptyJournal(input);
  }
  if (
    existing.id !== input.fixtureId ||
    existing.prefix !== input.prefix ||
    existing.names.join(",") !== input.names.join(",")
  ) {
    throw new Error("prefix_conflict");
  }
  return existing;
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly maiaRuntimeRoot?: string;
 *   readonly names: readonly string[];
 *   readonly orcaEnvironment?: string;
 *   readonly prefix: string;
 *   readonly projects: readonly {
 *     readonly gitPath: string;
 *     readonly maiaProjectId: string;
 *     readonly name: string;
 *     readonly orcaProjectId: string;
 *     readonly orcaRepoId: string;
 *   }[];
 * }} input
 */
/** @param {readonly { gitPath: string; maiaProjectId: string; name: string; orcaProjectId: string; orcaRepoId: string }[]} projects */
const manifestProjects = (projects) =>
  projects.map((project) => ({
    gitPath: project.gitPath,
    maiaProjectId: project.maiaProjectId,
    name: project.name,
    orcaProjectId: project.orcaProjectId,
    orcaRepoId: project.orcaRepoId,
  }));

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly maiaRuntimeRoot?: string;
 *   readonly names: readonly string[];
 *   readonly orcaEnvironment?: string;
 *   readonly prefix: string;
 *   readonly projects: readonly {
 *     readonly gitPath: string;
 *     readonly maiaProjectId: string;
 *     readonly name: string;
 *     readonly orcaProjectId: string;
 *     readonly orcaRepoId: string;
 *   }[];
 * }} input
 */
const manifestDocument = (input) => {
  const first = input.projects[0];
  if (first === undefined) throw new Error("fixture_invalid");
  return {
    id: input.fixtureId,
    maia: {
      profile: /** @type {const} */ ("default"),
      ...(input.maiaRuntimeRoot === undefined
        ? {}
        : { runtimeRootOverride: input.maiaRuntimeRoot }),
    },
    orca: {
      ...(input.orcaEnvironment === undefined
        ? {}
        : { environment: input.orcaEnvironment }),
    },
    projectCount: REQUIRED_FIXTURE_PROJECT_COUNT,
    projects: manifestProjects(input.projects),
    schemaVersion: FIXTURE_SCHEMA_VERSION,
    show: {
      maiaProjectId: first.maiaProjectId,
      orcaRepoSelector: `id:${first.orcaRepoId}`,
    },
  };
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly journal: Journal;
 *   readonly root: string;
 * }} input
 */
const writeStubManifestFromJournal = (input) => {
  const document = manifestDocument({
    fixtureId: input.fixtureId,
    maiaRuntimeRoot:
      typeof input.journal.maiaRuntimeRoot === "string"
        ? input.journal.maiaRuntimeRoot
        : undefined,
    names: input.journal.names,
    orcaEnvironment:
      typeof input.journal.orcaEnvironment === "string"
        ? input.journal.orcaEnvironment
        : undefined,
    prefix: input.journal.prefix,
    projects: input.journal.projects.map((project) => ({
      gitPath: project.gitPath,
      maiaProjectId: project.maia?.projectId ?? stubMaiaProjectId(project.name),
      name: project.name,
      orcaProjectId: project.orca?.projectId ?? stubOrcaProjectId(project.name),
      orcaRepoId: project.orca?.repoId ?? stubOrcaRepoId(project.name),
    })),
  });
  parseEquivalentTokenFixture(document, input.root);
  return document;
};

/** @param {string} gitPath @param {string} name @param {string} root */
const createIsolatedRepository = (gitPath, name, root) => {
  mkdirSync(gitPath, { mode: 0o700, recursive: true });
  runFixtureGit(["init", "--quiet", "-b", "main"], gitPath);
  const readme = join(gitPath, "README.md");
  writeAtomicJson(readme, README_BYTES);
  runFixtureGit(["add", "README.md"], gitPath);
  runFixtureGit(
    ["commit", "--quiet", "-m", `equivalent-inventory-3 ${name}`],
    gitPath,
  );
  const head = readGitHead(gitPath);
  if (head === undefined) throw new Error("fixture_git_identity_unavailable");
  assertSafeFixtureGitPath(gitPath, root);
  return head;
};

/** @param {string} gitPath @param {string} prefix */
const removeOwnedRepository = (gitPath, prefix) => {
  if (!existsSync(gitPath)) return;
  const realGitPath = realpathSync(gitPath);
  const reposRoot = join(prefix, "repos");
  const realRepos = existsSync(reposRoot)
    ? realpathSync(reposRoot)
    : resolve(reposRoot);
  if (!isCaseFoldedInside(realGitPath, realRepos)) {
    throw new Error("cleanup_unknown");
  }
  rmSync(gitPath, { force: true, recursive: true });
};

/**
 * @param {{
 *   readonly gitPath: string;
 *   readonly journalProject: {
 *     readonly head?: string;
 *     readonly name: string;
 *     readonly state: string;
 *   };
 *   readonly name: string;
 *   readonly prefix: string;
 *   readonly root: string;
 * }} input
 */
const populateOneRepository = (input) => {
  const existingHead = existsSync(input.gitPath)
    ? readGitHead(input.gitPath)
    : undefined;
  if (existingHead !== undefined) {
    if (
      input.journalProject.head === existingHead ||
      input.journalProject.head === undefined
    ) {
      assertSafeFixtureGitPath(input.gitPath, input.root);
      return existingHead;
    }
    throw new Error("prefix_conflict");
  }
  if (existsSync(input.gitPath)) {
    removeOwnedRepository(input.gitPath, input.prefix);
  }
  return createIsolatedRepository(input.gitPath, input.name, input.root);
};

/** @param {HelperOptions} options */
const resolveMode = (options) => {
  const mode = options.mode;
  if (mode === undefined || !helperModes.includes(mode)) {
    throw new Error("fixture_invalid");
  }
  return mode;
};

/** @param {string} value */
const parseNameList = (value) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

const stringFlag = { type: /** @type {const} */ ("string") };
const booleanFlag = { type: /** @type {const} */ ("boolean") };
const helperFlagOptions = Object.fromEntries([
  ["i-accept-isolated-import", booleanFlag],
  ["id", stringFlag],
  ["journal", stringFlag],
  ["maia-runtime-root", stringFlag],
  ["names", stringFlag],
  ["orca-environment", stringFlag],
  ["out", stringFlag],
  ["prefix", stringFlag],
  ["purge-maia-runtime-root", booleanFlag],
]);

/** @param {readonly string[]} argumentList */
export const parseEquivalentTokenFixtureArguments = (argumentList) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argumentList],
    options: helperFlagOptions,
    strict: true,
  });
  const [mode, extra] = positionals;
  if (extra !== undefined) throw new Error("fixture_invalid");
  return interpretHelperValues(
    mode,
    /** @type {Record<string, boolean | string | undefined>} */ (values),
  );
};

/**
 * @param {string | undefined} mode
 * @param {Record<string, boolean | string | undefined>} values
 */
const interpretHelperValues = (mode, values) => ({
  acceptIsolatedImport: values["i-accept-isolated-import"] === true,
  fixtureId: typeof values.id === "string" ? values.id : DEFAULT_FIXTURE_ID,
  journalPath: typeof values.journal === "string" ? values.journal : undefined,
  maiaRuntimeRoot:
    typeof values["maia-runtime-root"] === "string"
      ? values["maia-runtime-root"]
      : undefined,
  manifestPath: typeof values.out === "string" ? values.out : undefined,
  mode,
  names:
    typeof values.names === "string" ? parseNameList(values.names) : undefined,
  orcaEnvironment:
    typeof values["orca-environment"] === "string"
      ? values["orca-environment"]
      : undefined,
  prefix: typeof values.prefix === "string" ? values.prefix : undefined,
  purgeMaiaRuntimeRoot: values["purge-maia-runtime-root"] === true,
});

/**
 * @param {HelperOptions} options
 * @param {HelperSession} session
 * @param {HelperSpawnRequest} request
 * @returns {Promise<HelperSpawnResult>}
 */
const runSpawn = async (options, session, request) => {
  if (session.wasInterrupted()) throw new Error("runner_interrupted");
  const injected = options.spawnSample;
  const raw =
    injected === undefined
      ? await spawnMeasuredProcess(
          {
            argv: request.argv,
            command: request.command,
            cwd: request.cwd,
            env: request.env,
            pairId: "E2",
            purpose: request.purpose,
            side: request.side,
          },
          session.rememberChild,
        )
      : await injected(request, session.rememberChild);
  if (session.wasInterrupted()) throw new Error("runner_interrupted");
  const typed = /** @type {HelperSpawnResult} */ (raw);
  return {
    elapsedMs: typed.elapsedMs,
    exitCode: typed.exitCode,
    signal: typed.signal,
    stderr: typed.stderr,
    stdout: typed.stdout,
    timedOut: typed.timedOut,
  };
};

/**
 * @template Item
 * @template Mapped
 * @param {readonly Item[]} items
 * @param {(item: Item) => Promise<Mapped>} mapper
 * @returns {Promise<Mapped[]>}
 */
const mapSeries = async (items, mapper) => {
  const [first, ...rest] = items;
  if (first === undefined) return [];
  return [await mapper(first), ...(await mapSeries(rest, mapper))];
};

/** @param {unknown} value */
const parseJsonObject = (value) => {
  if (typeof value !== "string") return;
  try {
    return /** @type {unknown} */ (JSON.parse(value));
  } catch {
    return;
  }
};

/** @param {unknown} parsed @param {"maia" | "orca"} side */
const readListIds = (parsed, side) => {
  const result = asRecord(asRecord(parsed)?.result);
  const items = result?.[side === "maia" ? "items" : "projects"];
  if (!Array.isArray(items)) return;
  return items.map((item) => ({
    id: readString(item, "id"),
    name: readString(item, side === "maia" ? "name" : "displayName"),
    path: readString(item, "path"),
  }));
};

/** @param {HelperSpawnResult} result */
const spawnFailed = (result) =>
  result.timedOut === true ||
  result.exitCode !== 0 ||
  result.signal !== undefined;

/** @param {unknown} parsed */
const maiaOk = (parsed) => asRecord(parsed)?.ok === true;

/** @param {unknown} parsed */
const maiaErrorCode = (parsed) => readString(asRecord(parsed)?.error, "code");

/** @param {unknown} parsed */
const inspectOrcaRuntime = (parsed) => {
  const runtime = asRecord(asRecord(parsed)?.result)?.runtime;
  return {
    appVersion: readString(runtime, "appVersion"),
    reachable: asRecord(runtime)?.reachable,
    state: readString(runtime, "state"),
  };
};

/** @param {unknown} parsed */
const readMaiaProjectId = (parsed) => {
  const wrapped = asRecord(asRecord(parsed)?.result)?.result;
  return (
    readString(wrapped, "projectId") ??
    readString(asRecord(parsed)?.result, "projectId")
  );
};

/** @param {unknown} parsed */
const readMaiaReceipt = (parsed) => {
  const top = asRecord(parsed)?.result;
  const inner = asRecord(top)?.result;
  const receipt = asRecord(inner)?.receipt ?? inner ?? top;
  const target = asRecord(receipt)?.target ?? asRecord(inner)?.target;
  return {
    delivery: readString(inner, "delivery") ?? readString(top, "delivery"),
    receiptId:
      readString(receipt, "receiptId") ?? readString(inner, "receiptId"),
    targetId: readString(target, "id"),
  };
};

/** @param {unknown} parsed */
const readOrcaRepoId = (parsed) => {
  const result = asRecord(parsed)?.result ?? parsed;
  return (
    readString(result, "id") ??
    readString(asRecord(result)?.repo, "id") ??
    readString(asRecord(asRecord(result)?.result), "id")
  );
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const maiaStatusProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: [input.builtCli, "status", "--json"],
    command: process.execPath,
    cwd: input.cwd,
    env: maiaChildEnvironment(input.runtimeRoot),
    purpose: "preflight",
    side: "maia",
  });
  const parsed = parseJsonObject(result.stdout);
  if (spawnFailed(result) || !maiaOk(parsed)) {
    throw new Error("maia_node_unavailable");
  }
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const maiaListProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: [input.builtCli, "project", "list", "--limit", "3", "--json"],
    command: process.execPath,
    cwd: input.cwd,
    env: maiaChildEnvironment(input.runtimeRoot),
    purpose: "preflight",
    side: "maia",
  });
  const parsed = parseJsonObject(result.stdout);
  const items = readListIds(parsed, "maia");
  if (spawnFailed(result) || items === undefined) {
    throw new Error("maia_node_unavailable");
  }
  return items;
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly commandId: string;
 *   readonly cwd: string;
 *   readonly gitPath: string;
 *   readonly name: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const maiaAddArgv = (input) => [
  input.builtCli,
  "project",
  "add",
  input.gitPath,
  "--name",
  input.name,
  "--command-id",
  input.commandId,
  "--json",
];

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly commandId: string;
 *   readonly cwd: string;
 *   readonly gitPath: string;
 *   readonly name: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const maiaAddProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: maiaAddArgv(input),
    command: process.execPath,
    cwd: input.cwd,
    env: maiaChildEnvironment(input.runtimeRoot),
    purpose: "preflight",
    side: "maia",
  });
  const parsed = parseJsonObject(result.stdout ?? result.stderr);
  if (maiaErrorCode(parsed) === "outcome_unknown") {
    return { kind: /** @type {const} */ ("unknown") };
  }
  const projectId = readMaiaProjectId(parsed);
  const receipt = readMaiaReceipt(parsed);
  if (spawnFailed(result) || projectId === undefined) {
    throw new Error("import_outcome_unknown");
  }
  return {
    delivery: receipt.delivery,
    kind: /** @type {const} */ ("ok"),
    projectId,
    receiptId: receipt.receiptId,
  };
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly commandId: string;
 *   readonly cwd: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const maiaReceiptProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: [input.builtCli, "receipt", "show", input.commandId, "--json"],
    command: process.execPath,
    cwd: input.cwd,
    env: maiaChildEnvironment(input.runtimeRoot),
    purpose: "preflight",
    side: "maia",
  });
  const parsed = parseJsonObject(result.stdout);
  const receipt = readMaiaReceipt(parsed);
  const projectId = receipt.targetId ?? readMaiaProjectId(parsed);
  if (spawnFailed(result) || projectId === undefined) {
    throw new Error("import_outcome_unknown");
  }
  return {
    delivery: receipt.delivery,
    kind: /** @type {const} */ ("ok"),
    projectId,
    receiptId: receipt.receiptId,
  };
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const orcaStatusProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: ["status", "--json", "--environment", input.environment],
    command: input.command,
    cwd: input.cwd,
    env: planeChildEnvironment(),
    purpose: "preflight",
    side: "orca",
  });
  const parsed = parseJsonObject(result.stdout);
  const runtime = inspectOrcaRuntime(parsed);
  if (spawnFailed(result)) throw new Error("orca_runtime_unavailable");
  if (runtime.reachable !== true || runtime.state !== "ready") {
    throw new Error("orca_runtime_unavailable");
  }
  if (runtime.appVersion !== REQUIRED_ORCA_APP_VERSION) {
    throw new Error("orca_version_mismatch");
  }
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const orcaListProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: ["project", "list", "--json", "--environment", input.environment],
    command: input.command,
    cwd: input.cwd,
    env: planeChildEnvironment(),
    purpose: "preflight",
    side: "orca",
  });
  const parsed = parseJsonObject(result.stdout);
  const items = readListIds(parsed, "orca");
  if (spawnFailed(result) || items === undefined) {
    throw new Error("orca_runtime_unavailable");
  }
  return items;
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly gitPath: string;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const orcaAddProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: [
      "repo",
      "add",
      "--path",
      input.gitPath,
      "--environment",
      input.environment,
      "--json",
    ],
    command: input.command,
    cwd: input.cwd,
    env: planeChildEnvironment(),
    purpose: "preflight",
    side: "orca",
  });
  const parsed = parseJsonObject(result.stdout);
  const repoId = readOrcaRepoId(parsed);
  if (spawnFailed(result) || repoId === undefined) {
    throw new Error("orca_identity_unresolved");
  }
  return repoId;
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly options: HelperOptions;
 *   readonly repoId: string;
 *   readonly session: HelperSession;
 * }} input
 */
const orcaShowProbe = async (input) => {
  const result = await runSpawn(input.options, input.session, {
    argv: [
      "repo",
      "show",
      "--repo",
      `id:${input.repoId}`,
      "--environment",
      input.environment,
      "--json",
    ],
    command: input.command,
    cwd: input.cwd,
    env: planeChildEnvironment(),
    purpose: "preflight",
    side: "orca",
  });
  if (spawnFailed(result)) throw new Error("orca_identity_unresolved");
};

/** @param {HelperOptions} options */
const resolveOrcaCommand = (options) => {
  if (options.spawnSample !== undefined) return "orca";
  const result = spawnSync("which", ["orca"], {
    encoding: "utf8",
    timeout: PROCESS_TIMEOUT_MS,
  });
  const located = result.stdout?.trim();
  if (result.status !== 0 || !located) throw new Error("orca_cli_not_on_path");
  return realpathSync(located);
};

/** @param {string} root */
const builtCliPath = (root) =>
  join(root, "apps", "cli", "dist", "bin", "maia.mjs");

/**
 * @param {{
 *   readonly expected: readonly string[];
 *   readonly items: readonly { readonly id?: string }[];
 *   readonly isolatedReason: string;
 * }} input
 */
const classifyIsolatedList = (input) => {
  const ids = input.items.map((item) => item.id);
  if (input.items.length === 0) return "empty";
  if (
    input.expected.length === REQUIRED_FIXTURE_PROJECT_COUNT &&
    sameIdSet(ids, [...input.expected])
  ) {
    return "imported";
  }
  throw new Error(input.isolatedReason);
};

/**
 * @param {readonly { readonly id?: string; readonly name?: string }[]} items
 * @param {string} name
 */
const uniqueNamedId = (items, name) => {
  const matches = items.filter((item) => item.name === name);
  if (matches.length !== 1 || matches[0]?.id === undefined) {
    throw new Error("orca_identity_unresolved");
  }
  return matches[0].id;
};

/**
 * @param {{
 *   readonly journal: Journal;
 *   readonly names: readonly string[];
 * }} input
 */
/** @param {{ readonly journal: Journal }} input */
const journaledMaiaIds = (input) =>
  input.journal.projects.flatMap((project) => {
    const projectId = project.maia?.projectId;
    return projectId === undefined ? [] : [projectId];
  });

/**
 * @param {{
 *   readonly journal: Journal;
 * }} input
 */
/** @param {{ readonly journal: Journal }} input */
const journaledOrcaIds = (input) =>
  input.journal.projects.flatMap((project) => {
    const projectId = project.orca?.projectId;
    return projectId === undefined ? [] : [projectId];
  });

/** @param {string} prefix */
const preparePrefixDirectory = (prefix) => {
  if (!existsSync(prefix)) {
    mkdirSync(prefix, { mode: 0o700, recursive: true });
    return;
  }
  const metadata = lstatSync(prefix);
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error("prefix_invalid");
  }
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly journal: Journal;
 *   readonly journalPath: string;
 *   readonly names: readonly string[];
 *   readonly prefix: string;
 *   readonly root: string;
 *   readonly session: HelperSession;
 * }} input
 */
/**
 * @param {{
 *   readonly journal: Journal;
 *   readonly name: string;
 *   readonly prefix: string;
 *   readonly root: string;
 *   readonly session: HelperSession;
 * }} input
 * @param {number} index
 */
const populateNamedRepository = (input, index) => {
  if (input.session.wasInterrupted()) throw new Error("runner_interrupted");
  const current = input.journal.projects[index] ?? {
    gitPath: join(input.prefix, "repos", input.name),
    name: input.name,
    state: /** @type {const} */ ("creating"),
  };
  const gitPath = join(input.prefix, "repos", input.name);
  return {
    ...current,
    gitPath,
    head: populateOneRepository({
      gitPath,
      journalProject: current,
      name: input.name,
      prefix: input.prefix,
      root: input.root,
    }),
    name: input.name,
    state: /** @type {const} */ ("ready"),
  };
};

/**
 * @param {{
 *   readonly fixtureId: string;
 *   readonly journal: Journal;
 *   readonly names: readonly string[];
 *   readonly prefix: string;
 *   readonly root: string;
 *   readonly session: HelperSession;
 * }} input
 * @returns {Journal}
 */
const populateRepositories = (input) => {
  mkdirSync(join(input.prefix, "repos"), { mode: 0o700, recursive: true });
  const projects = input.names.map((name, index) =>
    populateNamedRepository({ ...input, name }, index),
  );
  return {
    ...input.journal,
    id: input.fixtureId,
    lastVerb: /** @type {const} */ ("populate"),
    names: [...input.names],
    prefix: input.prefix,
    projects,
    state: /** @type {const} */ ("populated"),
  };
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly journal: Journal;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
/**
 * @param {JournalProject} project
 * @param {string} commandId
 * @param {{
 *   delivery?: "new" | "duplicate";
 *   projectId?: string;
 *   receiptId?: string;
 * }} added
 */
const maiaRecordFromAdd = (project, commandId, added) => ({
  ...project,
  maia: {
    commandId,
    delivery: added.delivery,
    projectId: added.projectId,
    receiptId: added.receiptId,
  },
});

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 * @param {JournalProject} project
 */
const importOneMaiaProject = async (input, project) => {
  const commandId = project.maia?.commandId ?? newCommandId(project.name);
  const first = await maiaAddProbe({
    ...input,
    commandId,
    gitPath: project.gitPath,
    name: project.name,
  });
  const added =
    first.kind === "unknown"
      ? await maiaReceiptProbe({ ...input, commandId })
      : first;
  const delivery =
    added.delivery === "duplicate" || added.delivery === "new"
      ? added.delivery
      : undefined;
  return maiaRecordFromAdd(project, commandId, { ...added, delivery });
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 * @param {JournalProject} project
 */
const recoverMaiaProjectFromReceipt = async (input, project) => {
  const commandId = project.maia?.commandId;
  if (commandId === undefined || project.maia?.projectId !== undefined) {
    return project;
  }
  try {
    const added = await maiaReceiptProbe({ ...input, commandId });
    const delivery =
      added.delivery === "duplicate" || added.delivery === "new"
        ? added.delivery
        : undefined;
    return maiaRecordFromAdd(project, commandId, { ...added, delivery });
  } catch {
    return project;
  }
};

/**
 * @param {readonly ListedItem[]} items
 * @param {readonly string[]} expected
 * @param {string} isolatedReason
 */
const confirmExactList = (items, expected, isolatedReason) => {
  if (items.length !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    throw new Error(
      items.length > REQUIRED_FIXTURE_PROJECT_COUNT
        ? isolatedReason
        : "fixture_cardinality_mismatch",
    );
  }
  if (
    !sameIdSet(
      items.map((item) => item.id),
      expected,
    )
  ) {
    throw new Error("fixture_identity_mismatch");
  }
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly journal: Journal;
 *   readonly journalPath: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 * @param {readonly ListedItem[]} listed
 */
const recoverListedMaiaProjects = async (input, listed) => {
  if (
    listed.length === 0 ||
    journaledMaiaIds(input).length === REQUIRED_FIXTURE_PROJECT_COUNT
  ) {
    return input.journal.projects;
  }
  const recovered = await mapSeries(input.journal.projects, (project) =>
    recoverMaiaProjectFromReceipt(input, project),
  );
  persistJournalDocument(input.journalPath, {
    ...input.journal,
    lastVerb: /** @type {const} */ ("import"),
    projects: recovered,
  });
  return recovered;
};

/**
 * @param {{
 *   readonly builtCli: string;
 *   readonly cwd: string;
 *   readonly journal: Journal;
 *   readonly journalPath: string;
 *   readonly options: HelperOptions;
 *   readonly runtimeRoot: string;
 *   readonly session: HelperSession;
 * }} input
 */
const importMaiaProjects = async (input) => {
  await maiaStatusProbe(input);
  const listed = await maiaListProbe(input);
  const recovered = await recoverListedMaiaProjects(input, listed);
  const expected = journaledMaiaIds({
    journal: { ...input.journal, projects: recovered },
  });
  if (
    classifyIsolatedList({
      expected,
      isolatedReason: "maia_inventory_not_isolated",
      items: listed,
    }) === "imported"
  ) {
    return recovered;
  }
  const updated = await mapSeries(recovered, (project) =>
    importOneMaiaProject(input, project),
  );
  const captured = updated.flatMap((project) =>
    project.maia?.projectId === undefined ? [] : [project.maia.projectId],
  );
  confirmExactList(
    await maiaListProbe(input),
    captured,
    "maia_inventory_not_isolated",
  );
  return updated;
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly journal: Journal;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 * @param {JournalProject} project
 */
const importOneOrcaProject = async (input, project) => {
  const repoId = await orcaAddProbe({ ...input, gitPath: project.gitPath });
  await orcaShowProbe({ ...input, repoId });
  return { ...project, orca: { ...project.orca, repoId } };
};

/**
 * @param {readonly JournalProject[]} projects
 * @param {readonly ListedItem[]} listed
 */
const bindOrcaProjectIds = (projects, listed) => {
  const listedIds = listed.map((item) => item.id);
  if (
    listedIds.includes(undefined) ||
    new Set(listedIds).size !== listed.length
  ) {
    throw new Error("fixture_identity_mismatch");
  }
  return projects.map((project) => ({
    ...project,
    orca: {
      ...project.orca,
      projectId: uniqueNamedId(listed, project.name),
      repoId: project.orca?.repoId,
    },
  }));
};

/**
 * @param {{
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: string;
 *   readonly journal: Journal;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const importOrcaProjects = async (input) => {
  await orcaStatusProbe(input);
  const listed = await orcaListProbe(input);
  if (
    classifyIsolatedList({
      expected: journaledOrcaIds({ journal: input.journal }),
      isolatedReason: "orca_inventory_not_isolated",
      items: listed,
    }) === "imported"
  ) {
    return input.journal.projects;
  }
  const updated = await mapSeries(input.journal.projects, (project) =>
    importOneOrcaProject(input, project),
  );
  const after = await orcaListProbe(input);
  if (after.length !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    throw new Error(
      after.length > REQUIRED_FIXTURE_PROJECT_COUNT
        ? "orca_inventory_not_isolated"
        : "fixture_cardinality_mismatch",
    );
  }
  return bindOrcaProjectIds(updated, after);
};

/**
 * @param {{
 *   readonly journal: Journal;
 *   readonly prefix: string;
 * }} input
 */
/** @param {string} gitPath @param {string} prefix */
const removeOneOwnedRepository = (gitPath, prefix) => {
  try {
    removeOwnedRepository(gitPath, prefix);
    return existsSync(gitPath);
  } catch {
    return true;
  }
};

/** @param {{ readonly journal: Journal; readonly prefix: string }} input */
const teardownGitTrees = (input) => {
  const unknown = input.journal.projects
    .map((project) => removeOneOwnedRepository(project.gitPath, input.prefix))
    .some(Boolean);
  const reposRoot = join(input.prefix, "repos");
  if (existsSync(reposRoot) && readdirSync(reposRoot).length === 0) {
    rmSync(reposRoot, { force: true, recursive: true });
  }
  return unknown;
};

/** @param {string} manifestPath @param {string} prefix */
const removeOwnedManifest = (manifestPath, prefix) => {
  if (!existsSync(manifestPath)) return;
  const metadata = lstatSync(manifestPath);
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error("cleanup_unknown");
  }
  assertInsidePrefix(prefix, manifestPath);
  rmSync(manifestPath);
};

/** @param {HelperOptions} options @param {string} reason */
const failEarly = (options, reason) =>
  helperDocument({
    fixtureId: options.fixtureId ?? DEFAULT_FIXTURE_ID,
    journalPath: options.journalPath ?? "",
    manifestPath: options.manifestPath ?? "",
    mode: options.mode ?? "status",
    nodeRuntime: options.nodeRuntime ?? process.version,
    reason,
    state: "failed",
  });

/** @param {HelperOptions} options */
const prepareContext = (options) => {
  const root = options.root ?? repositoryRoot;
  const mode = resolveMode(options);
  const prefix = options.prefix;
  if (prefix === undefined) throw new Error("prefix_required");
  const names = normalizeNames(options.names);
  const fixtureId = options.fixtureId ?? DEFAULT_FIXTURE_ID;
  if (fixtureId.length === 0) throw new Error("fixture_invalid");
  assertSafePrefix(prefix, root);
  const journalPath = options.journalPath ?? join(prefix, "journal.json");
  const manifestPath = options.manifestPath ?? join(prefix, "manifest.json");
  assertSafeDocumentPath(journalPath, prefix, root);
  assertSafeDocumentPath(manifestPath, prefix, root);
  return {
    fixtureId,
    journalPath,
    manifestPath,
    mode,
    names,
    prefix,
    root,
  };
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const runPopulate = (input) => {
  preparePrefixDirectory(input.context.prefix);
  const journal = populateRepositories({
    fixtureId: input.context.fixtureId,
    journal: loadOrCreateJournal(input.context),
    names: input.context.names,
    prefix: input.context.prefix,
    root: input.context.root,
    session: input.session,
  });
  writeAtomicDocument(input.context.journalPath, journal);
  const manifest = writeStubManifestFromJournal({
    fixtureId: input.context.fixtureId,
    journal,
    root: input.context.root,
  });
  writeAtomicDocument(input.context.manifestPath, manifest);
  return helperDocument({
    fixtureId: input.context.fixtureId,
    journalPath: input.context.journalPath,
    manifestPath: input.context.manifestPath,
    mode: "populate",
    nodeRuntime: input.options.nodeRuntime ?? process.version,
    prefix: input.context.prefix,
    state: "populated",
  });
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
/** @param {HelperOptions} options @param {string} root */
const requireImportTargets = (options, root) => {
  if (options.purgeMaiaRuntimeRoot === true) {
    throw new Error("import_not_accepted");
  }
  const runtimeRoot = options.maiaRuntimeRoot;
  const environment = options.orcaEnvironment;
  if (runtimeRoot === undefined || environment === undefined) {
    throw new Error("import_not_accepted");
  }
  if (environment.length === 0) throw new Error("import_not_accepted");
  assertSafeHelperOwnedPath(runtimeRoot, root, "prefix_invalid");
  if (
    options.spawnSample === undefined &&
    options.acceptIsolatedImport !== true
  ) {
    throw new Error("import_not_accepted");
  }
  return { environment, runtimeRoot };
};

/** @param {HelperContext} context @param {Journal} journal */
const persistImportedState = (context, journal) => {
  writeAtomicDocument(context.journalPath, journal);
  writeAtomicDocument(
    context.manifestPath,
    writeStubManifestFromJournal({
      fixtureId: context.fixtureId,
      journal,
      root: context.root,
    }),
  );
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 * @param {{ environment: string; runtimeRoot: string }} targets
 * @param {Journal} journal
 */
const importBothPlanes = async (input, targets, journal) => {
  const builtCli = builtCliPath(input.context.root);
  if (input.options.spawnSample === undefined && !existsSync(builtCli)) {
    throw new Error("artifact_missing");
  }
  const maiaProjects = await importMaiaProjects({
    builtCli,
    cwd: input.context.root,
    journal,
    journalPath: input.context.journalPath,
    options: input.options,
    runtimeRoot: targets.runtimeRoot,
    session: input.session,
  });
  return {
    ...journal,
    lastVerb: /** @type {const} */ ("import"),
    maiaRuntimeRoot: targets.runtimeRoot,
    orcaEnvironment: targets.environment,
    projects: await importOrcaProjects({
      command: resolveOrcaCommand(input.options),
      cwd: input.context.root,
      environment: targets.environment,
      journal: { ...journal, projects: maiaProjects },
      options: input.options,
      session: input.session,
    }),
    state: /** @type {const} */ ("imported"),
  };
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 *   readonly session: HelperSession;
 * }} input
 */
const runImport = async (input) => {
  const targets = requireImportTargets(input.options, input.context.root);
  const journal = loadOrCreateJournal(input.context);
  if (journal.projects.some((project) => project.state !== "ready")) {
    throw new Error("fixture_git_identity_unavailable");
  }
  const reserved = persistJournalDocument(
    input.context.journalPath,
    assignMutationCommandIds(journal),
  );
  const imported = await importBothPlanes(input, targets, reserved);
  persistImportedState(input.context, imported);
  return helperDocument({
    fixtureId: input.context.fixtureId,
    journalPath: input.context.journalPath,
    manifestPath: input.context.manifestPath,
    mode: "import",
    nodeRuntime: input.options.nodeRuntime ?? process.version,
    prefix: input.context.prefix,
    state: "imported",
  });
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 * }} input
 */
const runVerify = (input) => {
  const journal = loadJournal(input.context.journalPath);
  if (journal === undefined) throw new Error("prefix_invalid");
  const manifest = parseEquivalentTokenFixture(
    JSON.parse(readFileSync(input.context.manifestPath, "utf8")),
    input.context.root,
  );
  journal.projects
    .filter((project) => project.state !== "removed")
    .forEach((project) => {
      const head = readGitHead(project.gitPath);
      if (head === undefined || head !== project.head) {
        throw new Error("fixture_git_identity_unavailable");
      }
      assertSafeFixtureGitPath(project.gitPath, input.context.root);
    });
  if (manifest.projects.length !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    throw new Error("fixture_cardinality_mismatch");
  }
  return helperDocument({
    fixtureId: input.context.fixtureId,
    journalPath: input.context.journalPath,
    manifestPath: input.context.manifestPath,
    mode: "verify",
    nodeRuntime: input.options.nodeRuntime ?? process.version,
    prefix: input.context.prefix,
    state: journal.state === "imported" ? "verified" : "populated",
  });
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 * }} input
 */
const runStatus = (input) => {
  const journal = loadJournal(input.context.journalPath);
  return helperDocument({
    fixtureId: input.context.fixtureId,
    journalPath: input.context.journalPath,
    manifestPath: input.context.manifestPath,
    mode: "status",
    nodeRuntime: input.options.nodeRuntime ?? process.version,
    prefix: input.context.prefix,
    state: journal?.state ?? "failed",
    ...(journal === undefined ? { reason: "prefix_invalid" } : {}),
  });
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 * }} input
 */
const orcaUnsupportedResidue = {
  cleanupUnknown: false,
  gitTrees: /** @type {const} */ ("removed"),
  maiaRegistrations: /** @type {const} */ ("remain"),
  orcaRegistrations: /** @type {const} */ ("unsupported_no_repo_rm"),
};

/** @param {HelperContext} context @param {HelperOptions} options */
const tornDownDocument = (context, options) =>
  helperDocument({
    fixtureId: context.fixtureId,
    journalPath: context.journalPath,
    manifestPath: context.manifestPath,
    mode: "teardown",
    nodeRuntime: options.nodeRuntime ?? process.version,
    planeResidue: orcaUnsupportedResidue,
    prefix: context.prefix,
    state: "torn_down",
  });

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 * }} input
 */
/** @param {HelperContext} context @param {Journal} journal */
const applyTeardown = (context, journal) => {
  const unknownTrees = teardownGitTrees({
    journal,
    prefix: context.prefix,
  });
  removeOwnedManifest(context.manifestPath, context.prefix);
  const leftover = journal.projects.some((project) =>
    existsSync(project.gitPath),
  );
  const cleanupUnknown = unknownTrees || leftover;
  writeAtomicDocument(context.journalPath, {
    ...journal,
    lastVerb: /** @type {const} */ ("teardown"),
    projects: journal.projects.map((project) => ({
      ...project,
      state: /** @type {const} */ ("removed"),
    })),
    state: /** @type {const} */ ("torn_down"),
    ...(cleanupUnknown ? { lastReason: "cleanup_unknown" } : {}),
  });
  if (cleanupUnknown) throw new Error("cleanup_unknown");
};

/**
 * @param {{
 *   readonly context: HelperContext;
 *   readonly options: HelperOptions;
 * }} input
 */
const runTeardown = (input) => {
  if (input.options.purgeMaiaRuntimeRoot === true) {
    throw new Error("import_not_accepted");
  }
  const journal =
    loadJournal(input.context.journalPath) ?? emptyJournal(input.context);
  const alreadyGone = journal.projects.every(
    (project) => !existsSync(project.gitPath),
  );
  if (journal.state === "torn_down" && alreadyGone) {
    return tornDownDocument(input.context, input.options);
  }
  applyTeardown(input.context, journal);
  return tornDownDocument(input.context, input.options);
};

/**
 * @param {HelperContext} context
 * @param {HelperOptions} options
 * @param {HelperSession} session
 */
const dispatchHelperVerb = (context, options, session) => {
  if (context.mode === "populate")
    return runPopulate({ context, options, session });
  if (context.mode === "import")
    return runImport({ context, options, session });
  if (context.mode === "verify") return runVerify({ context, options });
  if (context.mode === "status") return runStatus({ context, options });
  return runTeardown({ context, options });
};

/**
 * @param {HelperContext | undefined} context
 * @param {HelperOptions} options
 * @param {string} reason
 */
const persistFailureJournal = (context, options, reason) => {
  try {
    const journalPath = context?.journalPath ?? options.journalPath;
    if (typeof journalPath !== "string" || journalPath.length === 0) return;
    const journal = loadJournal(journalPath);
    if (journal === undefined) return;
    const lastVerb = context?.mode ?? options.mode;
    persistJournalDocument(journalPath, {
      ...journal,
      lastReason: reason,
      ...(typeof lastVerb === "string" && helperModes.includes(lastVerb)
        ? { lastVerb }
        : {}),
      state: reason === "runner_interrupted" ? "interrupted" : journal.state,
    });
  } catch {
    return;
  }
};

/** @param {HelperOptions} options @param {HelperSession} session */
const bindHelperSignals = (options, session) => {
  if (options.spawnSample !== undefined) {
    return () => {
      return;
    };
  }
  process.on("SIGINT", session.onInterrupt);
  process.on("SIGTERM", session.onInterrupt);
  return () => {
    process.off("SIGINT", session.onInterrupt);
    process.off("SIGTERM", session.onInterrupt);
  };
};

/**
 * @param {HelperOptions} options
 * @param {string} reason
 * @param {string} nodeRuntime
 */
const failedHelperDocument = (options, reason, nodeRuntime) =>
  helperDocument({
    fixtureId: options.fixtureId ?? DEFAULT_FIXTURE_ID,
    journalPath: options.journalPath ?? "",
    manifestPath: options.manifestPath ?? "",
    mode: options.mode ?? "status",
    nodeRuntime,
    prefix: options.prefix,
    reason,
    state: reason === "runner_interrupted" ? "interrupted" : "failed",
  });

/**
 * @param {HelperOptions} options
 * @param {HelperContext | undefined} context
 */
const optionsWithResolvedPaths = (options, context) => ({
  ...options,
  journalPath: context?.journalPath ?? options.journalPath,
  manifestPath: context?.manifestPath ?? options.manifestPath,
  mode: context?.mode ?? options.mode,
  prefix: context?.prefix ?? options.prefix,
});

/**
 * @param {HelperOptions} options
 * @param {HelperSession} session
 */
const dispatchPreparedHelper = async (options, session) => {
  /** @type {HelperContext | undefined} */
  let context;
  try {
    context = prepareContext(options);
    return await dispatchHelperVerb(context, options, session);
  } catch (error) {
    const reason = failClosedReason(error);
    persistFailureJournal(context, options, reason);
    return failedHelperDocument(
      optionsWithResolvedPaths(options, context),
      reason,
      options.nodeRuntime ?? process.version,
    );
  }
};

/** @param {HelperOptions} options */
export const runEquivalentTokenFixture = async (options = {}) => {
  const nodeRuntime = options.nodeRuntime ?? process.version;
  if ((options.platform ?? process.platform) === "win32") {
    return failEarly({ ...options, nodeRuntime }, "platform_unsupported");
  }
  if (nodeRuntime !== REQUIRED_NODE_VERSION) {
    return failEarly({ ...options, nodeRuntime }, "node_runtime_unsupported");
  }
  const session = createHelperSession({ options });
  const unbind = bindHelperSignals(options, session);
  try {
    return await dispatchPreparedHelper({ ...options, nodeRuntime }, session);
  } finally {
    unbind();
  }
};

/** @param {readonly string[]} argumentList @param {HelperOptions} [options] */
export const runEquivalentTokenFixtureCli = async (argumentList, options) => {
  const parsed = parseEquivalentTokenFixtureArguments(argumentList);
  return runEquivalentTokenFixture({ ...options, ...parsed });
};

if (isDirectRun(import.meta.url)) {
  try {
    const result = await runEquivalentTokenFixtureCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.reason !== undefined || result.cleanupUnknown) {
      process.exitCode = 1;
    }
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    console.error(failure);
    process.exitCode = 1;
  }
}
