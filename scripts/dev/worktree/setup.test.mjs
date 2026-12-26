import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { runCommand, runIsolatedGit } from "../../lib/process.mjs";
import { isolatedGitFixtureEnvironment } from "../../lib/testing/git-fixture-environment.mjs";

import { configureHooks, desktopRustupArguments } from "./setup.mjs";

void test("installs the exact desktop Rust profile and components", () => {
  assert.deepEqual(
    desktopRustupArguments({
      channel: "1.97.1",
      components: ["clippy", "rustfmt"],
      profile: "minimal",
    }),
    [
      "toolchain",
      "install",
      "1.97.1",
      "--profile",
      "minimal",
      "--component",
      "clippy",
      "--component",
      "rustfmt",
    ],
  );
});

/** @param {string} root */
const configureIdentity = (root) => {
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
};

/** @param {string} root */
const initializeRepository = (root) => {
  mkdirSync(root);
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  configureIdentity(root);
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
  const hooks = join(root, ".githooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "pre-commit"),
    "#!/bin/sh\nprintf 'ran\\n' > .hook-ran\n",
  );
  chmodSync(join(hooks, "pre-commit"), 0o755);
  writeFileSync(join(root, "README.md"), "fixture\n");
  runIsolatedGit({
    arguments: ["add", ".githooks", "README.md"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
};

/** @param {string} root */
const assertHookRuns = (root) => {
  runIsolatedGit({
    arguments: ["commit", "--allow-empty", "--quiet", "-m", "hook proof"],
    cwd: root,
  });
  assert.equal(readFileSync(join(root, ".hook-ran"), "utf8"), "ran\n");
};

/**
 * @param {string} directory
 * @param {string} [prefix]
 * @returns {ReadonlyArray<string>}
 */
const listRelativeFiles = (directory, prefix = "") =>
  existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) => {
          const relative =
            prefix === "" ? entry.name : `${prefix}/${entry.name}`;
          if (entry.isDirectory()) {
            return listRelativeFiles(join(directory, entry.name), relative);
          }
          return entry.isFile() ? [relative] : [];
        })
        .sort()
    : [];

/** @param {string} root */
const snapshotGitMetadata = (root) => {
  const gitDirectory = join(root, ".git");
  const referencesDirectory = join(gitDirectory, "refs");
  return {
    config: readFileSync(join(gitDirectory, "config"), "utf8"),
    configSha256: createHash("sha256")
      .update(readFileSync(join(gitDirectory, "config")))
      .digest("hex"),
    head: readFileSync(join(gitDirectory, "HEAD"), "utf8"),
    references: Object.fromEntries(
      listRelativeFiles(referencesDirectory).map((relative) => [
        relative,
        readFileSync(join(referencesDirectory, relative), "utf8"),
      ]),
    ),
    worktrees: listRelativeFiles(join(gitDirectory, "worktrees")),
  };
};

/** @param {{ gitDirectory: string; sentinelRoot: string }} paths
 *  @returns {ReadonlyArray<readonly [string, string]>} */
/**
 * @param {{ gitDirectory: string; sentinelRoot: string }} paths
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
const extraHostileGitEnvironmentEntries = ({ gitDirectory, sentinelRoot }) => [
  ["GIT_ATTR_SOURCE", join(sentinelRoot, ".gitattributes")],
  ["GIT_DEFAULT_HASH", "sha256"],
  ["GIT_DEFAULT_REF_FORMAT", "reftable"],
  ["GIT_EXEC_PATH", join(sentinelRoot, "libexec")],
  ["GIT_TEMPLATE_DIR", join(sentinelRoot, "template")],
  ["GIT_INDEX_FILE", join(gitDirectory, "index")],
];

/**
 * @param {{ gitDirectory: string; sentinelRoot: string }} paths
 * @returns {ReadonlyArray<readonly [string, string]>}
 */
const hostileGitEnvironmentEntries = ({ gitDirectory, sentinelRoot }) => [
  ["GIT_ALTERNATE_OBJECT_DIRECTORIES", join(gitDirectory, "objects")],
  ["GIT_CEILING_DIRECTORIES", sentinelRoot],
  ["GIT_COMMON_DIR", gitDirectory],
  ["GIT_CONFIG", join(gitDirectory, "config")],
  ["GIT_CONFIG_COUNT", "2"],
  ["GIT_CONFIG_GLOBAL", join(gitDirectory, "config")],
  ["GIT_CONFIG_KEY_0", "user.name"],
  ["GIT_CONFIG_KEY_1", "core.bare"],
  ["GIT_CONFIG_NOSYSTEM", "0"],
  ["GIT_CONFIG_PARAMETERS", "'user.name=Injected Through Retained Parameter'"],
  ["GIT_CONFIG_SYSTEM", join(gitDirectory, "config")],
  ["GIT_CONFIG_VALUE_0", "Hostile inherited"],
  ["GIT_CONFIG_VALUE_1", "true"],
  ["GIT_DIR", gitDirectory],
  ["GIT_DISCOVERY_ACROSS_FILESYSTEM", "1"],
  ["GIT_GRAFT_FILE", join(gitDirectory, "info", "grafts")],
  ["GIT_IMPLICIT_WORK_TREE", sentinelRoot],
  ["GIT_INDEX_VERSION", "4"],
  ["GIT_NAMESPACE", "hostile"],
  ["GIT_NO_REPLACE_OBJECTS", "1"],
  ["GIT_OBJECT_DIRECTORY", join(gitDirectory, "objects")],
  ["GIT_PREFIX", "subdir/"],
  ["GIT_REPLACE_REF_BASE", "refs/replace"],
  ["GIT_SHALLOW_FILE", join(gitDirectory, "shallow")],
  ["GIT_WORK_TREE", sentinelRoot],
  ...extraHostileGitEnvironmentEntries({ gitDirectory, sentinelRoot }),
];

/** @param {string} sentinelRoot
 *  @returns {NodeJS.ProcessEnv} */
const hostileGitEnvironment = (sentinelRoot) =>
  hostileGitEnvironmentEntries({
    gitDirectory: join(sentinelRoot, ".git"),
    sentinelRoot,
  }).reduce((environment, [name, value]) => {
    environment[name] = value;
    return environment;
  }, /** @type {NodeJS.ProcessEnv} */ ({}));

/** @param {string} relative */
const siblingModuleUrl = (relative) =>
  pathToFileURL(join(import.meta.dirname, relative)).href;

/** @param {Readonly<{ linked: string; primary: string }>} paths */
const isolationChildProgram = ({ linked, primary }) =>
  [
    `import { chmodSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";`,
    `import { join } from "node:path";`,
    `import { configureHooks } from ${JSON.stringify(siblingModuleUrl("setup.mjs"))};`,
    `import { runIsolatedGit } from ${JSON.stringify(siblingModuleUrl("../../lib/process.mjs"))};`,
    `const primary = ${JSON.stringify(primary)};`,
    `const linked = ${JSON.stringify(linked)};`,
    `mkdirSync(primary);`,
    `runIsolatedGit({ arguments: ["init", "--quiet"], cwd: primary });`,
    `runIsolatedGit({ arguments: ["config", "user.email", "tooling-test@example.invalid"], cwd: primary });`,
    `runIsolatedGit({ arguments: ["config", "user.name", "Maia tooling test"], cwd: primary });`,
    `mkdirSync(join(primary, ".githooks"));`,
    `writeFileSync(join(primary, ".githooks", "pre-commit"), "#!/bin/sh\\nprintf 'ran\\\\n' > .hook-ran\\n");`,
    `chmodSync(join(primary, ".githooks", "pre-commit"), 0o755);`,
    `writeFileSync(join(primary, "README.md"), "fixture\\n");`,
    `runIsolatedGit({ arguments: ["add", ".githooks", "README.md"], cwd: primary });`,
    `runIsolatedGit({ arguments: ["commit", "--quiet", "-m", "fixture"], cwd: primary });`,
    `runIsolatedGit({ arguments: ["worktree", "add", "--quiet", "-b", "linked", linked], cwd: primary });`,
    `const hooksPath = configureHooks({ isolatedGit: true, root: primary });`,
    `runIsolatedGit({ arguments: ["commit", "--allow-empty", "--quiet", "-m", "hook proof"], cwd: linked });`,
    `process.stdout.write(JSON.stringify({ hookRan: readFileSync(join(linked, ".hook-ran"), "utf8"), hooksPath, identity: runIsolatedGit({ arguments: ["config", "--local", "--get", "user.name"], cwd: primary }).trim() }));`,
  ].join("\n");

/**
 * @param {Readonly<{
 *   base: string;
 *   linked: string;
 *   primary: string;
 *   sentinel: string;
 * }>} paths
 */
const runInheritedIsolationChild = ({ base, linked, primary, sentinel }) =>
  runCommand({
    arguments: [
      "--input-type=module",
      "--eval",
      isolationChildProgram({ linked, primary }),
    ],
    command: process.execPath,
    cwd: base,
    environment: {
      ...isolatedGitFixtureEnvironment(),
      ...hostileGitEnvironment(sentinel),
    },
    maximumBufferBytes: 256 * 1024,
    timeoutMilliseconds: 30_000,
  });

void test("configures one relative hooks path for linked worktrees", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-setup-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  const primary = join(base, "primary");
  const linked = join(base, "linked");
  initializeRepository(primary);
  runIsolatedGit({
    arguments: ["worktree", "add", "--quiet", "-b", "linked", linked],
    cwd: primary,
  });

  assert.equal(
    configureHooks({ isolatedGit: true, root: primary }),
    ".githooks",
  );
  assert.equal(
    configureHooks({ isolatedGit: true, root: primary }),
    ".githooks",
  );
  assert.equal(
    runIsolatedGit({
      arguments: ["config", "--local", "--get", "core.hooksPath"],
      cwd: linked,
    }).trim(),
    ".githooks",
  );
  assertHookRuns(linked);
});

/** @param {Readonly<{ primary: string; result: { status: number; stderr: string; stdout: string }; sentinel: string }>} proof */
const assertIsolationProof = ({ primary, result, sentinel }) => {
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.deepEqual(JSON.parse(result.stdout), {
    hookRan: "ran\n",
    hooksPath: ".githooks",
    identity: "Maia tooling test",
  });
  assert.equal(
    existsSync(join(sentinel, ".git", "worktrees", "linked")),
    false,
  );
  assert.match(
    readFileSync(join(primary, ".git", "config"), "utf8"),
    /Maia tooling test/u,
  );
  assert.equal(existsSync(join(primary, ".git", "worktrees", "linked")), true);
};

void test("hostile inherited Git locator variables cannot redirect setup fixtures", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-setup-isolation-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  const sentinel = join(base, "sentinel");
  const primary = join(base, "primary");
  initializeRepository(sentinel);
  const before = snapshotGitMetadata(sentinel);
  const result = runInheritedIsolationChild({
    base,
    linked: join(base, "linked"),
    primary,
    sentinel,
  });
  assertIsolationProof({ primary, result, sentinel });
  assert.deepEqual(snapshotGitMetadata(sentinel), before);
});
