import { spawnSync } from "node:child_process";
import console from "node:console";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import process from "node:process";

import { runCommand, runRepositoryGit } from "../../lib/process.mjs";
import { isDirectRun, repositoryRoot } from "../environment.mjs";
import {
  developmentDirectories,
  developmentNodeState,
  forgetProfile,
  isInside,
  orphanProfiles,
} from "../isolation.mjs";
import { busyLabNode } from "../lab/nodes/record.mjs";
import { isWebRunning } from "../run/web.mjs";

import {
  listWorktrees,
  ownsCheckout,
  RemovalVetoed,
  removeProfileState,
  removeWorktree,
} from "./worktree.mjs";

/**
 * `pnpm dev:clean` clears finished local work and frees disk. It removes each
 * dev worktree whose work landed in the base, with its dev Node data and its
 * `.cache` (MAIA_HOME included), and its `wt/<name>` branch, though never a
 * branch you named with `--branch`, and Git's records of worktree directories
 * deleted by hand; `--builds` adds the ignored build outputs of this
 * checkout. Work landed when its tip is in the base's history (the base is
 * `refs/remotes/origin/main` or `refs/heads/<base>`, resolved to a commit) or
 * is the head of a pull request GitHub merged into `origin/<branch>` (`gh pr
 * list`); a local base has no such answer. A squash merge leaves the tip out
 * of the base's history, so a tree that matches proves nothing: a revert or an
 * empty commit gives the same tree. It keeps the worktree, and says why, when
 * `gh` cannot answer. It fetches `origin`, prints the plan, and removes
 * nothing without `--yes`. Before it removes a worktree it checks the branch
 * for the approved tip and the checkout for new work, and it deletes the
 * branch at that tip and no other. It keeps a worktree that holds uncommitted
 * work, ignored files no build restores (such as `.env`), a running dev Node,
 * or a dogfood lab Node that has not stopped.
 * A worktree another tool made (`git worktree add`, an editor, an agent
 * harness) has no isolation record or an adopted one, and that tool owns its
 * checkout and branch. When its work landed by the same test, `dev:clean`
 * deletes what an install and a build restore, every `node_modules` and the
 * ignored build outputs, and leaves the rest. Once that tool removed the
 * worktree, `dev:clean` deletes the dev Node data its profile left outside it.
 * It never touches the Turborepo cache, which prunes itself (turbo.json
 * `cacheMaxAge`, `cacheMaxSize`).
 */

/** @typedef {import("../isolation.mjs").ProfileDirectories} ProfileDirectories */
/** @typedef {import("../lab/nodes/record.mjs").Lab} Lab */
/** @typedef {import("../lab/nodes/record.mjs").LabNode} LabNode */
/** @typedef {import("./worktree.mjs").WorktreeEntry} WorktreeEntry */
/** @typedef {Readonly<{ apply: boolean; base: string; builds: boolean }>} CleanOptions */
/** @typedef {Readonly<{ entry: WorktreeEntry }> & Judgment} WorktreeVerdict */

const usage = "Usage: pnpm dev:clean [--yes] [--builds] [--base <ref>]";

