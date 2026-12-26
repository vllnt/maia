import { devNull } from "node:os";
import process from "node:process";

/**
 * Names reported by `git rev-parse --local-env-vars` on supported Git.
 * Tests compare this documented set to the installed Git so the surface
 * cannot go stale without a failing check. The sanitizer itself does not
 * spawn Git; coverage is a deny-all `GIT_*` prefix plus this exact set.
 */
export const gitFixtureLocalEnvironmentVariables = Object.freeze([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

/**
 * Documented locator, config, attribute, template, hash, ref-format,
 * executable, transport, and namespace names Git honors that
 * `--local-env-vars` omits. Indexed `GIT_CONFIG_KEY_n` /
 * `GIT_CONFIG_VALUE_n` remain a separate pattern. The sanitizer also
 * rejects every `GIT_*` prefix so a later Git name stays blocked.
 */
export const gitFixtureAdditionalExactNames = Object.freeze([
  "GIT_ATTR_SOURCE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_SYSTEM",
  "GIT_DEFAULT_HASH",
  "GIT_DEFAULT_REF_FORMAT",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_EXEC_PATH",
  "GIT_INDEX_VERSION",
  "GIT_NAMESPACE",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_TEMPLATE_DIR",
]);

export const gitFixtureBlockedExactNames = Object.freeze(
  [
    ...new Set([
      ...gitFixtureLocalEnvironmentVariables,
      ...gitFixtureAdditionalExactNames,
    ]),
  ].toSorted((left, right) => left.localeCompare(right)),
);

/**
 * Reviewed fixture-safe values injected after the helper drops every
 * ambient `GIT_*` input. A fixture process may observe these names.
 *
 * @type {ReadonlyArray<readonly [string, string]>}
 */
export const gitFixtureInjectedEnvironmentEntries = Object.freeze([
  ["GIT_CONFIG_GLOBAL", devNull],
  ["GIT_CONFIG_NOSYSTEM", "1"],
]);

const blockedExactNames = new Set(gitFixtureBlockedExactNames);
const indexedConfigPattern = /^GIT_CONFIG_(?:KEY|VALUE)_[0-9]+$/u;

/** @param {string} name */
export const isBlockedGitFixtureVariable = (name) =>
  name.startsWith("GIT_") ||
  blockedExactNames.has(name) ||
  indexedConfigPattern.test(name);

/** @param {readonly [string, string | undefined]} entry */
const isKeepableGitFixtureEntry = (entry) =>
  typeof entry[1] === "string" && !isBlockedGitFixtureVariable(entry[0]);

/**
 * Builds a least-authority environment for disposable Git fixtures.
 * The helper drops every inherited or caller-supplied `GIT_*` name,
 * including template, hash, ref-format, attribute, hook, executable,
 * and transport selectors. It then injects the reviewed fixture-safe
 * config isolators. Product Git operations must not use this helper.
 *
 * @param {Readonly<NodeJS.ProcessEnv>} [source]
 * @returns {NodeJS.ProcessEnv}
 */
export const isolatedGitFixtureEnvironment = (source = process.env) =>
  Object.fromEntries([
    ...Object.entries(source).filter((entry) =>
      isKeepableGitFixtureEntry(entry),
    ),
    ...gitFixtureInjectedEnvironmentEntries,
  ]);
