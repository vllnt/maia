import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { WEBHOOK_SECRET_ENV_PREFIX } from "../../../packages/protocol/src/webhooks/policy.ts";
import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

/**
 * Environment variable lint (CFG-1b, CFG-1i): a person runs Maia with no
 * environment variables, and at most `USER_FACING_LIMIT` Maia variables are
 * ever theirs to set. The list below holds every `MAIA_` name that shipped
 * source holds as a quoted string, and every name of any form that it reads
 * from the environment (`process.env.X`, `process.env["X"]`, Effect
 * `Config.*("X")`, Rust `env::var*("X")`, C `getenv("X")`), under one kind,
 * so a new variable cannot arrive unseen. A name without the `MAIA_` prefix
 * is the platform's: `PLATFORM_VARIABLES` holds each with the reason Maia
 * reads it. A finding reads `file:line: [rule] message`, names the fix, and
 * any finding exits 1. The rules:
 *
 * - `unclassified`: a shipped source reads a name that the list does not hold
 *   and no family covers.
 * - `user-facing-limit`: more than `USER_FACING_LIMIT` names are `user`.
 * - `listed-twice`: a name has two kinds.
 * - `stale`: the list holds a name, or a family, that no shipped source reads.
 *
 * Shipped source is the `src` of every app, package and service, the Desktop
 * `src-tauri/src`, the Node's native process host and the Node launcher; test
 * files and `testing` and `fixtures` folders are not shipped source. The
 * platform's variables do not count toward `USER_FACING_LIMIT`.
 */

export const USER_FACING_LIMIT = 4;

/**
 * Variables without the `MAIA_` prefix that shipped source reads, each with
 * why. They belong to the operating system, the user's shell or a standard
 * every tool honors, never to a Maia setting. Keep the keys sorted.
 * @type {Readonly<Record<string, string>>}
 */
export const PLATFORM_VARIABLES = {
  ["GH_TOKEN"]:
    "the GitHub CLI's token, an optional way for maia-node release to read GitHub's API; never a config key",
  ["HOME"]: "the user's home folder, where every default folder starts",
  ["LOCALAPPDATA"]: "the Windows folder of per-user application data",
  ["PATH"]: "where the shell finds programs such as git and maia-node",
  ["XDG_DATA_HOME"]:
    "the XDG base folder of user data on Linux, for Desktop's single-instance lock",
  ["XDG_RUNTIME_DIR"]:
    "the XDG base folder of runtime files on Linux, where a profile's socket, lock and token go when runtime.root is unset",
  ["XDG_STATE_HOME"]:
    "the XDG base folder of state on Linux, where a profile's database and logs go when runtime.root is unset",
};

/**
 * Every other `MAIA_` name, by kind. Keep each list sorted.
 * - `user`: a person sets it. Add one when no `config.toml` key or
 *   command option can carry the setting.
 * - `internal`: Maia sets it for a child process, a Session or a helper.
 * - `build`: a name baked in at build time, read from no environment at run time.
 * - `test`: a test or development hook; CFG-1d compiles these out of release builds.
 * - `removed`: a variable that no longer selects anything and warns.
 * - `constant`: a quoted `MAIA_` string that is no variable, such as a heredoc
 *   delimiter; nothing reads it from an environment.
 * @type {Required<Omit<Registry, "platform">>}
 */