/** Names of ignored paths that hold rebuildable output and nothing else. */
const buildOutputNames = new Set([
  ".artifacts",
  ".expo",
  ".next",
  ".next-dev",
  ".test-dist",
  ".turbo",
  "coverage",
  "dist",
  "next-env.d.ts",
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

const noPullRequest = "no merged pull request has its tip as head";

/** @typedef {Readonly<{ heads: ReadonlyArray<string>; problem?: string }>} MergedPullRequests */
/** @typedef {(branch: string) => MergedPullRequests} PullRequestLookup */
/** @typedef {Readonly<{ keeps: boolean; reason: string; tip?: string }>} Judgment */

/**
 * The commit a full ref names, or undefined.
 * @param {string} root @param {string} ref
 */
const commitOf = (root, ref) => {
  const result = git(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  return result.status === 0 ? result.stdout.trim() : undefined;
};

/**
 * The full ref a base names, so that a tag or a branch spelled like it cannot
 * stand in: `origin/main` is a remote-tracking ref, `main` a branch.
 * @param {string} base
 */
const baseRef = (base) =>
  base.startsWith("origin/") ? `refs/remotes/${base}` : `refs/heads/${base}`;

/** @param {string} root @param {string} ancestor @param {string} descendant */
const isAncestor = (root, ancestor, descendant) =>
  git(root, ["merge-base", "--is-ancestor", ancestor, descendant]).status === 0;

/** @param {unknown} pullRequest */
const headOf = (pullRequest) =>
  typeof pullRequest === "object" &&
  pullRequest !== null &&
  "headRefOid" in pullRequest &&
  typeof pullRequest.headRefOid === "string"
    ? [pullRequest.headRefOid]
    : [];

/** @param {unknown} error */
const problemOf = (error) => {
  if (error instanceof SyntaxError) return "gh printed unreadable output";
  const detail = error instanceof Error ? error.message : String(error);
  return detail.includes("ENOENT")
    ? "gh is not installed"
    : `gh did not run: ${detail}`;
};

/**
 * The `owner/name` of an `origin` of `git@github.com:`, `https://github.com/`
 * or `ssh://git@github.com/` plus `owner/name[.git]`, or undefined.
 * @param {string} root
 */
const githubRepository = (root) =>
  /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)(?<slug>[\w-]+\/[\w.-]+?)(?:\.git)?$/u.exec(
    git(root, ["remote", "get-url", "origin"]).stdout.trim(),
  )?.groups?.slug;

/**
 * @param {Readonly<{ status: number; stderr: string; stdout: string }>} result
 * @returns {MergedPullRequests}
 */
const readPullRequests = ({ status, stderr, stdout }) => {
  if (status !== 0) {
    const [line = ""] = stderr.trim().split("\n", 1);
    return {
      heads: [],
      problem: `gh failed: ${line === "" ? `exit ${String(status)}` : line}`,
    };
  }
  const listed = /** @type {unknown} */ (JSON.parse(stdout));
  return Array.isArray(listed)
    ? { heads: /** @type {ReadonlyArray<unknown>} */ (listed).flatMap(headOf) }
    : { heads: [], problem: "gh printed unreadable output" };
};

/**
 * The `gh` arguments that list the pull requests GitHub merged from `branch`
 * into the branch an `origin/<branch>` base names, with the head commit of
 * each.
 * @param {string} repository @param {string} base @param {string} branch
 */
const listArguments = (repository, base, branch) => [
  "pr",
  "list",
  "--repo",
  repository,
  "--base",
  base.slice("origin/".length),
  "--head",
  branch,
  "--state",
  "merged",
  "--limit",
  "100",
  "--json",
  "headRefOid",
];

/**
 * The tips `branch` had when GitHub merged its pull requests into `base`, or
 * why GitHub could not say. A worktree on one of those tips holds nothing
 * past the merge. A pull request merges into `origin/<branch>`, which a local
 * base may not have received, so a local base gets no answer.
 * @param {Readonly<{ base: string; branch: string; environment?: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {MergedPullRequests}
 */
export const mergedPullRequests = ({ base, branch, environment, root }) => {
  if (!base.startsWith("origin/")) {
    return {
      heads: [],
      problem:
        "a local base cannot show what GitHub merged; use origin/<branch>",
    };
  }
  const repository = githubRepository(root);
  if (repository === undefined) {
    return { heads: [], problem: "origin is not on GitHub" };
  }
  try {
    return readPullRequests(
      runCommand({
        arguments: listArguments(repository, base, branch),
        command: "gh",
        cwd: root,
        environment: { ...environment, ["GH_PROMPT_DISABLED"]: "1" },
        timeoutMilliseconds: 30_000,
      }),
    );
  } catch (error) {
    return { heads: [], problem: problemOf(error) };
  }
};

/**
 * The reflog actions Git writes for work on a branch: a commit, or a merge
 * that made a merge commit. Matched from the start of the subject, so a base
 * expression in "branch: Created from <base>" can never look like work.
 */
const WORK_REFLOG_ACTION =
  /^(?:commit(?: \((?:initial|amend|merge)\))?:|merge [^:]*: Merge made by)/u;

/**
 * Whether anyone committed on the branch. Git records creating the branch and
 * fast-forwarding it to a newer base as reflog entries, but neither is work: a
 * fresh worktree that caught up with its base holds no finished work.
 * @param {string} root @param {string} branch
 */
const hasCommits = (root, branch) =>
  git(root, ["reflog", "show", "--format=%gs", `refs/heads/${branch}`])
    .stdout.split("\n")
    .some((subject) => WORK_REFLOG_ACTION.test(subject));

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

/** The record and log of `pnpm dev:web`; the next start writes them again. @param {string} path */
const isWebState = (path) =>
  path === ".maia/dev" || path.startsWith(".maia/dev/");

/** Ignored files no install or build restores, such as `.env`. @param {string} path */
const isKeepsake = (path) =>
  !isDependencyOrCache(path) && !isBuildOutput(path) && !isWebState(path);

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

/**
 * What an install and a build restore in a checkout: every `node_modules` and
 * the ignored build outputs, never `.cache`.
 * @param {string} root
 */
const restorablePaths = (root) =>
  (checkoutStatus(root)?.ignored ?? [])
    .filter(
      (path) =>
        basename(path) === "node_modules" ||
        (!isDependencyOrCache(path) && isBuildOutput(path)),
    )
    .map((path) => join(root, path));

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

/** @param {string} reason @returns {Judgment} */
const stays = (reason) => ({ keeps: true, reason });

/**
 * Whether a branch's work landed in the base, or why it stays. Two facts
 * count: the tip is in the base's history, or the tip is the head of a pull
 * request GitHub merged into the base. A branch inside the base's history
 * with no commits of its own is a fresh worktree, not work that landed.
 * @param {Readonly<{ base: string; baseTip: string; branch: string; pullRequests: PullRequestLookup; root: string }>} input
 * @returns {Judgment}
 */
const landing = ({ base, baseTip, branch, pullRequests, root }) => {
  const tip = commitOf(root, `refs/heads/${branch}`);
  if (tip === undefined) return stays("no commits yet");
  if (isAncestor(root, tip, baseTip)) {
    return hasCommits(root, branch)
      ? { keeps: false, reason: `${branch} is in ${base}`, tip }
      : stays("no commits yet");
  }
  const { heads, problem = noPullRequest } = pullRequests(branch);
  if (heads.includes(tip)) {
    return {
      keeps: false,
      reason: `${branch} heads a merged pull request`,
      tip,
    };
  }
  return stays(`${branch} is not in ${base} (${problem})`);
};

/** The runtime directory of a dev worktree's profile. @param {string} profile */
const runtimeOf = (profile) => developmentDirectories(profile).runtime;

/**
 * Why a worktree stays while something of it runs: its dev Node, which a dev
 * worktree's profile names and no other worktree has, its web app or a lab
 * Node; undefined when nothing does.
 * @param {Readonly<{ locate?: (profile: string) => string; path: string; profile?: string; webRunning: (path: string) => boolean }>} input
 */
const runningReason = ({ locate = runtimeOf, path, profile, webRunning }) => {
  const node =
    profile === undefined
      ? "stopped"
      : developmentNodeState(profile, locate(profile)).state;
  if (node !== "stopped") return `dev Node ${node}`;
  if (webRunning(path)) return "dev web app running";
  const lab = busyLabNode(path);
  return lab === undefined ? undefined : `lab Node ${lab.name} ${lab.state}`;
};

/**
 * Whether a worktree stays and why, or its work landed and why.
 * @param {Readonly<{ base: string; baseTip: string; cwd: string; entry: WorktreeEntry; locate?: (profile: string) => string; pullRequests: PullRequestLookup; root: string; webRunning: (path: string) => boolean }>} input
 * @returns {Judgment}
 */
const judge = ({
  base,
  baseTip,
  cwd,
  entry,
  pullRequests,
  root,
  ...running
}) => {
  const { branch, isolation, path } = entry;
  if (isInside(cwd, path)) return stays("you are in it");
  if (branch === undefined) return stays("detached HEAD");
  if (branch === base.replace(/^origin\//u, "")) {
    return stays(`on ${branch}, the base`);
  }
  const localWork = localWorkReason(path);
  if (localWork !== undefined) return stays(localWork);
  const busy = runningReason({ ...running, path, profile: isolation?.profile });
  if (busy !== undefined) return stays(busy);
  return landing({ base, baseTip, branch, pullRequests, root });
};

/** @typedef {Readonly<{ keep: ReadonlyArray<WorktreeVerdict>; remove: ReadonlyArray<WorktreeVerdict> }>} WorktreePlan */

/**
 * The commit the base names now. A base that names none stops the plan:
 * nothing then proves a landing.
 * @param {string} root @param {string} base
 */
const baseCommit = (root, base) => {
  const tip = commitOf(root, baseRef(base));
  if (tip === undefined) {
    throw new Error(
      `${base} names no commit here; pass --base <branch> or --base origin/<branch>.`,
    );
  }
  return tip;
};

/**
 * Judges each dev worktree against the base's commit as Git resolves it now.
 * `pullRequests` answers which pull requests GitHub merged; it defaults to
 * `gh`. `webRunning` tells whether a worktree's `pnpm dev:web` server runs.
 * @param {Readonly<{ base: string; cwd: string; locate?: (profile: string) => string; pullRequests?: PullRequestLookup; root: string; webRunning?: (path: string) => boolean }>} input
 * @returns {WorktreePlan}
 */
export const planWorktrees = ({
  base,
  cwd,
  locate = runtimeOf,
  pullRequests = (branch) => mergedPullRequests({ base, branch, root }),
  root,
  webRunning = (path) => isWebRunning(path),
}) => {
  const baseTip = baseCommit(root, base);
  const verdicts = listWorktrees(root)
    .filter(ownsCheckout)
    .map((entry) => ({
      entry,
      ...judge({
        base,
        baseTip,
        cwd,
        entry,
        locate,
        pullRequests,
        root,
        webRunning,
      }),
    }));
  return {
    keep: verdicts.filter(({ keeps }) => keeps),
    remove: verdicts.filter(({ keeps }) => !keeps),
  };
};

/** @typedef {Readonly<{ entry: WorktreeEntry; paths: ReadonlyArray<string>; reason: string; tip: string }>} StripVerdict */

/**
 * The worktrees another tool made (`ownsCheckout` says no), whose work
 * landed as `planWorktrees` judges it, each with what an install and a build
 * restore. The checkout and its branch stay, since that tool owns them; the
 * main checkout is never one of them.
 * @param {Readonly<{ base: string; cwd: string; pullRequests: PullRequestLookup; root: string; webRunning?: (path: string) => boolean }>} input
 * @returns {ReadonlyArray<StripVerdict>}
 */
export const planStrips = ({
  base,
  cwd,
  pullRequests,
  root,
  webRunning = (path) => isWebRunning(path),
}) => {
  const baseTip = baseCommit(root, base);
  return listWorktrees(root)
    .slice(1)
    .filter((entry) => !ownsCheckout(entry))
    .flatMap((entry) => {
      const { reason, tip } = judge({
        base,
        baseTip,
        cwd,
        entry,
        pullRequests,
        root,
        webRunning,
      });
      const paths = tip === undefined ? [] : restorablePaths(entry.path);
      return tip === undefined || paths.length === 0
        ? []
        : [{ entry, paths, reason, tip }];
    });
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
 * The check, right before removal, that a plan's approval holds: the approved
 * path, HEAD on the approved branch at its tip, and no work appeared, ignored
 * files no build restores included. It returns the reason one fails.
 * @param {string} root @param {Readonly<{ branch: string; path: string; tip: string }>} approved
 * @returns {(path: string) => string | undefined}
 */
const approvalCheck = (root, { branch, path, tip }) => {
  const ref = `refs/heads/${branch}`;
  return (located) => {
    if (located !== path) return `${path} moved since the plan`;
    if (git(path, ["symbolic-ref", "--quiet", "HEAD"]).stdout.trim() !== ref) {
      return `HEAD left ${branch} since the plan`;
    }
    return commitOf(root, ref) === tip
      ? localWorkReason(path)
      : `${branch} moved since the plan`;
  };
};

/**
 * Deletes `branch` when it still names `tip`, and with it the `branch.<name>`
 * section Git keeps in its config. Returns why the branch stays; throws when
 * the section stays after the branch went.
 * @param {string} root @param {string} branch @param {string} tip
 */
export const deleteBranchAt = (root, branch, tip) => {
  const deleted = git(root, ["update-ref", "-d", `refs/heads/${branch}`, tip]);
  if (deleted.status !== 0) return deleted.stderr.trim();
  const section = `branch.${branch}`;
  // A branch name may hold dots, so a key's section is the key minus its last
  // segment: `branch.wt/a.b.remote` belongs to wt/a.b, not to wt/a.
  const present = git(root, ["config", "--local", "--list", "--name-only"])
    .stdout.split("\n")
    .some((key) => key.slice(0, key.lastIndexOf(".")) === section);
  const removed = present
    ? git(root, ["config", "--remove-section", section])
    : undefined;
  if (removed !== undefined && removed.status !== 0) {
    throw new Error(
      `deleted ${branch}, but its config section stays: ${removed.stderr.trim()}`,
    );
  }
};

/** @typedef {Readonly<{ force: boolean; name: string; root: string; verify: (path: string) => string | undefined }>} RemoveOptions */
/** @typedef {(options: RemoveOptions) => Readonly<{ path: string; removed: ReadonlyArray<string> }>} Remove */

/**
 * Removes a worktree whose approval holds. Otherwise it keeps the worktree,
 * says why, and returns nothing; that is no failure, since the plan was right
 * when it ran. The check runs here, then again under the worktree's lock
 * inside `remove`.
 * @param {Readonly<{ check: (path: string) => string | undefined; name: string; path: string; remove: Remove; root: string }>} input
 */
const removeIfApproved = ({ check, name, path, remove, root }) => {
  let reason = check(path);
  if (reason === undefined) {
    try {
      return remove({ force: false, name, root, verify: check });
    } catch (error) {
      if (!(error instanceof RemovalVetoed)) throw error;
      reason = error.message;
    }
  }
  console.info(`  kept ${path}: ${reason}`);
  return;
};

/**
 * Removes a finished worktree whose approval still holds, or keeps it. The
 * branch goes at the approved tip and no other, so a commit made during the
 * removal keeps it.
 * @param {Readonly<{ remove?: Remove; root: string; verdict: WorktreeVerdict }>} input
 */
export const removeFinished = ({ remove = removeWorktree, root, verdict }) => {
  const { branch, isolation, path } = verdict.entry;
  const { tip } = verdict;
  if (isolation === undefined || branch === undefined || tip === undefined) {
    return;
  }
  const result = removeIfApproved({
    check: approvalCheck(root, { branch, path, tip }),
    name: isolation.name,
    path,
    remove,
    root,
  });
  if (result === undefined) return;
  result.removed.forEach((path) => {
    console.info(`  removed dev Node data ${path}`);
  });
  if (branch !== `wt/${isolation.name}`) {
    console.info(`  removed ${result.path}; branch ${branch} stays`);
    return;
  }
  const problem = deleteBranchAt(root, branch, tip);
  console.info(
    problem === undefined
      ? `  removed ${result.path} and branch ${branch}`
      : `  removed ${result.path}; branch ${branch} stays (${problem})`,
  );
};

/** @param {string} path */
const removeTree = (path) => {
  rmSync(path, { force: true, recursive: true });
};

/** @typedef {Readonly<{ remove?: (path: string) => void; webRunning?: (path: string) => boolean }>} StripOptions */

/**
 * Deletes what an install and a build restore in a landed worktree another
 * tool made, when the approval still holds and nothing of it runs (its web
 * app or a lab Node); otherwise it keeps them and says why. `remove` deletes
 * one path.
 * @param {string} root @param {StripVerdict} verdict @param {StripOptions} [options]
 */
export const stripFinished = (
  root,
  { entry: { branch, isolation, path }, paths, tip },
  { remove = removeTree, webRunning = (path) => isWebRunning(path) } = {},
) => {
  const reason =
    branch === undefined
      ? "detached HEAD"
      : (approvalCheck(root, { branch, path, tip })(path) ??
        runningReason({ path, profile: isolation?.profile, webRunning }));
  if (reason !== undefined) {
    console.info(`  kept ${path}: ${reason}`);
    return;
  }
  paths.forEach((restorable) => {
    remove(restorable);
  });
  console.info(
    `  stripped ${path}; pnpm install --frozen-lockfile restores its dependencies`,
  );
};

/**
 * Strips each landed worktree another tool made. One that fails keeps what
 * it still holds and says why, and the others go on. Returns whether every
 * strip went through.
 * @param {string} root @param {ReadonlyArray<StripVerdict>} strips @param {StripOptions} [options]
 */
export const stripLanded = (root, strips, options = {}) =>
  !strips
    .map((verdict) => {
      try {
        stripFinished(root, verdict, options);
        return true;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        console.error(`  kept ${verdict.entry.path}: ${detail}`);
        return false;
      }
    })
    .includes(false);

/**
 * Deletes the dev Node data of each profile that outlived its worktree
 * (`orphanProfiles`), and keeps a profile whose Node has not stopped.
 * @param {string} root @param {ReadonlyArray<string>} profiles
 * @param {(profile: string) => ProfileDirectories} [locate]
 */
export const removeOrphans = (
  root,
  profiles,
  locate = developmentDirectories,
) => {
  profiles.forEach((profile) => {
    const directories = locate(profile);
    const node = developmentNodeState(profile, directories.runtime).state;
    if (node !== "stopped") {
      console.info(`  kept the dev Node data of ${profile}: dev Node ${node}`);
      return;
    }
    removeProfileState([directories]).forEach((path) => {
      console.info(`  removed dev Node data ${path}`);
    });
    forgetProfile(root, profile);
  });
};

/** @typedef {Readonly<{ builds: ReadonlyArray<string>; orphans: ReadonlyArray<string>; stale: ReadonlyArray<string>; strips: ReadonlyArray<StripVerdict>; worktrees: WorktreePlan }>} CleanPlan */

/** What the plan removes, one line each. @param {CleanPlan} plan */
const planLines = ({ builds, orphans, stale, strips, worktrees }) => [
  ...worktrees.remove.map(({ entry, reason }) => `${entry.path} (${reason})`),
  ...strips.map(
    ({ entry, reason }) =>
      `dependencies and build outputs of ${entry.path}, which stays (${reason})`,
  ),
  ...orphans.map(
    (profile) => `dev Node data of ${profile}, whose worktree is gone`,
  ),
  ...stale.map((record) => `Git's record ${record.replace(/^Removing /u, "")}`),
  ...(builds.length > 0 ? [`${String(builds.length)} build output(s)`] : []),
];

/**
 * Prints the plan; false when it removes nothing.
 * @param {CleanPlan} plan @param {boolean} apply
 */
const printPlan = (plan, apply) => {
  const { builds, strips, worktrees } = plan;
  worktrees.keep.forEach(({ entry, reason }) => {
    console.info(`Keeping ${entry.isolation?.name ?? entry.path}: ${reason}.`);
  });
  const lines = planLines(plan);
  if (lines.length === 0) {
    console.info("Nothing to remove.");
    return false;
  }
  console.info(apply ? "Removing:" : "Would remove:");
  lines.forEach((line) => {
    console.info(`  ${line}`);
  });
  const paths = [
    ...worktrees.remove.map(({ entry }) => entry.path),
    ...strips.flatMap((strip) => strip.paths),
    ...builds,
  ];
  console.info(
    `About ${String(Math.round(diskKibibytes(paths) / 1024))} MB as du counts it; pnpm clones share blocks with its store.`,
  );
  return true;
};

/**
 * Removes each finished worktree and strips each landed tool-made one; one
 * that fails stays, and the others, the prune and the build outputs go on.
 * @param {CleanPlan} plan @param {string} root
 */
const applyPlan = ({ builds, orphans, stale, strips, worktrees }, root) => {
  worktrees.remove.forEach((verdict) => {
    try {
      removeFinished({ root, verdict });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`  could not finish ${verdict.entry.path}: ${detail}`);
      process.exitCode = 1;
    }
  });
  if (!stripLanded(root, strips)) process.exitCode = 1;
  removeOrphans(root, orphans);
  if (stale.length > 0) git(root, ["worktree", "prune"]);
  builds.forEach((path) => {
    removeTree(path);
  });
};

/** @param {CleanOptions} options @param {string} root @param {PullRequestLookup} [pullRequests] */
export const runClean = (
  { apply, base, builds },
  root,
  pullRequests = (branch) => mergedPullRequests({ base, branch, root }),
) => {
  refreshBase(root, base);
  const judged = { base, cwd: process.cwd(), pullRequests, root };
  const plan = {
    builds: builds ? buildOutputs(root) : [],
    orphans: orphanProfiles(root),
    stale: staleWorktreeRecords(root),
    strips: planStrips(judged),
    worktrees: planWorktrees(judged),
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
