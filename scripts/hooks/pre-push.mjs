import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

import { repositoryRoot } from "../dev/environment.mjs";
import { gitFixtureLocalEnvironmentVariables } from "../lib/git-fixture-environment.mjs";

import { runHook, timeStep } from "./hook.mjs";

/**
 * Before a push, runs the quality gate (`pnpm check:quality`): format, the
 * lint and documentation policies, and lint, typecheck and build through the
 * Turborepo cache, so unchanged packages are cache hits. Tests stay in CI and
 * `pnpm check:changed`. A push of deletions, tags or nothing skips the gate.
 */

/**
 * @typedef {Readonly<{
 *   localRef: string;
 *   localSha: string;
 *   remoteRef: string;
 * }>} RefUpdate
 */

/**
 * Git writes one `<local ref> <local sha> <remote ref> <remote sha>` line
 * per updated ref on standard input.
 * @param {string} input
 * @returns {ReadonlyArray<RefUpdate>}
 */
export const parseRefUpdates = (input) =>
  input
    .split("\n")
    .map((line) => line.trim().split(" "))
    .flatMap(([localRef, localSha, remoteRef]) =>
      localRef === undefined ||
      localSha === undefined ||
      remoteRef === undefined
        ? []
        : [{ localRef, localSha, remoteRef }],
    );

/** @param {ReadonlyArray<RefUpdate>} updates */
export const pushesCommits = (updates) =>
  updates.some(
    ({ localSha, remoteRef }) =>
      !/^0+$/u.test(localSha) && !remoteRef.startsWith("refs/tags/"),
  );

/**
 * Whether to run the gate. A read error runs it: an unknown push must not
 * pass unchecked.
 * @param {string | Error} input
 */
export const gateNeeded = (input) =>
  input instanceof Error || pushesCommits(parseRefUpdates(input));

/** Standard input, or the error that kept Git's ref list from us. */
const readStandardInput = () => {
  try {
    return readFileSync(0, "utf8");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

/**
 * Git exports repository locators such as GIT_DIR to hooks. Tools the gate
 * runs may create their own fixture repositories, so the locators must not
 * reach them; Git still finds this repository from the working directory.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
export const unlocatedEnvironment = (environment) =>
  Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !gitFixtureLocalEnvironmentVariables.includes(name),
    ),
  );

const qualityGateStep = () =>
  timeStep("Quality gate (pnpm check:quality)", () => {
    const result = spawnSync("pnpm", ["check:quality"], {
      cwd: repositoryRoot,
      env: unlocatedEnvironment(process.env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    return Promise.resolve(
      result.status === 0
        ? { problems: [] }
        : {
            fix: "fix the failing check above, commit, and push again; pnpm check:quality reruns it",
            problems: ["a check failed; its output is above"],
          },
    );
  });

/** @type {import("./run.mjs").HookRunner} */
export const runPrePush = () =>
  runHook("pre-push", async () => {
    if (!gateNeeded(readStandardInput())) {
      return { steps: [], summary: "nothing to check (deletions or tags)" };
    }
    return {
      steps: [await qualityGateStep()],
      summary: "quality gate passed",
    };
  });
