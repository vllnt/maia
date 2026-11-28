import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import {
  COMPILE_CACHE_ALIAS,
  DEPRECATED_VARIABLES,
  DEPRECATED_VARIABLES_CANARY_LINE,
} from "../../packages/agent/src/config/deprecated-variables.ts";
import { WEBHOOK_SECRET_ENV_PREFIX } from "../../packages/protocol/src/webhooks/policy.ts";
import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runChecked } from "../lib/process.mjs";

/**
 * Environment variable lint (CFG-1b): a person runs Maia with no environment
 * variables, and at most `USER_FACING_LIMIT` Maia variables are ever theirs to
 * set. The list below holds every `MAIA_` name that shipped source holds as a
 * quoted string, under one kind, so a new variable cannot arrive unseen. A
 * finding reads `file:line: [rule] message`, names the fix, and any finding
 * exits 1. The rules:
 *
 * - `unclassified`: a shipped source reads a name that the list does not hold
 *   and no family covers.
 * - `user-facing-limit`: more than `USER_FACING_LIMIT` names are `user`.
 * - `listed-twice`: a name has two kinds, or is a deprecated alias that the
 *   list holds as well.
 * - `stale`: the list holds a name, or a family, that no shipped source reads.
 * - `expired-alias`: a deprecated alias is still listed after the last canary
 *   that reads it, per the newest canary tag of the clone.
 *
 * Shipped source is the `src` of every app, package and service, the Desktop
 * `src-tauri/src` and the Node launcher; test files and `testing` and
 * `fixtures` folders are not shipped source. The standard network variables (`HTTPS_PROXY`,
 * `NO_PROXY`, `NODE_EXTRA_CA_CERTS`) and the platform's own (`HOME`, `PATH`,
 * `XDG_STATE_HOME`) belong to the platform, not to Maia, and are not counted.
 * The aliases of the keys that moved into `[node]` come from the one list the
 * Node reads, `DEPRECATED_VARIABLES`, and are not counted either.
 */

export const USER_FACING_LIMIT = 5;

/**
 * Every other `MAIA_` name, by kind. Keep each list sorted.
 * - `user`: a person sets it. Add one when no `config.toml` key or
 *   command option can carry the setting.
 * - `internal`: Maia sets it for a child process, a Session or a helper.
 * - `build`: a name baked in at build time, read from no environment at run time.
 * - `test`: a test or development hook; CFG-1d compiles these out of release builds.
 * - `removed`: a variable that no longer selects anything and warns.
 * @type {Required<Registry>}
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
  internal: [
    "MAIA_DESKTOP_PARENT_PIPE",
    "MAIA_DESKTOP_READY_FILE",
    "MAIA_GATEWAY_API_KEY",
    "MAIA_NODE_ORIGIN",
    "MAIA_PORTS",
    "MAIA_PROCESS_HOST_DENY_READ",
    "MAIA_PROCESS_HOST_FILESYSTEM",
    "MAIA_REMOTE_EOF",
    "MAIA_SESSION_CREDENTIAL",
    "MAIA_TERMINAL_PANE",
  ],
  removed: ["MAIA_DESKTOP_PROFILE"],
  test: [
    "MAIA_CLI_TEST_NODE_ORIGIN",
    "MAIA_CLI_TEST_RUNTIME_ROOT",
    "MAIA_DESKTOP_LIFECYCLE_EXECUTABLE",
    "MAIA_DESKTOP_NODE_DESCRIPTOR_PATH",
    "MAIA_DESKTOP_NODE_EXECUTABLE",
    "MAIA_DESKTOP_REMOTE_LAUNCHER",
    "MAIA_DESKTOP_REMOTE_PROFILE",
    "MAIA_DESKTOP_STATUS_TEST_DESCRIPTOR",
    "MAIA_INTERACTION_TEST_ID",
    "MAIA_LIFECYCLE_PIPE_FIXTURE",
    "MAIA_LIVE_DICTATION",
    "MAIA_LIVE_VOICE",
    "MAIA_NODE_TEST_PANEL_DIRECTORY",
    "MAIA_NODE_TEST_RUNTIME_ROOT",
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
/** @typedef {Readonly<{ lastCanary: number; variable: string }>} Alias */
/** @typedef {Readonly<{ line: string; sequence: number }>} Newest */
/** @typedef {Readonly<{ build?: ReadonlyArray<string>; internal?: ReadonlyArray<string>; removed?: ReadonlyArray<string>; test?: ReadonlyArray<string>; user?: ReadonlyArray<string> }>} Registry */

