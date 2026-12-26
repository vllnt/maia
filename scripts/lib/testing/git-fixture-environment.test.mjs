import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { devNull } from "node:os";
import process from "node:process";
import test from "node:test";

import {
  gitFixtureAdditionalExactNames,
  gitFixtureBlockedExactNames,
  gitFixtureInjectedEnvironmentEntries,
  gitFixtureLocalEnvironmentVariables,
  isBlockedGitFixtureVariable,
  isolatedGitFixtureEnvironment,
} from "./git-fixture-environment.mjs";

const expectedBlockedExactNames = [
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_ATTR_SOURCE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_SYSTEM",
  "GIT_DEFAULT_HASH",
  "GIT_DEFAULT_REF_FORMAT",
  "GIT_DIR",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_EXEC_PATH",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_INDEX_VERSION",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_TEMPLATE_DIR",
  "GIT_WORK_TREE",
];

const documentedFixtureAuthorityNames = [
  "GIT_ATTR_SOURCE",
  "GIT_DEFAULT_HASH",
  "GIT_DEFAULT_REF_FORMAT",
  "GIT_TEMPLATE_DIR",
];

const installedGitLocalEnvironmentVariables = () => {
  const result = spawnSync("git", ["rev-parse", "--local-env-vars"], {
    encoding: "utf8",
    env: Object.fromEntries([["PATH", process.env.PATH ?? "/usr/bin:/bin"]]),
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout
    .split("\n")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
};

/** @type {ReadonlyArray<readonly [string, string]>} */
const hostileGitFixtureEntries = [
  ["GIT_ALTERNATE_OBJECT_DIRECTORIES", "/sentinel/objects"],
  ["GIT_ATTR_SOURCE", "/sentinel/.gitattributes"],
  ["GIT_CEILING_DIRECTORIES", "/sentinel"],
  ["GIT_COMMON_DIR", "/sentinel/.git"],
  ["GIT_CONFIG", "/sentinel/.git/config"],
  ["GIT_CONFIG_COUNT", "2"],
  ["GIT_CONFIG_GLOBAL", "/sentinel/.git/config"],
  ["GIT_CONFIG_KEY_0", "user.name"],
  ["GIT_CONFIG_KEY_1", "core.bare"],
  ["GIT_CONFIG_NOSYSTEM", "0"],
  ["GIT_CONFIG_PARAMETERS", "'user.name=Injected Through Retained Parameter'"],
  ["GIT_CONFIG_SYSTEM", "/sentinel/.git/config"],
  ["GIT_CONFIG_VALUE_0", "Hostile inherited"],
  ["GIT_CONFIG_VALUE_1", "true"],
  ["GIT_DEFAULT_HASH", "sha256"],
  ["GIT_DEFAULT_REF_FORMAT", "reftable"],
  ["GIT_DIR", "/sentinel/.git"],
  ["GIT_DISCOVERY_ACROSS_FILESYSTEM", "1"],
  ["GIT_EXEC_PATH", "/sentinel/libexec"],
  ["GIT_FUTURE_AUTHORITY_SENTINEL", "/sentinel/future"],
  ["GIT_GRAFT_FILE", "/sentinel/.git/info/grafts"],
  ["GIT_IMPLICIT_WORK_TREE", "/sentinel"],
  ["GIT_INDEX_FILE", "/sentinel/.git/index"],
  ["GIT_INDEX_VERSION", "4"],
  ["GIT_NAMESPACE", "hostile"],
  ["GIT_NO_REPLACE_OBJECTS", "1"],
  ["GIT_OBJECT_DIRECTORY", "/sentinel/.git/objects"],
  ["GIT_PREFIX", "subdir/"],
  ["GIT_REPLACE_REF_BASE", "refs/replace"],
  ["GIT_SHALLOW_FILE", "/sentinel/.git/shallow"],
  ["GIT_SSH", "/sentinel/bin/ssh"],
  ["GIT_SSH_COMMAND", "/sentinel/bin/ssh -F /sentinel/ssh_config"],
  ["GIT_TEMPLATE_DIR", "/sentinel/template"],
  ["GIT_WORK_TREE", "/sentinel"],
  ["HOME", "/tmp/maia-fixture-home"],
  ["LANG", "C"],
  ["PATH", "/usr/bin:/bin"],
];

/** @returns {NodeJS.ProcessEnv} */
const hostileGitFixtureSource = () =>
  hostileGitFixtureEntries.reduce((environment, [name, value]) => {
    environment[name] = value;
    return environment;
  }, /** @type {NodeJS.ProcessEnv} */ ({}));

const assertCoverageAgainstInstalledGit = () => {
  const installed = installedGitLocalEnvironmentVariables();
  assert.deepEqual(
    [...gitFixtureLocalEnvironmentVariables].toSorted(),
    [...installed].toSorted(),
  );
  assert.deepEqual(
    installed.filter((name) => !isBlockedGitFixtureVariable(name)),
    [],
  );
};

void test("denies installed Git local-env-vars and documented fixture authority", () => {
  assertCoverageAgainstInstalledGit();
  assert.equal(
    documentedFixtureAuthorityNames.every((name) =>
      gitFixtureAdditionalExactNames.includes(name),
    ),
    true,
  );
  assert.equal(
    documentedFixtureAuthorityNames.every((name) =>
      isBlockedGitFixtureVariable(name),
    ),
    true,
  );
  assert.deepEqual([...gitFixtureBlockedExactNames], expectedBlockedExactNames);
  assert.equal(isBlockedGitFixtureVariable("GIT_CONFIG_PARAMETERS"), true);
  assert.equal(isBlockedGitFixtureVariable("GIT_CONFIG_KEY_0"), true);
  assert.equal(isBlockedGitFixtureVariable("GIT_CONFIG_VALUE_12"), true);
  assert.equal(
    isBlockedGitFixtureVariable("GIT_FUTURE_AUTHORITY_SENTINEL"),
    true,
  );
  assert.equal(isBlockedGitFixtureVariable("PATH"), false);
  assert.equal(isBlockedGitFixtureVariable("HOME"), false);
});

void test("strips every ambient GIT_* input and injects reviewed fixture values", () => {
  const isolated = isolatedGitFixtureEnvironment(hostileGitFixtureSource());
  assert.equal(isolated.PATH, "/usr/bin:/bin");
  assert.equal(isolated.HOME, "/tmp/maia-fixture-home");
  assert.equal(isolated.LANG, "C");
  assert.deepEqual(
    [...gitFixtureInjectedEnvironmentEntries],
    [
      ["GIT_CONFIG_GLOBAL", devNull],
      ["GIT_CONFIG_NOSYSTEM", "1"],
    ],
  );
  assert.equal(isolated.GIT_CONFIG_GLOBAL, devNull);
  assert.equal(isolated.GIT_CONFIG_NOSYSTEM, "1");
  const retainedGitNames = Object.keys(isolated)
    .filter((name) => name.startsWith("GIT_"))
    .toSorted();
  assert.deepEqual(retainedGitNames, [
    "GIT_CONFIG_GLOBAL",
    "GIT_CONFIG_NOSYSTEM",
  ]);
  assert.equal(isolated.GIT_TEMPLATE_DIR, undefined);
  assert.equal(isolated.GIT_DEFAULT_HASH, undefined);
  assert.equal(isolated.GIT_DEFAULT_REF_FORMAT, undefined);
  assert.equal(isolated.GIT_ATTR_SOURCE, undefined);
  assert.equal(isolated.GIT_FUTURE_AUTHORITY_SENTINEL, undefined);
  assert.equal(isolated.GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(isolated.GIT_CONFIG_KEY_0, undefined);
  assert.equal(isolated.GIT_CONFIG_VALUE_0, undefined);
});
