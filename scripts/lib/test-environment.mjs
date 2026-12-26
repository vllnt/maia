import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import {
  isTemporaryDirectoryOwned,
  makeTemporaryDirectory,
} from "./temporary-directory.mjs";
import { isBlockedGitFixtureVariable } from "./testing/git-fixture-environment.mjs";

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
 *   exits or a signal ends it, so no test reads or writes a real `~/.maia`.
 * - TMPDIR points at a new temporary directory too, and a process that
 *   leaves an entry there fails and names it: a test removes the folders it
 *   makes. The directory still goes when the process exits, so a leak never
 *   fills the host's /tmp, whose inodes a stream of leaked folders used up.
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
 * Points MAIA_HOME at a new temporary directory, removed on exit, SIGINT and
 * SIGTERM.
 * @param {NodeJS.ProcessEnv} environment
 * @returns {{ path: string, remove: () => void }} the directory
 */
export const useThrowawayMaiaHome = (environment) => {
  const home = makeTemporaryDirectory(join(tmpdir(), "maia-test-home-"));
  environment.MAIA_HOME = home.path;
  return home;
};

/**
 * Caches that tools keep in TMPDIR under one name and reuse, so a test that
 * ran them did not leave one by mistake: Node's compile cache, which every
 * `npm` call makes, and the cache of jiti, the TypeScript loader of the Pi
 * kernel (`@earendil-works/pi-coding-agent`).
 */
const SHARED_CACHES = new Set(["jiti", "node-compile-cache"]);

/**
 * Points TMPDIR at a new temporary directory. At exit the process fails when
 * it left anything there other than a shared cache or a
 * `makeTemporaryDirectory` folder, which already has its removal registered.
 * The check runs before the directory goes, so a leak shows once and does not
 * outlive the process.
 * @param {NodeJS.ProcessEnv} environment
 */
const useCheckedTemporaryDirectory = (environment) => {
  const directory = makeTemporaryDirectory(join(tmpdir(), "maia-test-tmp-"));
  environment.TMPDIR = directory.path;
  process.prependOnceListener("exit", () => {
    const left = readdirSync(directory.path).filter(
      (name) =>
        !SHARED_CACHES.has(name) &&
        !isTemporaryDirectoryOwned(join(directory.path, name)),
    );
    if (left.length === 0) return;
    process.stderr.write(
      `${process.argv[1] ?? "A test process"} left ${String(left.length)} ` +
        `entries in TMPDIR: ${left.join(", ")}\n`,
    );
    process.exitCode = 1;
  });
};

dropGitEnvironment(process.env);
// MAIA_HOME first: it lives beside the checked directory, not inside it.
useThrowawayMaiaHome(process.env);
useCheckedTemporaryDirectory(process.env);
