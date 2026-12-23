import { spawnSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
 * collect/checks/interrupt.mjs), unless `keep` asks to keep it.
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
 * The exact Node release a `package.json` pins in `engines.node`, as
 * `24.22.1`: at most one leading `v`, no leading zero, each part a safe
 * integer. A range, any other spelling or a missing field gives none.
 * @param {string} manifest the file's text
 */
const exactNodePin = (manifest) => {
  /** @type {unknown} */
  const parsed = JSON.parse(manifest);
  const engines =
    typeof parsed === "object" && parsed !== null && "engines" in parsed
      ? parsed.engines
      : undefined;
  const node =
    typeof engines === "object" && engines !== null && "node" in engines
      ? engines.node
      : undefined;
  if (typeof node !== "string") return;
  const parts = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u
    .exec(node.trim())
    ?.slice(1);
  if (parts?.every((part) => Number.isSafeInteger(Number(part))) !== true)
    return;
  return parts.join(".");
};

/**
 * The exact Node release a `package.json` pins, unless the running Node
 * matches it, as before a change that moves the pin; a range or no pin
 * gives none.
 * @param {string} manifest the file's text
 */
export const otherNodePin = (manifest) => {
  const pin = exactNodePin(manifest);
  return pin === process.versions.node ? undefined : pin;
};

/**
 * The exact Node release `commit`'s root `package.json` pins, unless the
 * running Node matches it, read before the base worktree and the base
 * cache. A manifest Git cannot read throws, so a failed read never passes
 * for a base with no pin.
 * @param {string} root @param {string} commit
 */
export const commitOtherNodePin = (root, commit) =>
  otherNodePin(gitChecked(root, ["show", `${commit}:package.json`]));

/**
 * What the report says about a base that pins another Node.
 * @param {string} pin @param {boolean} installed whether pnpm installed the base
 */
export const baseRuntimeNote = (pin, installed) =>
  `the base pins Node ${pin} and was measured under Node ${process.versions.node}, the candidate's, ${installed ? "with engine-strict off for its install" : "without installing it"}`;

/**
 * Installs offline from the shared store (online when the store lacks a
 * package) and builds through `cacheDirectory`, so unchanged packages are
 * cache hits. Install and build run under umask 022 and the checkout loses
 * group and world write access before the build, which the Node build
 * requires of its managed Pi worker package whatever the caller's umask.
 * A base whose root `engines.node` pins another exact Node installs with
 * engine-strict off for that one install and builds on the candidate's
 * Node, so its size and health measure the code alone; its own runtime
 * checks, such as its CLI's startup, may refuse that Node and read as
 * unavailable. A range or no pin keeps engine-strict on, so a base whose
 * range excludes the running Node fails its install.
 * @param {string} path
 * @param {Readonly<{ build: boolean; cacheDirectory: string }>} options
 */
export const prepareBaseWorktree = (path, { build, cacheDirectory }) => {
  const manifest = join(path, "package.json");
  const otherNode =
    existsSync(manifest) &&
    otherNodePin(readFileSync(manifest, "utf8")) !== undefined;
  const install = [
    "install",
    "--frozen-lockfile",
    "--ignore-scripts",
    ...(otherNode ? ["--config.engine-strict=false"] : []),
  ];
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