export const ENVIRONMENT_VARIABLES = {
  build: [
    "MAIA_DESKTOP_BUILD_COMMIT",
    "MAIA_DESKTOP_BUILD_TREE",
    "MAIA_NODE_MANAGED_PI_WORKER_CLOSURE_SHA256",
    "MAIA_NODE_MANAGED_PI_WORKER_ENTRY_SHA256",
    "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_NAME",
    "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_VERSION",
    "MAIA_NODE_PROCESS_HOSTS",
  ],
  constant: ["MAIA_REMOTE_EOF"],
  internal: [
    "MAIA_DESKTOP_PARENT_PIPE",
    "MAIA_DESKTOP_READY_FILE",
    "MAIA_DEV_CHECKOUT_BRANCH",
    "MAIA_DEV_CHECKOUT_COMMIT",
    "MAIA_GATEWAY_API_KEY",
    "MAIA_NODE_ORIGIN",
    "MAIA_PORTS",
    "MAIA_PROCESS_HOST_DENY_READ",
    "MAIA_PROCESS_HOST_FILESYSTEM",
    "MAIA_PROCESS_HOST_SEATBELT_PARAMETERS",
    "MAIA_PROCESS_HOST_SEATBELT_PROFILE",
    "MAIA_SESSION_CREDENTIAL",
    "MAIA_TERMINAL_PANE",
  ],
  removed: ["MAIA_DESKTOP_PROFILE"],
  test: [
    "MAIA_CLI_TEST_NODE_ORIGIN",
    "MAIA_DESKTOP_LIFECYCLE_EXECUTABLE",
    "MAIA_DESKTOP_NODE_DESCRIPTOR_PATH",
    "MAIA_DESKTOP_NODE_EXECUTABLE",
    "MAIA_DESKTOP_REMOTE_LAUNCHER",
    "MAIA_DESKTOP_REMOTE_PROFILE",
    "MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR",
    "MAIA_DESKTOP_SYNC_LAUNCH",
    "MAIA_DESKTOP_SYNC_PROBE",
    "MAIA_DESKTOP_SYNC_SSH",
    "MAIA_INTERACTION_TEST_ID",
    "MAIA_LIFECYCLE_PIPE_FIXTURE",
    "MAIA_LIVE_DICTATION",
    "MAIA_LIVE_VOICE",
    "MAIA_NODE_TEST_CODEX_DRIVER",
    "MAIA_NODE_TEST_CODEX_EXECUTABLE",
    "MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256",
    "MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION",
    "MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE",
    "MAIA_NODE_TEST_DATABASE_ACQUISITION_BARRIER",
    "MAIA_NODE_TEST_EXECUTION_COMMAND",
    "MAIA_NODE_TEST_EXECUTION_DRIVER",
    "MAIA_NODE_TEST_GIT_DRIVER",
    "MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION",
    "MAIA_NODE_TEST_PANEL_DIRECTORY",
    "MAIA_NODE_TEST_PREPARED_CLAIM_BARRIER",
    "MAIA_NODE_TEST_RECONCILE_BARRIER",
    "MAIA_NODE_TEST_RECONCILE_FAILURE",
    "MAIA_NODE_TEST_REPOSITORY_CLEANUP_BARRIER",
    "MAIA_NODE_TEST_STARTUP_BARRIER",
    "MAIA_NODE_TEST_TELEMETRY_WRITE_BARRIER",
    "MAIA_PORTFOLIO_CONTAINER_ID",
    "MAIA_PORTFOLIO_PROJECT_ID",
    "MAIA_PORTFOLIO_SESSION_ID",
    "MAIA_TEST_MODE",
  ],
  user: ["MAIA_HOME", "MAIA_NODE", "MAIA_NO_INPUT", "MAIA_PROFILE"],
};

/**
 * Families: a prefix under which a person picks the names, one variable for
 * each thing they configure, so no list can hold them. Shipped source may
 * hold the prefix and example names under it. A family is not one of the
 * `user` settings and does not count toward `USER_FACING_LIMIT`: Maia runs
 * without any of its names. Each prefix comes from the module that enforces
 * it, here the protocol's rule for a webhook's signing variable.
 */
export const ENVIRONMENT_VARIABLE_FAMILIES = [WEBHOOK_SECRET_ENV_PREFIX];

/** @typedef {Readonly<{ name: string; where: string }>} Read */
/** @typedef {Readonly<{ build?: ReadonlyArray<string>; constant?: ReadonlyArray<string>; internal?: ReadonlyArray<string>; platform?: ReadonlyArray<string>; removed?: ReadonlyArray<string>; test?: ReadonlyArray<string>; user?: ReadonlyArray<string> }>} Registry */

