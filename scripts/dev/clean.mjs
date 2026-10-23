import { spawnSync } from "node:child_process";
import console from "node:console";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";

import { runRepositoryGit } from "../lib/process.mjs";

import { isDirectRun, repositoryRoot } from "./environment.mjs";
import { isInside, nodeState, profileDirectories } from "./isolation.mjs";
import { busyLabNode } from "./lab/record.mjs";
import { listWorktrees, removeWorktree } from "./worktree.mjs";

/**
 * `pnpm dev:clean` clears finished local work and frees disk. It removes each
 * dev worktree on its own `wt/<name>` branch whose work landed in the base
 * (merged, or squashed so that merging the branch changes nothing), with its
 * branch, its dev Node data and its `.cache` (MAIA_HOME included), and Git's
 * records of worktree directories deleted by hand; `--builds` adds the
 * ignored build outputs of this checkout. It fetches `origin`, prints the
 * plan, and removes nothing without `--yes`. It keeps a worktree that holds
 * uncommitted work, ignored files no build restores (such as `.env`), a
 * running dev Node, or a dogfood lab Node that has not stopped. It never
 * touches the Turborepo cache, which prunes itself (turbo.json `cacheMaxAge`,
 * `cacheMaxSize`).
 */

/** @typedef {import("./isolation.mjs").ProfileDirectories} ProfileDirectories */
/** @typedef {import("./lab/record.mjs").Lab} Lab */
/** @typedef {import("./lab/record.mjs").LabNode} LabNode */
/** @typedef {import("./worktree.mjs").WorktreeEntry} WorktreeEntry */
/** @typedef {Readonly<{ apply: boolean; base: string; builds: boolean }>} CleanOptions */
/** @typedef {Readonly<{ entry: WorktreeEntry; reason: string }>} WorktreeVerdict */

const usage = "Usage: pnpm dev:clean [--yes] [--builds] [--base <ref>]";

/** Names of ignored paths that hold rebuildable output and nothing else. */
const buildOutputNames = new Set([
  ".artifacts",
  ".expo",
  ".next",
  ".test-dist",
  ".turbo",
  "coverage",
  "dist",
  "playwright-report",
  "target",
  "test-results",
]);

/** @type {Readonly<Record<string, "apply" | "builds">>} */
const switches = { ["--builds"]: "builds", ["--yes"]: "apply" };

/** @type {CleanOptions} */
const defaultOptions = { apply: false, base: "origin/main", builds: false };

/**
 * @param {ReadonlyArray<string>} arguments_
 * @param {CleanOptions} [parsed]
 * @returns {CleanOptions}
 */
export const parseCleanArguments = (arguments_, parsed = defaultOptions) => {
  const [argument, value, ...rest] = arguments_;
  if (argument === undefined) return parsed;
  const name = Object.hasOwn(switches, argument)
    ? switches[argument]
    : undefined;
  if (name !== undefined) {
    return parseCleanArguments(arguments_.slice(1), {
      ...parsed,
      [name]: true,
    });
  }
  if (argument === "--base" && value !== undefined && !value.startsWith("-")) {
    return parseCleanArguments(rest, { ...parsed, base: value });
  }
  throw new Error(usage);
};

/** @param {string} cwd @param {ReadonlyArray<string>} arguments_ */
const git = (cwd, arguments_) =>
  runRepositoryGit({
    arguments: arguments_,
    cwd,
    maximumBufferBytes: 64 * 1024 * 1024,
  });

/**
 * How a branch landed in the base: as an ancestor, or squashed, so that
 * merging the branch into the base leaves the base's tree unchanged. A later
 * revert, or the same change with other spacing, makes that merge change the
 * tree again.
 * @param {string} root @param {string} branch @param {string} base
 * @returns {"merged" | "squashed" | undefined}
 */
export const landedIn = (root, branch, base) => {
  if (git(root, ["merge-base", "--is-ancestor", branch, base]).status === 0) {
    return "merged";
  }
  const merge = git(root, ["merge-tree", "--write-tree", base, branch]);
  const baseTree = git(root, ["rev-parse", "--verify", `${base}^{tree}`]);
  return merge.status === 0 &&
    baseTree.status === 0 &&
    merge.stdout.split("\n", 1)[0] === baseTree.stdout.trim()
    ? "squashed"
    : undefined;
};

/**
 * Whether anyone committed on the branch. A branch that Git created and
 * nobody committed to has one reflog entry; a fresh worktree is not finished
 * work.
 * @param {string} root @param {string} branch
 */
const hasCommits = (root, branch) =>
  git(root, ["reflog", "show", "--format=%H", `refs/heads/${branch}`])
    .stdout.split("\n")
    .filter(Boolean).length > 1;

