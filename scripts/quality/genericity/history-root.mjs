import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";

/**
 * Every branch of the public repository grows from one root commit, the one
 * `.github/history-root` names. The public repository started over from a
 * rewritten history; an older clone still holds the history from before,
 * with other roots and content that was never published. A history that
 * reaches any other root carries that old history, so the pre-push hook and
 * CI refuse it.
 */

export const historyRootFile = ".github/history-root";

/**
 * How to carry a pre-public branch's own commits onto origin/main without
 * rewriting history. Git refuses a merge of unrelated histories, and allowing
 * it brings in every old file, so the branch's commits are cherry-picked from
 * the old main commit it started from, which this clone cannot name.
 * `--no-merges` skips a merge of the old main, which a cherry-pick refuses,
 * and `--first-parent` keeps to the branch's own line, so the old commits
 * such a merge brought in stay out.
 */
export const prePublicCarry =
  "commit the branch's own commits again on a new branch from origin/main, since a merge would bring the whole old history (git switch -c <new-branch> origin/main, then git cherry-pick --no-commit --no-merges --first-parent <old-base>..<this-branch>, then git commit -S -m \"<message>\"), where <old-base> is the old main commit the branch started from: git merge-base <this-branch> <old-main> while this clone still has the old main, else the commit listed just below the branch's first own commit in git log --first-parent <this-branch>; a branch merged into this one is skipped too, so cherry-pick its commits on their own";

export const historyRootFix = `this branch carries history from before 2 December 2026; ${prePublicCarry}; push that branch`;

/**
 * The root SHA the repository at `root` names, or undefined when it names
 * none: a checkout from before the file existed, or a file that holds no
 * full commit SHA.
 * @param {string} root
 */
export const readHistoryRoot = (root) => {
  const path = join(root, historyRootFile);
  const named = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
  return /^[0-9a-f]{40}$/u.test(named) ? named : undefined;
};

/**
 * Why the clone at `root` cannot check its roots against `expected`, or
 * undefined when it can: a shallow clone shows its cut-off commits as roots.
 * @param {string} root @param {string | undefined} expected
 */
export const historyRootUnverified = (root, expected) => {
  if (expected === undefined) {
    return `${historyRootFile} is missing or holds no commit SHA`;
  }
  const shallow = runRepositoryGit({
    arguments: ["rev-parse", "--is-shallow-repository"],
    cwd: root,
  }).stdout.trim();
  return shallow === "false"
    ? undefined
    : "a shallow clone; fetch the whole history (fetch-depth: 0 in CI)";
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
 * Whether `revision` carries history from before the public root. False when
 * the clone at `root` cannot tell (`historyRootUnverified`).
 * @param {string} root @param {string} revision
 */
export const carriesPrePublicHistory = (root, revision) => {
  const expected = readHistoryRoot(root);
  return (
    expected !== undefined &&
    historyRootUnverified(root, expected) === undefined &&
    foreignRoots(root, revision, expected).length > 0
  );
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
  const unverified = historyRootUnverified(root, expected);
  if (unverified !== undefined || expected === undefined) {
    return { lines: [`unverified: ${unverified ?? ""}`], status: 2 };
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