const SELF = "scripts/quality/arch/environment-variables.mjs";
const LAUNCHER = "services/node/scripts/bundle/maia-node-launcher.mjs";
const SOURCE_FOLDERS = ["native", "src", "src-tauri/src"];
const SKIPPED_FOLDERS = new Set([
  ".test-dist",
  "__fixtures__",
  "coverage",
  "__tests__",
  "dist",
  "fixtures",
  "node_modules",
  "target",
  "testing",
]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|rs|[ch])$/u;
const TEST_FILE = /\.(?:bench|e2e|integration|spec|test)\.[cm]?[jt]sx?$/u;
const VARIABLE_LITERAL = /(["'])(MAIA_[A-Z0-9_]+)\1/gu;
const NAME = "[A-Za-z_][A-Za-z0-9_]*";
/** The forms that read one named variable from the environment; group `name` holds it. */
const ENVIRONMENT_READS = [
  // `process.env.X`, not an assignment to it.
  new RegExp(`\\bprocess\\.env\\.(?<name>${NAME})\\b(?!\\s*=(?!=))`, "gu"),
  new RegExp(`\\bprocess\\.env\\[\\s*(["'\`])(?<name>${NAME})\\1\\s*\\]`, "gu"),
  new RegExp(`\\bConfig\\.[A-Za-z]+\\(\\s*(["'])(?<name>${NAME})\\1`, "gu"),
  new RegExp(`\\benv::var(?:_os)?\\(\\s*"(?<name>${NAME})"`, "gu"),
  new RegExp(`\\bgetenv\\(\\s*"(?<name>${NAME})"`, "gu"),
];

/** @param {string} root @param {string} relative @returns {ReadonlyArray<string>} */
const sourceFiles = (root, relative) => {
  const absolute = join(root, relative);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      return SKIPPED_FOLDERS.has(entry.name) ? [] : sourceFiles(root, child);
    }
    return SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name)
      ? [child]
      : [];
  });
};

/**
 * The folders under `relative` a walk reads: none of build output, tests or,
 * where `skipped` names them, the package's own tooling.
 * @param {string} root @param {string} relative @param {ReadonlySet<string>} [skipped]
 * @returns {ReadonlyArray<string>}
 */
const foldersIn = (root, relative, skipped = SKIPPED_FOLDERS) =>
  existsSync(join(root, relative))
    ? readdirSync(join(root, relative), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !skipped.has(entry.name))
        .map((entry) => `${relative}/${entry.name}`)
    : [];

/** The extensions package's folders beside its publishers: its output and its tooling. */
const EXTENSIONS_SKIPPED = new Set([...SKIPPED_FOLDERS, "scripts"]);

/**
 * A package's source folders, and every extension's own folder under its
 * publisher, `extensions/<publisher>/<name>`.
 * @param {string} root @returns {ReadonlyArray<string>}
 */
const shippedSourcePaths = (root) => [
  ...["apps", "packages", "services"].flatMap((group) =>
    foldersIn(root, group).flatMap((workspace) =>
      SOURCE_FOLDERS.flatMap((folder) =>
        sourceFiles(root, `${workspace}/${folder}`),
      ),
    ),
  ),
  ...foldersIn(root, "extensions", EXTENSIONS_SKIPPED)
    .flatMap((publisher) => foldersIn(root, publisher))
    .flatMap((extension) => sourceFiles(root, extension)),
  ...(existsSync(join(root, LAUNCHER)) ? [LAUNCHER] : []),
];

/**
 * The names one line holds: every quoted `MAIA_` string and every name it
 * reads from the environment, each once.
 * @param {string} line
 * @returns {ReadonlyArray<string>}
 */
const namesOfLine = (line) => [
  ...new Set([
    ...[...line.matchAll(VARIABLE_LITERAL)].map((match) => match[2] ?? ""),
    ...ENVIRONMENT_READS.flatMap((form) =>
      [...line.matchAll(form)].map((match) => match.groups?.name ?? ""),
    ),
  ]),
];

/**
 * Every `MAIA_` name that shipped source holds as a string literal, and every
 * name it reads from the environment, with the line of each use.
 * @param {string} root
 * @returns {ReadonlyArray<Read>}
 */
export const readShippedVariables = (root) =>
  shippedSourcePaths(root).flatMap((path) =>
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        namesOfLine(line).map((name) => ({
          name,
          where: `${path}:${String(index + 1)}`,
        })),
      ),
  );

