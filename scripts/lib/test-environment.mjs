import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { isBlockedGitFixtureVariable } from "./git-fixture-environment.mjs";

/**
 * The hermetic environment of every `node:test` suite: `pnpm test:tooling`
 * and the package test scripts preload this module (`node --import`), so it
 * runs in the test runner and again in each test process before any test.
 *
 * - Every `GIT_*` variable goes. A Git hook, `git rebase --exec` or an alias
 *   exports GIT_DIR, GIT_INDEX_FILE and similar; a test that points tooling
 *   at a fixture repository would otherwise read, or write, the repository
 *   that ran the hook. Product code keeps honoring these variables, because
 *   a pre-commit hook must read the index Git hands it.
 * - MAIA_HOME points at a new temporary directory, removed when the process
 *   exits, so no test reads or writes a real `~/.maia`.
 */

/**
 * Removes every `GIT_*` variable from an environment, in place.
 * @param {NodeJS.ProcessEnv} environment
 */
export const dropGitEnvironment = (environment) => {
  Object.keys(environment)
    .filter((name) => isBlockedGitFixtureVariable(name))
    .forEach((name) => {
      Reflect.deleteProperty(environment, name);
    });
};

/**
 * Points MAIA_HOME at a new temporary directory and registers its removal.
 * @param {NodeJS.ProcessEnv} environment
 * @param {(cleanup: () => void) => void} onExit
 * @returns {string} the directory
 */
export const useThrowawayMaiaHome = (environment, onExit) => {
  const home = mkdtempSync(join(tmpdir(), "maia-test-home-"));
  environment.MAIA_HOME = home;
  onExit(() => {
    rmSync(home, { force: true, recursive: true });
  });
  return home;
};

dropGitEnvironment(process.env);
useThrowawayMaiaHome(process.env, (cleanup) => {
  process.once("exit", cleanup);
});
