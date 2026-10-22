import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";

import { repositoryRoot } from "../dev/environment.mjs";
import { gitFixtureLocalEnvironmentVariables } from "../lib/git-fixture-environment.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

import { runHook, timeStep } from "./hook.mjs";

/**
 * Before a push, runs the fast gate (`pnpm check:changed`): format, the lint,
 * documentation and growth policies, and, for the packages the change can
 * affect, lint, typecheck, build and test through the Turborepo cache. CI
 * runs the same checks, so a push it would fail stops here. A push of
 * deletions, tags or nothing skips the gate. A push that fast-forwards a
 * branch the remote already has checks what changed since the remote's
 * commit, which passed this gate on its own push.
 */

/**
 * @typedef {Readonly<{
 *   localRef: string;
 *   localSha: string;
 *   remoteRef: string;
 *   remoteSha?: string;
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
    .flatMap(([localRef, localSha, remoteRef, remoteSha]) =>
      localRef === undefined ||
      localSha === undefined ||
      remoteRef === undefined
        ? []
        : [
            {
              localRef,
              localSha,
              remoteRef,
              ...(remoteSha === undefined ? {} : { remoteSha }),
            },
          ],
    );

const zeroSha = /^0+$/u;

/** @param {ReadonlyArray<RefUpdate>} updates */
const commitPushes = (updates) =>
  updates.filter(
    ({ localSha, remoteRef }) =>
      !zeroSha.test(localSha) && !remoteRef.startsWith("refs/tags/"),
  );

/** @param {ReadonlyArray<RefUpdate>} updates */
export const pushesCommits = (updates) => commitPushes(updates).length > 0;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runRepositoryGit({ arguments: arguments_, cwd: root });

/**
 * The remote commit to check from: set when the push updates one branch
 * from HEAD and fast-forwards it from a commit this clone has. A new branch,
 * a force push or a push of two or more branches checks the whole change.
 * This trusts that the remote's commit passed the gate on its own push; for
 * one pushed with `--no-verify` or from another clone, CI catches what the
 * narrowed gate skips.
 * @param {ReadonlyArray<RefUpdate>} updates @param {string} root
 * @returns {string | undefined}
 */
export const pushedSince = (updates, root) => {
  const [push, ...others] = commitPushes(updates);
  if (push?.remoteSha === undefined || others.length > 0) return;
  const { localSha, remoteSha } = push;
  if (zeroSha.test(remoteSha)) return;
  const head = git(root, ["rev-parse", "HEAD"]).stdout.trim();
  const fastForward =
    git(root, ["merge-base", "--is-ancestor", remoteSha, localSha]).status ===
    0;
  return head === localSha && fastForward ? remoteSha : undefined;
};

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

/** @param {string | undefined} since */
const fastGateStep = (since) =>
  timeStep("Fast gate (pnpm check:changed)", () => {
    const arguments_ = since === undefined ? [] : ["--since", since];
    const result = spawnSync("pnpm", ["check:changed", ...arguments_], {
      cwd: repositoryRoot,
      env: unlocatedEnvironment(process.env),
      stdio: ["ignore", "inherit", "inherit"],
    });
    if (result.error) throw result.error;
    return Promise.resolve(
      result.status === 0
        ? { problems: [] }
        : {
            fix: "fix the failing check above, commit, and push again; pnpm check:changed reruns it",
            problems: ["a check failed; its output is above"],
          },
    );
  });

/** @type {import("./run.mjs").HookRunner} */
export const runPrePush = () =>
  runHook("pre-push", async () => {
    const input = readStandardInput();
    if (!gateNeeded(input)) {
      return { steps: [], summary: "nothing to check (deletions or tags)" };
    }
    const since =
      input instanceof Error
        ? undefined
        : pushedSince(parseRefUpdates(input), repositoryRoot);
    return {
      steps: [await fastGateStep(since)],
      summary:
        since === undefined
          ? "fast gate passed"
          : `fast gate passed for the changes since ${since.slice(0, 8)}`,
    };
  });
