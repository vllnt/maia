import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { gitFixtureInjectedEnvironmentEntries } from "./git-fixture-environment.mjs";
import {
  initializeFixtureRepository,
  runCommand,
  runIsolatedGit,
} from "./process.mjs";
import { dropRepositoryGitEnvironment } from "./tooling-test-environment.mjs";

const preload = fileURLToPath(
  new URL("tooling-test-environment.mjs", import.meta.url),
);
const stagedFiles = new URL("../hooks/staged-files.mjs", import.meta.url);

/** A repository with one staged file. @param {string} root @param {string} name */
const repositoryWithStagedFile = (root, name) => {
  mkdirSync(root);
  initializeFixtureRepository(root);
  writeFileSync(join(root, name), `${name}\n`);
  runIsolatedGit({ arguments: ["add", name], cwd: root });
  return root;
};

/**
 * A test that reads its own fixture's index through the pre-commit hook's
 * staged-file reader, as the hook tests do.
 */
const sentinel = `
import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { readStagedFiles } from ${JSON.stringify(stagedFiles.href)};
test("reads the fixture's own index", () => {
  const root = process.env.MAIA_SENTINEL_FIXTURE ?? "";
  assert.deepEqual(readStagedFiles(root).map(({ path }) => path), ["fixture.txt"]);
});
`;

/** @param {string} base @param {ReadonlyArray<string>} preloadArguments */
const runSentinel = (base, preloadArguments) => {
  const hook = join(base, "hook");
  return runCommand({
    arguments: [...preloadArguments, "--test", join(base, "sentinel.test.mjs")],
    command: process.execPath,
    cwd: base,
    environment: {
      ...Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
      // What Git exports to a hook in another repository.
      ["GIT_DIR"]: join(hook, ".git"),
      ["GIT_INDEX_FILE"]: join(hook, ".git", "index"),
      ["MAIA_SENTINEL_FIXTURE"]: join(base, "fixture"),
      ["NODE_TEST_CONTEXT"]: undefined,
    },
    maximumBufferBytes: 1024 * 1024,
    timeoutMilliseconds: 30_000,
  });
};

void test("tests run under a Git hook act on their own fixture once the preload drops its locators", (context) => {
  const base = mkdtempSync(join(tmpdir(), "maia-tooling-environment-"));
  context.after(() => {
    rmSync(base, { force: true, recursive: true });
  });
  repositoryWithStagedFile(join(base, "hook"), "hook.txt");
  repositoryWithStagedFile(join(base, "fixture"), "fixture.txt");
  writeFileSync(join(base, "sentinel.test.mjs"), sentinel);

  const leaking = runSentinel(base, []);
  assert.notEqual(leaking.status, 0, "the sentinel must see the leak");
  assert.match(leaking.stdout + leaking.stderr, /hook\.txt/u);

  const isolated = runSentinel(base, ["--import", preload]);
  assert.equal(isolated.status, 0, isolated.stdout + isolated.stderr);
});

void test("drops exactly the repository-local Git variables", () => {
  /** @type {NodeJS.ProcessEnv} */
  const environment = {
    ["GIT_AUTHOR_NAME"]: "kept",
    ["GIT_DIR"]: "/elsewhere/.git",
    ["GIT_INDEX_FILE"]: "/elsewhere/.git/index",
    ["GIT_WORK_TREE"]: "/elsewhere",
    ["PATH"]: "/bin",
  };
  dropRepositoryGitEnvironment(environment);
  assert.deepEqual(environment, {
    ["GIT_AUTHOR_NAME"]: "kept",
    ["PATH"]: "/bin",
  });
});