/**
 * The kind of every listed name, and a finding for each name with two kinds.
 * @param {Registry} registry
 * @returns {{ findings: ReadonlyArray<string>; kinds: ReadonlyMap<string, string> }}
 */
const classify = (registry) => {
  /** @type {Map<string, string>} */
  const kinds = new Map();
  /** @type {Array<string>} */
  const findings = [];
  Object.entries(registry).forEach(([kind, names]) => {
    names.forEach((name) => {
      const first = kinds.get(name);
      if (first === undefined) {
        kinds.set(name, kind);
        return;
      }
      findings.push(
        `${SELF}: [listed-twice] ${name} is "${first}" and "${kind}"; keep one kind`,
      );
    });
  });
  return { findings, kinds };
};

/** @param {ReadonlyArray<string>} user @param {number} limit @returns {ReadonlyArray<string>} */
const limitFindings = (user, limit) =>
  user.length > limit
    ? [
        `${SELF}: [user-facing-limit] ${String(user.length)} user-facing variables (${user.join(", ")}), over the limit of ${String(limit)}; move one into a config.toml key, a command option or an existing variable`,
      ]
    : [];

/**
 * The reads that no list holds and no family covers, then each family that
 * nothing reads.
 * @param {Readonly<{
 *   families: ReadonlyArray<string>;
 *   kinds: ReadonlyMap<string, string>;
 *   reads: ReadonlyArray<Read>;
 * }>} input
 * @returns {ReadonlyArray<string>}
 */
const unlistedFindings = ({ families, kinds, reads }) => {
  /** @param {string} name */
  const inFamily = (name) => families.some((prefix) => name.startsWith(prefix));
  const familyFix =
    families.length === 0
      ? ""
      : `; a name a person picks for one of their own things starts with a listed family prefix (${families.join(", ")})`;
  return [
    ...reads
      .filter(({ name }) => !kinds.has(name) && !inFamily(name))
      .map(
        ({ name, where }) =>
          `${where}: [unclassified] ${name} is read from the environment. Add a config key in packages/sdk/src/config/schema.ts and read it with readProfileConfig; a child-process handoff goes under internal in ${SELF}${name.startsWith("MAIA_") ? ", and a test hook under test" : ", and a variable of the platform under PLATFORM_VARIABLES with the reason Maia reads it"}${familyFix}.`,
      ),
    ...families
      .filter((prefix) => !reads.some(({ name }) => name.startsWith(prefix)))
      .map(
        (prefix) =>
          `${SELF}: [stale] the family ${prefix} is listed but no shipped source reads a name under it; delete it from the families`,
      ),
  ];
};

/**
 * Pure: every finding, in a stable order.
 * @param {Readonly<{
 *   families?: ReadonlyArray<string>;
 *   limit?: number;
 *   reads: ReadonlyArray<Read>;
 *   registry: Registry;
 * }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkEnvironmentVariables = ({
  families = [],
  limit = USER_FACING_LIMIT,
  reads,
  registry,
}) => {
  const { findings, kinds } = classify(registry);
  const read = new Set(reads.map(({ name }) => name));
  return [
    ...findings,
    ...unlistedFindings({ families, kinds, reads }),
    ...limitFindings(registry.user ?? [], limit),
    ...Object.entries(registry).flatMap(([kind, names]) =>
      names
        .filter((name) => !read.has(name))
        .map(
          (name) =>
            `${SELF}: [stale] ${name} is listed as "${kind}" but no shipped source reads it; delete it from the list`,
        ),
    ),
  ];
};

/** The registry with the platform's variables as one more kind. */
export const ALL_VARIABLES = {
  ...ENVIRONMENT_VARIABLES,
  platform: Object.keys(PLATFORM_VARIABLES),
};

if (isDirectRun(import.meta.url)) {
  const reads = readShippedVariables(repositoryRoot);
  const findings =
    reads.length === 0
      ? [
          "environment-variables: no shipped source found under apps, extensions, packages and services",
        ]
      : checkEnvironmentVariables({
          families: ENVIRONMENT_VARIABLE_FAMILIES,
          reads,
          registry: ALL_VARIABLES,
        });
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
}
