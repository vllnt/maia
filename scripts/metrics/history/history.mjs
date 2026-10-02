import console from "node:console";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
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
  return typeof sha === "string" &&
    commitPattern.test(sha) &&
    run.head_branch === branch &&
    typeof run.id === "number" &&
    typeof artifact.created_at === "string"
    ? [{ createdAt: artifact.created_at, runId: String(run.id), sha }]
    : [];
};

/**
 * The newest usable artifact in an artifacts listing.
 * @param {unknown} body
 * @param {Readonly<{ branch: string; current: string | undefined; isAncestor: (sha: string) => boolean }>} context
 * @returns {Baseline}
 */
const newestBaseline = (body, { branch, current, isAncestor }) => {
  const artifacts =
    isRecord(body) && Array.isArray(body.artifacts) ? body.artifacts : [];
  const newest = artifacts
    .flatMap((artifact) => candidate(artifact, branch))
    .filter(({ sha }) => sha !== current && isAncestor(sha))
    .toSorted((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    )[0];
  return newest === undefined
    ? {
        reason: `no ${baselineArtifactName} artifact for an ancestor of HEAD`,
        status: "none",
      }
    : { runId: newest.runId, sha: newest.sha };
};

/**
 * The newest baseline artifact uploaded by a run of this branch for a commit
 * that is an ancestor of HEAD, other than HEAD itself.
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; fetchJson?: FetchJson; isAncestor: (sha: string) => boolean }>} input
 * @returns {Promise<Baseline>}
 */
export const findBaselineArtifact = async ({
  environment,
  fetchJson = fetchGitHubJson,
  isAncestor,
}) => {
  const token = environment.GITHUB_TOKEN ?? "";
  const branch = environment.GITHUB_REF_NAME ?? "";
  if ([branch, environment.GITHUB_REPOSITORY ?? "", token].includes("")) {
    return {
      reason: "GITHUB_TOKEN, GITHUB_REPOSITORY or GITHUB_REF_NAME is missing",
      status: "error",
    };
  }
  const url = repositoryApiUrl(environment, "actions/artifacts");
  url.searchParams.set("name", baselineArtifactName);
  url.searchParams.set("per_page", "100");
  try {
    return newestBaseline(await fetchJson(url, token), {
      branch,
      current: environment.GITHUB_SHA,
      isAncestor,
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
 * CI step: writes `run-id` and `sha` outputs, empty without a baseline.
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 */
const runBaselineStep = async (environment) => {
  const baseline = await findBaselineArtifact({
    environment,
    isAncestor: ancestorOf(repositoryRoot),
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