/** @typedef {Readonly<{ changed: number; ignored: ReadonlyArray<string> }>} CheckoutStatus */

/**
 * A checkout's uncommitted and untracked paths, counted even when the user's
 * Git configuration hides untracked files, and the ignored paths that match
 * an ignore rule; undefined when Git cannot read the checkout.
 * @param {string} root @returns {CheckoutStatus | undefined}
 */
const checkoutStatus = (root) => {
  const result = git(root, [
    "status",
    "--porcelain",
    "-z",
    "--ignored=matching",
    "--untracked-files=normal",
  ]);
  if (result.status !== 0) return;
  const records = result.stdout.split("\0").filter(Boolean);
  return {
    changed: records.filter((record) => !record.startsWith("!! ")).length,
    ignored: records
      .filter((record) => record.startsWith("!! "))
      .map((record) => record.slice(3).replace(/\/$/u, "")),
  };
};

/** Dependencies and caches, which an install restores. @param {string} path */
const isDependencyOrCache = (path) =>
  path === ".cache" ||
  path.startsWith(".cache/") ||
  path.split("/").includes("node_modules");

/** @param {string} path */
const isBuildOutput = (path) =>
  buildOutputNames.has(basename(path)) || path.endsWith(".tsbuildinfo");

/** Ignored files no install or build restores, such as `.env`. @param {string} path */
const isKeepsake = (path) => !isDependencyOrCache(path) && !isBuildOutput(path);

/** Ignored build outputs of a checkout, never dependencies or caches. @param {string} root */
export const buildOutputs = (root) => {
  const status = checkoutStatus(root);
  if (status === undefined) {
    throw new Error(`Git cannot read the status of ${root}.`);
  }
  return status.ignored
    .filter((path) => !isDependencyOrCache(path) && isBuildOutput(path))
    .map((path) => join(root, path));
};

/** Why a worktree holds work a removal would lose, if it does. @param {string} path */
const localWorkReason = (path) => {
  const status = checkoutStatus(path);
  if (status === undefined) return "Git cannot read its status";
  if (status.changed > 0) return "uncommitted changes";
  const kept = status.ignored.filter(isKeepsake);
  return kept.length > 0
    ? `ignored files no build restores: ${kept.join(", ")}`
    : undefined;
};

/**
 * Why a dev worktree stays, or undefined when its work landed. It removes the
 * `wt/<name>` branch `pnpm dev:worktree create` names, never a branch such as
 * main that the worktree checked out with `--branch`.
 * @param {Readonly<{ base: string; cwd: string; entry: WorktreeEntry; locate: (profile: string) => string; root: string }>} input
 */
const keepReason = ({ base, cwd, entry, locate, root }) => {
  const { branch, isolation, path } = entry;
  if (isolation === undefined) return "not a dev worktree";
  if (isInside(cwd, path)) return "you are in it";
  if (branch === undefined) return "detached HEAD";
  const ownBranch = `wt/${isolation.name}`;
  if (branch !== ownBranch) return `on ${branch}, not ${ownBranch}`;
  const localWork = localWorkReason(path);
  if (localWork !== undefined) return localWork;
  const node = nodeState(locate(isolation.profile));
  if (node.state !== "stopped") return `dev Node ${node.state}`;
  const lab = busyLabNode(path);
  if (lab !== undefined) return `lab Node ${lab.name} ${lab.state}`;
  if (!hasCommits(root, branch)) return "no commits yet";
  return landedIn(root, branch, base) === undefined
    ? `${branch} is not in ${base}`
    : undefined;
};

/** @typedef {Readonly<{ keep: ReadonlyArray<WorktreeVerdict>; remove: ReadonlyArray<WorktreeVerdict> }>} WorktreePlan */

/**
 * @param {Readonly<{ base: string; cwd: string; locate?: (profile: string) => string; root: string }>} input
 * @returns {WorktreePlan}
 */
export const planWorktrees = ({
  base,
  cwd,
  locate = (profile) => profileDirectories(profile, process.env).runtime,
  root,
}) => {
  const verdicts = listWorktrees(root)
    .filter(({ isolation }) => isolation !== undefined)
    .map((entry) => ({
      entry,
      reason: keepReason({ base, cwd, entry, locate, root }),
    }));
  return {
    keep: verdicts.flatMap(({ entry, reason }) =>
      reason === undefined ? [] : [{ entry, reason }],
    ),
    remove: verdicts.flatMap(({ entry, reason }) =>
      reason === undefined
        ? [{ entry, reason: `${entry.branch ?? ""} is in ${base}` }]
        : [],
    ),
  };
};

