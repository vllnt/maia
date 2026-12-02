import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

/**
 * Every branch of the public repository grows from one root commit, the one
 * `.github/history-root` names. The public repository started over from a
 * rewritten history; an older clone still holds the history from before,
 * with other roots and content that was never published. A history that
 * reaches any other root carries that old history, so the pre-push hook and
 * CI refuse it.
 */

export const historyRootFile = ".github/history-root";

export const historyRootFix =
  "this branch carries history from before 2 December 2026; rebuild it on origin/main";

/**
 * The root SHA the repository at `root` names, or undefined when it names
 * none (a checkout from before the file existed).
 * @param {string} root
 */
export const readHistoryRoot = (root) => {
  const path = join(root, historyRootFile);
  return existsSync(path) ? readFileSync(path, "utf8").trim() : undefined;
};

/**
 * The root commits, other than `expected`, that `revision` reaches. It reads
 * the whole history, not a range a remote-tracking ref narrows: an old clone's
 * tracking refs still hold the old history, so they would hide its roots.
 * @param {string} root @param {string} revision @param {string} expected
 * @returns {ReadonlyArray<string>}
 */
export const foreignRoots = (root, revision, expected) => {
  const result = runRepositoryGit({
    arguments: ["rev-list", "--max-parents=0", revision],
    cwd: root,
  });
  if (result.status !== 0) {
    throw new Error(`git rev-list failed: ${result.stderr.trim()}`);
  }
  return result.stdout
    .split("\n")
    .filter((sha) => sha !== "" && sha !== expected);
};

/**
 * The lines that describe the foreign roots of one or more histories.
 * @param {ReadonlyArray<string>} roots @param {string} expected
 */
export const describeForeignRoots = (roots, expected) => [
  `${String(roots.length)} root commit(s) other than ${expected.slice(0, 8)} (${historyRootFile}): ${roots
    .slice(0, 5)
    .map((sha) => sha.slice(0, 8))
    .join(", ")}${roots.length > 5 ? ", …" : ""}`,
];

/**
 * The CI check: exit 1 when `revision` reaches another root, 2 when this
 * clone cannot tell (a shallow clone shows its cut-off commits as roots, or
 * the repository names no root).
 * @param {string} root @param {string} revision
 * @returns {Readonly<{ lines: ReadonlyArray<string>; status: 0 | 1 | 2 }>}
 */
export const checkHistoryRoot = (root, revision) => {
  const expected = readHistoryRoot(root);
  if (expected === undefined) {
    return { lines: [`unverified: ${historyRootFile} is missing`], status: 2 };
  }
  const shallow = runRepositoryGit({
    arguments: ["rev-parse", "--is-shallow-repository"],
    cwd: root,
  }).stdout.trim();
  if (shallow !== "false") {
    return {
      lines: ["unverified: a shallow clone; check out with fetch-depth: 0"],
      status: 2,
    };
  }
  const roots = foreignRoots(root, revision, expected);
  return roots.length === 0
    ? { lines: [`${revision} is rooted at ${expected.slice(0, 8)}`], status: 0 }
    : {
        lines: [...describeForeignRoots(roots, expected), historyRootFix],
        status: 1,
      };
};

if (isDirectRun(import.meta.url)) {
  const { lines, status } = checkHistoryRoot(
    repositoryRoot,
    process.argv[2] ?? "HEAD",
  );
  (status === 0 ? console.log : console.error)(lines.join("\n"));
  process.exitCode = status;
}
