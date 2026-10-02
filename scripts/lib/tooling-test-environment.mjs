import process from "node:process";

import { gitFixtureLocalEnvironmentVariables } from "./git-fixture-environment.mjs";

/**
 * Preloaded into the tooling test runner and every test process
 * (`node --import` in `pnpm test:tooling`). A Git hook, `git rebase --exec`
 * or an alias exports repository locators such as GIT_DIR and
 * GIT_INDEX_FILE; a tooling test that points product code at a fixture
 * repository would then read, or write, the repository that ran the hook.
 * Product code keeps honoring these variables, because a pre-commit hook
 * must read the index Git hands it; the test processes drop them.
 */

/**
 * Removes the repository-local Git variables (`git rev-parse
 * --local-env-vars`) from an environment, in place.
 * @param {NodeJS.ProcessEnv} environment
 */
export const dropRepositoryGitEnvironment = (environment) => {
  gitFixtureLocalEnvironmentVariables.forEach((name) => {
    Reflect.deleteProperty(environment, name);
  });
};

dropRepositoryGitEnvironment(process.env);
