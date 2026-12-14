import { spawnSync } from "node:child_process";
import console from "node:console";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { runRepositoryGit } from "../../lib/process.mjs";
import { restrictWriteAccess } from "../../lib/write-access.mjs";
import {
  buildCheckout,
  throwIfInterrupted,
  withInterruptCleanup,
} from "../collect/index.mjs";

/**
 * The base side of `pnpm metrics:compare`: a detached linked worktree under
 * the system temp directory, installed from the shared pnpm store and built
 * through this checkout's Turborepo cache, then removed.
 */

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitChecked = (root, arguments_) => {
  const result = runRepositoryGit({ arguments: arguments_, cwd: root });
  if (result.status !== 0) {
    throw new Error(
      `git ${arguments_.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`,
    );
  }
  return result.stdout.trim();
};

/** @param {string} root @param {string} reference @returns {string} the commit */
export const resolveCommit = (root, reference) =>
  gitChecked(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${reference}^{commit}`,
  ]);

/**
 * The default base: where HEAD left origin/main, or the parent of HEAD when
 * HEAD is on origin/main.
 * @param {string} root
 */
export const defaultBase = (root) => {
  const head = resolveCommit(root, "HEAD");
  const result = runRepositoryGit({
    arguments: ["merge-base", "HEAD", "origin/main"],
    cwd: root,
  });
  if (result.status !== 0) {
    throw new Error("origin/main is unavailable; pass --base <ref>.");
  }
  const mergeBase = result.stdout.trim();
  return mergeBase === head ? resolveCommit(root, "HEAD~1") : mergeBase;
};

/** @param {string} root @param {string} commit @returns {string} the worktree path */
export const addBaseWorktree = (root, commit) => {
  const path = mkdtempSync(
    join(tmpdir(), `maia-metrics-base-${commit.slice(0, 12)}-`),
  );
  gitChecked(root, ["worktree", "add", "--detach", "--quiet", path, commit]);
  return path;
};

/** @param {string} root @param {string} path */
export const removeBaseWorktree = (root, path) => {
  runRepositoryGit({
    arguments: ["worktree", "remove", "--force", path],
    cwd: root,
  });
  rmSync(path, { force: true, recursive: true });
  runRepositoryGit({ arguments: ["worktree", "prune"], cwd: root });
};

/**
 * Runs `work` in a temporary worktree of `commit` and removes the worktree
 * afterwards, also after Ctrl-C (an interrupted child throws, see
 * collect/interrupt.mjs), unless `keep` asks to keep it.
 * @template T
 * @param {Readonly<{ commit: string; keep: boolean; root: string }>} worktree
 * @param {(path: string) => T} work
 * @returns {T}
 */
export const withBaseWorktree = ({ commit, keep, root }, work) => {
  const path = addBaseWorktree(root, commit);
  try {
    return withInterruptCleanup(() => work(path));
  } finally {
    if (keep) console.info(`Base worktree kept at ${path}`);
    else removeBaseWorktree(root, path);
  }
};

/** @param {string} cwd @param {ReadonlyArray<string>} arguments_ */
const pnpm = (cwd, arguments_) => {
  const result = spawnSync("pnpm", arguments_, { cwd, stdio: "inherit" });
  throwIfInterrupted(result);
  return result.status === 0;
};

/**
 * Installs offline from the shared store (online when the store lacks a
 * package) and builds through `cacheDirectory`, so unchanged packages are
 * cache hits. Install and build run under umask 022 and the checkout loses
 * group and world write access before the build, which the Node build
 * requires of its managed Pi worker package whatever the caller's umask.
 * @param {string} path
 * @param {Readonly<{ build: boolean; cacheDirectory: string }>} options
 */
export const prepareBaseWorktree = (path, { build, cacheDirectory }) => {
  const install = ["install", "--frozen-lockfile", "--ignore-scripts"];
  const callerMask = process.umask(0o022);
  try {
    if (
      !pnpm(path, [...install, "--offline"]) &&
      !pnpm(path, [...install, "--prefer-offline"])
    ) {
      throw new Error(`pnpm install failed in ${path}.`);
    }
    restrictWriteAccess(path);
    if (build) buildCheckout(path, [`--cache-dir=${cacheDirectory}`]);
  } finally {
    process.umask(callerMask);
  }
};