const SELF = "scripts/quality/environment-variables.mjs";
const LAUNCHER = "services/node/scripts/maia-node-launcher.mjs";
const SOURCE_FOLDERS = ["src", "src-tauri/src"];
const SKIPPED_FOLDERS = new Set([
  ".test-dist",
  "__fixtures__",
  "__tests__",
  "dist",
  "fixtures",
  "node_modules",
  "target",
  "testing",
]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|rs)$/u;
const TEST_FILE = /\.(?:bench|e2e|integration|spec|test)\.[cm]?[jt]sx?$/u;
const VARIABLE_LITERAL = /(["'])(MAIA_[A-Z0-9_]+)\1/gu;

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

/** @param {string} root @returns {ReadonlyArray<string>} */
const shippedSourcePaths = (root) => [
  ...["apps", "packages", "services"].flatMap((group) =>
    existsSync(join(root, group))
      ? readdirSync(join(root, group), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) =>
            SOURCE_FOLDERS.flatMap((folder) =>
              sourceFiles(root, `${group}/${entry.name}/${folder}`),
            ),
          )
      : [],
  ),
  ...(existsSync(join(root, LAUNCHER)) ? [LAUNCHER] : []),
];

/**
 * Every `MAIA_` name that shipped source holds as a string literal, with the
 * line of each use.
 * @param {string} root
 * @returns {ReadonlyArray<Read>}
 */
export const readShippedVariables = (root) =>
  shippedSourcePaths(root).flatMap((path) =>
    readFileSync(join(root, path), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        [...line.matchAll(VARIABLE_LITERAL)].map((match) => ({
          name: match[2] ?? "",
          where: `${path}:${String(index + 1)}`,
        })),
      ),
  );

/** The aliases the Node still lists, from the lists the Node reads. */
export const deprecatedAliases = () => [
  COMPILE_CACHE_ALIAS,
  ...DEPRECATED_VARIABLES,
];

export const deprecatedVariableNames = () =>
  deprecatedAliases().map(({ variable }) => variable);

const ALIASES = "packages/agent/src/config/deprecated-variables.ts";
const CANARY_TAG = /^v(\d+)\.(\d+)\.(\d+)-canary\.([1-9]\d*)$/u;

/**
 * The newest canary that the clone's tags name, by number rather than by
 * text (canary.10 follows canary.9), or undefined when it has none: a shallow
 * checkout fetches no tags, and the check then has nothing to compare.
 * @param {string} root
 * @returns {Newest | undefined}
 */
export const newestCanary = (root) => {
  const newest = runChecked({
    arguments: ["tag", "--list", "v*-canary.*"],
    command: "git",
    cwd: root,
  })
    .split("\n")
    .flatMap((tag) => {
      const match = CANARY_TAG.exec(tag.trim());
      return match === null ? [] : [match.slice(1).map(Number)];
    })
    .toSorted(
      (left, right) =>
        (left[0] ?? 0) - (right[0] ?? 0) ||
        (left[1] ?? 0) - (right[1] ?? 0) ||
        (left[2] ?? 0) - (right[2] ?? 0) ||
        (left[3] ?? 0) - (right[3] ?? 0),
    )
    .at(-1);
  return newest === undefined
    ? undefined
    : { line: newest.slice(0, 3).join("."), sequence: newest[3] ?? 0 };
};

/**
 * A finding for each alias that outlived its last canary: the newest canary is
 * after it, so the Node ignores the alias and its entry and reads can go. A
 * canary of another line ends every alias, as the Node ignores them there.
 * @param {{ aliases: ReadonlyArray<Alias>; newest: Newest | undefined }} input
 */
export const expiredAliases = ({ aliases, newest }) =>
  newest === undefined
    ? []
    : aliases
        .filter(
          ({ lastCanary }) =>
            newest.line !== DEPRECATED_VARIABLES_CANARY_LINE ||
            newest.sequence > lastCanary,
        )
        .map(
          ({ lastCanary, variable }) =>
            `${ALIASES}: [expired-alias] ${variable} was read up to canary ${String(lastCanary)} of the ${DEPRECATED_VARIABLES_CANARY_LINE} line and ${newest.line}-canary.${String(newest.sequence)} is out; delete its entry and the code that reads it, and its row in docs/getting-started/node-settings.mdx`,
        );

/**
 * The kind of every listed name, and a finding for each name with two kinds.
 * @param {Registry} registry @param {ReadonlyArray<string>} deprecated
 * @returns {{ findings: ReadonlyArray<string>; kinds: ReadonlyMap<string, string> }}
 */
const classify = (registry, deprecated) => {
  /** @type {Map<string, string>} */
  const kinds = new Map(deprecated.map((name) => [name, "deprecated"]));
  /** @type {Array<string>} */
  const findings = [];
  Object.entries(registry).forEach(([kind, names]) => {
    names.forEach((name) => {
      const first = kinds.get(name);
      if (first === undefined) {
        kinds.set(name, kind);
        return;
      }
      const fix =
        first === "deprecated"
          ? ", and delete it from the list: the Node's deprecated aliases are listed once, in DEPRECATED_VARIABLES"
          : "";
      findings.push(
        `${SELF}: [listed-twice] ${name} is "${first}" and "${kind}"; keep one kind${fix}`,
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
          `${where}: [unclassified] ${name} is read but not listed in ${SELF}; a setting a person chooses belongs in config.toml, so list it as "internal" or "build" when Maia alone sets it, and as "test" for a test hook${familyFix}`,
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
 *   deprecated: ReadonlyArray<string>;
 *   families?: ReadonlyArray<string>;
 *   limit?: number;
 *   reads: ReadonlyArray<Read>;
 *   registry: Registry;
 * }>} input
 * @returns {ReadonlyArray<string>}
 */
export const checkEnvironmentVariables = ({
  deprecated,
  families = [],
  limit = USER_FACING_LIMIT,
  reads,
  registry,
}) => {
  const { findings, kinds } = classify(registry, deprecated);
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

if (isDirectRun(import.meta.url)) {
  const reads = readShippedVariables(repositoryRoot);
  const findings =
    reads.length === 0
      ? [
          "environment-variables: no shipped source found under apps, packages and services",
        ]
      : [
          ...checkEnvironmentVariables({
            deprecated: deprecatedVariableNames(),
            families: ENVIRONMENT_VARIABLE_FAMILIES,
            reads,
            registry: ENVIRONMENT_VARIABLES,
          }),
          ...expiredAliases({
            aliases: deprecatedAliases(),
            newest: newestCanary(repositoryRoot),
          }),
        ];
  findings.forEach((message) => {
    console.error(message);
  });
  if (findings.length > 0) process.exitCode = 1;
}
