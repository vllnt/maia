import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../../lib/github-api.mjs";
import { runRepositoryGit } from "../../lib/process.mjs";
import { findMetric, suites } from "../catalog/index.mjs";
import { decodeSnapshot } from "../snapshot/index.mjs";

/**
 * Where snapshots live. Locally: `.artifacts/metrics/<sha>.json` (ignored by
 * Git). In CI: each passing push to main uploads its snapshot as the
 * `maia-metrics-baseline` artifact, and the next run compares against the
 * newest one whose commit is an ancestor of HEAD. Exact metrics can be
 * measured again from any commit, so the artifacts' 90-day retention loses
 * no history that matters; timing never compares across runs.
 */

/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */
/** @typedef {import("../../lib/github-api.mjs").FetchJson} FetchJson */

export const metricsDirectory = ".artifacts/metrics";
export const baselineArtifactName = "maia-metrics-baseline";

const commitPattern = /^[0-9a-f]{40}$/u;

/** @param {string} root @param {Snapshot} snapshot */
export const snapshotPath = (root, snapshot) =>
  join(
    root,
    metricsDirectory,
    `${snapshot.source.revision}${snapshot.source.dirty ? "-dirty" : ""}.json`,
  );

/** @param {string} path @param {Snapshot} snapshot */
export const writeSnapshot = (path, snapshot) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    `${JSON.stringify(decodeSnapshot(snapshot), undefined, 2)}\n`,
  );
  return path;
};

/** @param {string} path @returns {Snapshot} */
export const readSnapshot = (path) =>
  decodeSnapshot(
    /** @type {unknown} */ (JSON.parse(readFileSync(path, "utf8"))),
  );

/** @param {Snapshot} previous @param {Snapshot} next */
const sameRunTarget = (previous, next) =>
  previous.source.revision === next.source.revision &&
  previous.source.dirty === next.source.dirty &&
  previous.environment.platform === next.environment.platform &&
  previous.environment.arch === next.environment.arch &&
  previous.environment.cpuModel === next.environment.cpuModel &&
  previous.environment.node === next.environment.node;

/**
 * Folds a new snapshot into an earlier one of the same revision from the
 * same machine, so `pnpm metrics --suite node` adds to the default suites
 * instead of replacing them: the new suites replace their metrics and the
 * other suites stay. Any other earlier snapshot gives way to the new one.
 * @param {Snapshot | undefined} previous @param {Snapshot} next
 * @returns {Snapshot}
 */
export const mergeSnapshot = (previous, next) => {
  if (previous === undefined || !sameRunTarget(previous, next)) return next;
  const replaced = new Set(next.suites);
  const kept = previous.measurements.filter((measurement) => {
    const suite = findMetric(measurement.metric)?.suite;
    return suite !== undefined && !replaced.has(suite);
  });
  return {
    ...next,
    measurements: [...kept, ...next.measurements],
    suites: suites.filter(
      (suite) => replaced.has(suite) || previous.suites.includes(suite),
    ),
  };
};

/**
 * Writes a snapshot to its path, folded into an earlier one there.
 * @param {string} root @param {Snapshot} snapshot @returns {Snapshot}
 */