/** Kibibytes on disk, as `du` counts them. @param {ReadonlyArray<string>} paths */
const diskKibibytes = (paths) => {
  if (paths.length === 0) return 0;
  const result = spawnSync("du", ["-sk", ...paths], { encoding: "utf8" });
  return result.stdout
    .split("\n")
    .reduce((total, line) => total + (Number.parseInt(line, 10) || 0), 0);
};

/**
 * Records of worktrees whose directory no longer exists, as
 * `git worktree prune` lists them; `git worktree lock` keeps the record of
 * one on a detached drive.
 * @param {string} root
 */
const staleWorktreeRecords = (root) =>
  git(root, ["worktree", "prune", "--dry-run", "--verbose"])
    .stdout.split("\n")
    .filter((line) => line.trim() !== "");

/**
 * Fetches the base without a credential prompt; a fetch that fails or hangs
 * leaves the local copy of the base.
 * @param {string} root @param {string} base
 */
const refreshBase = (root, base) => {
  if (!base.startsWith("origin/")) return;
  const fetched = (() => {
    try {
      return (
        runRepositoryGit({
          arguments: ["fetch", "--quiet", "origin"],
          cwd: root,
          environment: { ["GIT_TERMINAL_PROMPT"]: "0" },
          timeoutMilliseconds: 60_000,
        }).status === 0
      );
    } catch {
      return false;
    }
  })();
  if (!fetched) {
    console.warn(`Could not fetch origin; comparing with the local ${base}.`);
  }
};

/**
 * @param {Readonly<{ root: string; verdict: WorktreeVerdict }>} input
 */
const removeFinished = ({ root, verdict }) => {
  const { branch, isolation } = verdict.entry;
  if (isolation === undefined || branch === undefined) return;
  const result = removeWorktree({ force: false, name: isolation.name, root });
  result.removed.forEach((path) => {
    console.info(`  removed dev Node data ${path}`);
  });
  const deleted = git(root, ["branch", "-D", branch]);
  console.info(
    deleted.status === 0
      ? `  removed ${result.path} and branch ${branch}`
      : `  removed ${result.path}; branch ${branch} stays (${deleted.stderr.trim()})`,
  );
};

/** @typedef {Readonly<{ builds: ReadonlyArray<string>; stale: ReadonlyArray<string>; worktrees: WorktreePlan }>} CleanPlan */

/**
 * Prints the plan; false when it removes nothing.
 * @param {CleanPlan} plan @param {boolean} apply
 */
const printPlan = ({ builds, stale, worktrees }, apply) => {
  worktrees.keep.forEach(({ entry, reason }) => {
    console.info(`Keeping ${entry.isolation?.name ?? entry.path}: ${reason}.`);
  });
  const lines = [
    ...worktrees.remove.map(({ entry, reason }) => `${entry.path} (${reason})`),
    ...stale.map(
      (record) => `Git's record ${record.replace(/^Removing /u, "")}`,
    ),
    ...(builds.length > 0 ? [`${String(builds.length)} build output(s)`] : []),
  ];
  if (lines.length === 0) {
    console.info("Nothing to remove.");
    return false;
  }
  console.info(apply ? "Removing:" : "Would remove:");
  lines.forEach((line) => {
    console.info(`  ${line}`);
  });
  const paths = [...worktrees.remove.map(({ entry }) => entry.path), ...builds];
  console.info(
    `About ${String(Math.round(diskKibibytes(paths) / 1024))} MB as du counts it; pnpm clones share blocks with its store.`,
  );
  return true;
};

/**
 * Removes each finished worktree; one that fails stays, and the others go on.
 * @param {CleanPlan} plan @param {string} root
 */
const applyPlan = ({ builds, stale, worktrees }, root) => {
  worktrees.remove.forEach((verdict) => {
    try {
      removeFinished({ root, verdict });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`  kept ${verdict.entry.path}: ${detail}`);
      process.exitCode = 1;
    }
  });
  if (stale.length > 0) git(root, ["worktree", "prune"]);
  builds.forEach((path) => {
    rmSync(path, { force: true, recursive: true });
  });
};

/** @param {CleanOptions} options @param {string} root */
const runClean = ({ apply, base, builds }, root) => {
  refreshBase(root, base);
  const plan = {
    builds: builds ? buildOutputs(root) : [],
    stale: staleWorktreeRecords(root),
    worktrees: planWorktrees({ base, cwd: process.cwd(), root }),
  };
  if (!printPlan(plan, apply)) return;
  if (apply) applyPlan(plan, root);
  else console.info("Nothing changed; pnpm dev:clean --yes removes the above.");
};

if (isDirectRun(import.meta.url)) {
  try {
    runClean(parseCleanArguments(process.argv.slice(2)), repositoryRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