export const recordSnapshot = (root, snapshot) => {
  const path = snapshotPath(root, snapshot);
  const merged = mergeSnapshot(
    existsSync(path) ? readSnapshot(path) : undefined,
    snapshot,
  );
  writeSnapshot(path, merged);
  return merged;
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The base cache: a clean base snapshot of exact suites, kept in the Git
 * common directory so every worktree of a clone reuses it instead of
 * building the base again. The key names everything an exact value depends
 * on besides the base commit: the platform, the Node, npm and pnpm versions,
 * the suites, and the `scripts/` tree and lockfile of the checkout that
 * measured it. A checkout whose `scripts/` or lockfile has local changes, or
 * that cannot report a version, gets no key. An entry whose SHA-256 does
 * not cover its key and snapshot, that differs from its key, or that holds
 * an unavailable value other than the client bundles the gate never builds
 * is no entry: each of these measures the base again.
 * @typedef {Readonly<{ arch: string; commit: string; lock: string; node: string; npm: string; platform: string; pnpm: string; suites: ReadonlyArray<string>; tooling: string }>} BaseCacheKey
 */

const baseCacheSchema = "maia.metrics-base-cache/v2";

/** @param {string} root @returns {string | undefined} */
export const baseCacheDirectory = (root) => {
  const result = runRepositoryGit({
    arguments: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    cwd: root,
  });
  return result.status === 0
    ? join(result.stdout.trim(), "maia-metrics-cache")
    : undefined;
};

/** @param {string} command @param {string} cwd @returns {string | undefined} */
const versionOf = (command, cwd) => {
  const result = spawnSync(command, ["--version"], {
    cwd,
    encoding: "utf8",
    timeout: 60_000,
  });
  const version = result.status === 0 ? result.stdout.trim() : "";
  return version === "" ? undefined : version;
};

/**
 * @param {string} root @param {string} commit @param {ReadonlyArray<string>} suites
 * @returns {BaseCacheKey | undefined}
 */
export const baseCacheKey = (root, commit, suites) => {
  const inputs = ["scripts", "pnpm-lock.yaml"];
  const trees = runRepositoryGit({
    arguments: ["rev-parse", ...inputs.map((path) => `HEAD:${path}`)],
    cwd: root,
  });
  const changes = runRepositoryGit({
    arguments: ["status", "--porcelain", "--", ...inputs],
    cwd: root,
  });
  const clean = changes.status === 0 && changes.stdout === "";
  if (trees.status !== 0 || !clean || !commitPattern.test(commit)) return;
  const [tooling = "", lock = ""] = trees.stdout.trim().split("\n");
  const [npm, pnpm] = [versionOf("npm", root), versionOf("pnpm", root)];
  if (npm === undefined || pnpm === undefined) return;
  const node = process.version;
  return {
    arch: arch(),
    commit,
    lock,
    node,
    npm,
    platform: platform(),
    pnpm,
    suites,
    tooling,
  };
};

/** @param {string} directory @param {BaseCacheKey} key */
export const baseCachePath = (directory, key) =>
  join(directory, `${key.commit}-${key.tooling.slice(0, 12)}.json`);

/**
 * Whether a snapshot is the clean, complete base of `key`: a value the gate
 * reads may be missing for the client bundles it never builds, and no other.
 * @param {Snapshot} snapshot @param {BaseCacheKey} key
 */
const describesKey = (
  { environment, measurements, source, suites: measured },
  key,
) =>
  source.revision === key.commit &&
  !source.dirty &&
  environment.arch === key.arch &&
  environment.node === key.node &&
  environment.platform === key.platform &&
  JSON.stringify(measured) === JSON.stringify(key.suites) &&
  measurements.every(
    (row) => !("status" in row) || row.metric.startsWith("client.web."),
  );

/** The SHA-256 of a key and snapshot as one JSON text. @param {unknown} key @param {unknown} snapshot */
const sealOf = (key, snapshot) =>
  createHash("sha256").update(JSON.stringify({ key, snapshot })).digest("hex");

/**
 * The cached base snapshot for `key`, or undefined: no file, a file that is
 * not a regular one, or an entry that fails to decode, its seal or its key.
 * @param {string} directory @param {BaseCacheKey} key
 * @returns {Snapshot | undefined}
 */
export const readCachedBase = (directory, key) => {
  const path = baseCachePath(directory, key);
  try {
    if (!lstatSync(path).isFile()) return;
    /** @type {unknown} */
    const entry = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(entry) || entry.schema !== baseCacheSchema) return;
    if (entry.sha256 !== sealOf(entry.key, entry.snapshot)) return;
    if (JSON.stringify(entry.key) !== JSON.stringify(key)) return;
    const snapshot = decodeSnapshot(entry.snapshot);
    return describesKey(snapshot, key) ? snapshot : undefined;
  } catch {
    return;
  }
};

/** Removes a partial entry where it can: a cache root that is a file or that nobody may enter holds none. @param {string} path */
const removeQuietly = (path) => {
  try {
    rmSync(path, { force: true });
  } catch {
    // The write left nothing there.
  }
};

/**
 * Keeps a base snapshot that matches `key`, written whole or not at all, so a
 * reader in another worktree never reads half a file. A write that fails
 * keeps nothing and leaves no partial file: the comparison stands without it.
 * @param {string} directory @param {BaseCacheKey} key @param {Snapshot} snapshot
 * @returns {boolean} whether the cache keeps it
 */
export const writeCachedBase = (directory, key, snapshot) => {
  if (!describesKey(snapshot, key)) return false;
  const path = baseCachePath(directory, key);
  const partial = `${path}.${String(process.pid)}.partial`;
  const sha256 = sealOf(key, snapshot);
  const entry = { key, schema: baseCacheSchema, sha256, snapshot };
  try {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    writeFileSync(partial, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    renameSync(partial, path);
    return true;
  } catch {
    removeQuietly(partial);
    return false;
  }
};

/**
 * @typedef {Readonly<{ createdAt: string; runId: string; sha: string }>} BaselineCandidate
 * A baseline, none (the first run, or every artifact expired), or a failure
 * to look, which must fail the job rather than pass it without comparing.
 * @typedef {Readonly<{ runId: string; sha: string } | { reason: string; status: "error" | "none" }>} Baseline
 */

/** @param {unknown} artifact @param {string} branch @returns {ReadonlyArray<BaselineCandidate>} */
const candidate = (artifact, branch) => {
  if (!isRecord(artifact) || artifact.expired === true) return [];
  const run = isRecord(artifact.workflow_run) ? artifact.workflow_run : {};
  const sha = run.head_sha;
  // A run of a fork reports another head repository; its artifact is no baseline.
  return typeof sha === "string" &&
    commitPattern.test(sha) &&
    run.head_branch === branch &&
    typeof run.repository_id === "number" &&
    run.head_repository_id === run.repository_id &&
    typeof run.id === "number" &&
    typeof artifact.created_at === "string"
    ? [{ createdAt: artifact.created_at, runId: String(run.id), sha }]
    : [];
};

/**
 * The usable artifacts in an artifacts listing, newest first.
 * @param {unknown} body
 * @param {Readonly<{ branch: string; current: string | undefined; isAncestor: (sha: string) => boolean }>} context
 * @returns {ReadonlyArray<BaselineCandidate>}
 */
const eligibleBaselines = (body, { branch, current, isAncestor }) => {
  const artifacts =
    isRecord(body) && Array.isArray(body.artifacts) ? body.artifacts : [];
  return artifacts
    .flatMap((artifact) => candidate(artifact, branch))
    .filter(({ sha }) => sha !== current && isAncestor(sha))
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
};

/**
 * Whether a baseline's run is a finished, successful push to the branch by
 * the CI workflow of this repository: a snapshot from a run with
 * a failed or cancelled gate is no baseline.
 * @param {unknown} run @param {Readonly<{ branch: string; sha: string }>} expected
 */
const isTrustedRun = (run, { branch, sha }) =>
  isRecord(run) &&
  run.event === "push" &&
  run.status === "completed" &&
  run.conclusion === "success" &&
  run.head_branch === branch &&
  run.head_sha === sha &&
  run.path === ".github/workflows/ci.yml" &&
  isRecord(run.repository) &&
  isRecord(run.head_repository) &&
  run.head_repository.id === run.repository.id;

/**
 * The first candidate whose run `verify` accepts.
 * @param {ReadonlyArray<BaselineCandidate>} candidates
 * @param {(candidate: BaselineCandidate) => Promise<boolean>} verify
 * @returns {Promise<BaselineCandidate | undefined>}
 */
const firstVerified = async (candidates, verify) => {
  const [first, ...rest] = candidates;
  if (first === undefined) return;
  return (await verify(first)) ? first : firstVerified(rest, verify);
};

/** A merge group's queue branch: `gh-readonly-queue/<base>/pr-<n>-<sha>`. */
const queueBranchPattern = /^gh-readonly-queue\/(.+)\/pr-\d+-[0-9a-f]{40}$/u;

/**
 * The branch whose passing pushes make the baseline: the base branch of a
 * pull request (GitHub sets the variable empty elsewhere) or of a merge
 * group (named in its queue branch), else the branch itself.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const comparedBranch = (environment) => {
  const reference = environment.GITHUB_REF_NAME ?? "";
  const queueBase =
    environment.GITHUB_EVENT_NAME === "merge_group"
      ? queueBranchPattern.exec(reference)?.[1]
      : undefined;
  return (
    [environment.GITHUB_BASE_REF, queueBase, reference].find(
      (name) => name !== undefined && name !== "",
    ) ?? ""
  );
};

/** @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson: FetchJson; runId: string; token: string }>} input */
const fetchRun = ({ environment, fetchJson, runId, token }) =>
  fetchJson(repositoryApiUrl(environment, `actions/runs/${runId}`), token);

/**
 * @param {Readonly<{ branch: string; environment: Readonly<NodeJS.ProcessEnv>; fetchJson: FetchJson; isAncestor: (sha: string) => boolean; token: string }>} input
 * @returns {Promise<Baseline>}
 */
const verifiedBaseline = async ({
  branch,
  environment,
  fetchJson,
  isAncestor,
  token,
}) => {
  const url = repositoryApiUrl(environment, "actions/artifacts");
  url.searchParams.set("name", baselineArtifactName);
  url.searchParams.set("per_page", "100");
  const newest = await firstVerified(
    eligibleBaselines(await fetchJson(url, token), {
      branch,
      current: environment.GITHUB_SHA,
      isAncestor,
    }),
    async ({ runId, sha }) =>
      isTrustedRun(await fetchRun({ environment, fetchJson, runId, token }), {
        branch,
        sha,
      }),
  );
  return newest === undefined
    ? {
        reason: `no trusted ${baselineArtifactName} artifact for an ancestor of HEAD`,
        status: "none",
      }
    : { runId: newest.runId, sha: newest.sha };
};

/**
 * The newest baseline artifact uploaded by a successful CI push run of the
 * compared branch for a commit that is an ancestor of HEAD, other than HEAD
 * itself.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson?: FetchJson; isAncestor: (sha: string) => boolean }>} input
 * @returns {Promise<Baseline>}
 */
export const findBaselineArtifact = async ({
  environment,
  fetchJson = fetchGitHubJson,
  isAncestor,
}) => {
  const token = environment.GITHUB_TOKEN ?? "";
  const branch = comparedBranch(environment);
  if ([branch, environment.GITHUB_REPOSITORY ?? "", token].includes("")) {
    return {
      reason: "GITHUB_TOKEN, GITHUB_REPOSITORY or the branch name is missing",
      status: "error",
    };
  }
  try {
    return await verifiedBaseline({
      branch,
      environment,
      fetchJson,
      isAncestor,
      token,
    });
  } catch (error) {
    return {
      reason: `the GitHub API failed: ${error instanceof Error ? error.message : String(error)}`,
      status: "error",
    };
  }
};

/** @param {string} root @returns {(sha: string) => boolean} */
export const ancestorOf = (root) => (sha) =>
  runRepositoryGit({
    arguments: ["cat-file", "-e", `${sha}^{commit}`],
    cwd: root,
  }).status === 0 &&
  runRepositoryGit({
    arguments: ["merge-base", "--is-ancestor", sha, "HEAD"],
    cwd: root,
  }).status === 0;

/**
 * What no metric of the size, health and startup suites reads: the
 * documentation and the Markdown at the repository root (a package's own
 * Markdown ships in its pack, so it counts). The metrics read every package,
 * the tooling's tests, the manifests and the lockfile, so the rest of the
 * repository counts as an input, and a new top-level directory with it.
 */
const unmeasuredPaths = [":(exclude)docs", ":(exclude,glob)*.md"];

/**
 * Whether the base branch holds the same measured inputs as at `sha`, so a
 * baseline measured there still describes the base branch's tip (the first
 * parent of the pull request's merge commit).
 * @param {string} root @returns {(sha: string) => boolean}
 */
export const measuredInputsUnchanged = (root) => (sha) =>
  runRepositoryGit({
    arguments: [
      "diff",
      "--quiet",
      sha,
      "HEAD^1",
      "--",
      ".",
      ...unmeasuredPaths,
    ],
    cwd: root,
  }).status === 0;

/**
 * Whether `sha` is the parent of HEAD, the commit a push to the branch
 * changed.
 * @param {string} root @returns {(sha: string) => boolean}
 */
export const isParentCommit = (root) => (sha) =>
  runRepositoryGit({
    arguments: ["rev-parse", "HEAD^"],
    cwd: root,
  }).stdout.trim() === sha;

/**
 * Which commits may supply the baseline. A pull request compares with the
 * base branch's tip, so an older baseline counts when no input of a metric
 * changed since. A push and a merge group compare with their parent, and
 * trailers count from the pushed commit alone, so a lagging baseline would
 * charge it with the growth of the commits between.
 * @param {string} root @param {Readonly<NodeJS.ProcessEnv>} environment
 * @returns {(sha: string) => boolean}
 */
export const baselineAccepts = (root, environment) => {
  const isAncestor = ancestorOf(root);
  const describesBaseTip = measuredInputsUnchanged(root);
  const isParent = isParentCommit(root);
  const pullRequest = (environment.GITHUB_BASE_REF ?? "") !== "";
  return (sha) =>
    pullRequest ? isAncestor(sha) && describesBaseTip(sha) : isParent(sha);
};

/**
 * CI step: writes `run-id` and `sha` outputs, empty without a baseline.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const runBaselineStep = async (environment) => {
  const baseline = await findBaselineArtifact({
    environment,
    isAncestor: baselineAccepts(repositoryRoot, environment),
  });
  if ("status" in baseline && baseline.status === "error") {
    console.error(
      `Metrics baseline: ${baseline.reason}; failing rather than passing without a comparison.`,
    );
    process.exitCode = 1;
    return;
  }
  console.info(
    "sha" in baseline
      ? `Metrics baseline: ${baseline.sha} from run ${baseline.runId}`
      : `Metrics baseline: none (${baseline.reason}); this run records a snapshot only`,
  );
  const output = environment.GITHUB_OUTPUT;
  if (output !== undefined) {
    const [runId, sha] =
      "sha" in baseline ? [baseline.runId, baseline.sha] : ["", ""];
    appendFileSync(output, `run-id=${runId}\nsha=${sha}\n`);
  }
};

if (isDirectRun(import.meta.url)) {
  if (process.argv[2] === "baseline") {
    await runBaselineStep(process.env);
  } else {
    console.error("Usage: history.mjs baseline");
    process.exitCode = 1;
  }
}
