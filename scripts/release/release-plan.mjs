import { appendFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../lib/github-api.mjs";
import { runCommand } from "../lib/process.mjs";
import { scopeForPaths } from "../quality/change-scope.mjs";

import { RELEASE_PACKAGES } from "./npm-packages.mjs";
import { parseVersion, resolveRelease } from "./version.mjs";

/**
 * Decides whether a commit publishes, and at which version. Every release
 * needs a green CI run of its exact commit from this repository: a nightly a
 * push to main, a canary a push or a pull request run whose recorded tested
 * tree is the commit's, since such a run tests the merge with a base that
 * can move. A nightly skips a commit
 * when no public package, nor the tooling that builds one, changed since the
 * last nightly tag. Stable and next stay blocked (D-132): `resolveRelease`
 * refuses them.
 * @typedef {"canary" | "nightly"} PublishedChannel
 * @typedef {Readonly<Record<string, unknown>>} JsonObject
 * @typedef {Readonly<{ channel?: PublishedChannel; publish: boolean; reason: string; version?: string }>} ReleasePlan
 */

const nightlyTag = /^v\d+\.\d+\.\d+-nightly\.\d{8}\.[1-9]\d*$/u;
const releaseIds = new Set(RELEASE_PACKAGES.map(({ id }) => id));

/** @param {unknown} value @returns {JsonObject} */
const record = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {JsonObject} */ (value)
    : {};

/** @param {unknown} value */
const isGreenRunOf = (value, /** @type {string} */ sha, repository = "") => {
  const run = record(value);
  return (
    run.conclusion === "success" &&
    run.head_sha === sha &&
    record(run.head_repository).full_name === repository
  );
};

/**
 * Whether a CI run proves `sha` green for the channel; `artifacts` names the
 * run's artifacts and `tree` is the commit's tree.
 * @param {unknown} value
 * @param {Readonly<{ artifacts: ReadonlyArray<string>; channel: PublishedChannel; repository: string; sha: string; tree: string }>} release
 */
export const isGreenCiRun = (
  value,
  { artifacts, channel, repository, sha, tree },
) => {
  const run = record(value);
  if (!isGreenRunOf(run, sha, repository)) return false;
  if (run.event === "push") {
    return channel === "canary" || run.head_branch === "main";
  }
  return (
    channel === "canary" &&
    run.event === "pull_request" &&
    artifacts.includes(`tested-tree-${tree}`)
  );
};

/** @param {ReadonlyArray<number>} left @param {ReadonlyArray<number>} right */
const compareNumbers = (left, right) => {
  const index = left.findIndex((part, position) => part !== right[position]);
  return index === -1 ? 0 : (left[index] ?? 0) - (right[index] ?? 0);
};

/**
 * The newest nightly tag; versions compare by their numbers, so
 * `.20261022.10` follows `.20261022.9`.
 * @param {ReadonlyArray<string>} tags
 */
export const latestNightlyTag = (tags) =>
  tags
    .filter((tag) => nightlyTag.test(tag))
    .map((tag) => {
      const { major, minor, patch, prerelease } = parseVersion(tag.slice(1));
      return {
        numbers: [major, minor, patch, ...prerelease.slice(1).map(Number)],
        tag,
      };
    })
    .toSorted((left, right) => compareNumbers(right.numbers, left.numbers))[0]
    ?.tag;

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitOutput = (root, arguments_) => {
  const result = runCommand({
    arguments: arguments_,
    command: "git",
    cwd: root,
  });
  if (result.status !== 0) throw new Error(result.stderr.trim());
  return result.stdout.trim();
};

/**
 * Whether changed paths reach a public package: a change inside one, in a
 * package it depends on, or outside every package (root configuration,
 * tooling, the lockfile).
 * @param {string} root @param {ReadonlyArray<string>} paths
 */
export const reachesReleasePackage = (root, paths) => {
  const scope = scopeForPaths(root, [...paths]);
  return (
    scope.kind === "all" ||
    (scope.kind === "packages" &&
      scope.names.some((name) => releaseIds.has(name)))
  );
};

/**
 * Why a nightly of `sha` would bring nothing new, or `undefined` when it
 * should publish: the last nightly already contains the commit (its CI
 * finished after a newer one), or nothing committed since then reaches a
 * public package. The working tree plays no part.
 * @param {string} root @param {string | undefined} lastNightly @param {string} sha
 */
export const nightlySkipReason = (root, lastNightly, sha) => {
  if (lastNightly === undefined) return;
  const contained = runCommand({
    arguments: ["merge-base", "--is-ancestor", sha, lastNightly],
    command: "git",
    cwd: root,
  });
  if (contained.status === 0) return `${lastNightly} already contains ${sha}.`;
  const paths = gitOutput(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    lastNightly,
    sha,
  ])
    .split("\0")
    .filter((path) => path !== "");
  return reachesReleasePackage(root, paths)
    ? undefined
    : `No public package changed since ${lastNightly}.`;
};

/**
 * @param {Readonly<{ channel: PublishedChannel; date: string; published: ReadonlyArray<string>; root: string; skip: string | undefined }>} input
 * @returns {ReleasePlan}
 */
export const planRelease = ({ channel, date, published, root, skip }) => {
  if (skip !== undefined) return { publish: false, reason: skip };
  const { version } = resolveRelease({ channel, date, published, root });
  return { channel, publish: true, reason: `Publishing ${version}.`, version };
};

/**
 * Versions already on npm, for every public package; a package npm has never
 * seen has none, and any other failure stops the plan.
 * @param {string} root
 */
const publishedVersions = (root) =>
  RELEASE_PACKAGES.flatMap(({ id }) => {
    const result = runCommand({
      arguments: ["view", id, "versions", "--json"],
      command: "pnpm",
      cwd: root,
    });
    if (result.status !== 0) {
      const output = `${result.stdout}${result.stderr}`;
      if (output.includes("ERR_PNPM_FETCH_404")) return [];
      throw new Error(`pnpm view ${id} failed: ${output.trim()}`);
    }
    const versions = /** @type {unknown} */ (JSON.parse(result.stdout));
    return Array.isArray(versions)
      ? versions.filter((version) => typeof version === "string")
      : [];
  });

/**
 * The artifact names of a green pull request run of `sha`; none for any
 * other run, which needs none.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {unknown} value @param {string} sha
 */
const pullRequestArtifacts = async (environment, value, sha) => {
  const run = record(value);
  if (
    run.event !== "pull_request" ||
    !isGreenRunOf(run, sha, environment.GITHUB_REPOSITORY)
  ) {
    return [];
  }
  const url = repositoryApiUrl(
    environment,
    `actions/runs/${String(run.id)}/artifacts`,
  );
  url.searchParams.set("per_page", "100");
  const artifacts = record(
    await fetchGitHubJson(url, environment.GITHUB_TOKEN ?? ""),
  ).artifacts;
  return Array.isArray(artifacts)
    ? artifacts.map((artifact) => String(record(artifact).name))
    : [];
};

/**
 * @param {Readonly<{ channel: PublishedChannel; environment: Readonly<NodeJS.ProcessEnv>; sha: string }>} input
 */
const greenCiProofs = async ({ channel, environment, sha }) => {
  /** @type {ReadonlyArray<boolean>} */
  const none = [];
  const url = repositoryApiUrl(environment, "actions/workflows/ci.yml/runs");
  url.searchParams.set("head_sha", sha);
  url.searchParams.set("status", "completed");
  url.searchParams.set("per_page", "100");
  const runs = record(
    await fetchGitHubJson(url, environment.GITHUB_TOKEN ?? ""),
  ).workflow_runs;
  const tree = gitOutput(repositoryRoot, ["rev-parse", `${sha}^{tree}`]);
  return Array.isArray(runs)
    ? Promise.all(
        runs.map(async (run) =>
          isGreenCiRun(run, {
            artifacts: await pullRequestArtifacts(environment, run, sha),
            channel,
            repository: environment.GITHUB_REPOSITORY ?? "",
            sha,
            tree,
          }),
        ),
      )
    : none;
};

/**
 * @param {Readonly<{ channel: PublishedChannel; environment: Readonly<NodeJS.ProcessEnv>; sha: string }>} input
 */
const assertGreenCi = async (input) => {
  const proofs = await greenCiProofs(input);
  if (!proofs.includes(true)) {
    throw new Error(
      input.channel === "nightly"
        ? `No green CI run of a push to main exists for ${input.sha}.`
        : `No green CI run from this repository tested the tree of ${input.sha}; update the branch with its base and let CI pass.`,
    );
  }
};

/** @param {string} value @returns {PublishedChannel} */
const requireChannel = (value) => {
  if (value !== "canary" && value !== "nightly") {
    throw new TypeError(
      `Maia publishes canary and nightly builds only, not ${value} (D-132).`,
    );
  }
  return value;
};

/** @param {ReleasePlan} plan @param {string | undefined} outputPath */
const writePlan = (plan, outputPath) => {
  const lines = [
    `publish=${String(plan.publish)}`,
    `version=${plan.version ?? ""}`,
    `channel=${plan.channel ?? ""}`,
  ];
  if (outputPath !== undefined)
    appendFileSync(outputPath, `${lines.join("\n")}\n`);
  process.stdout.write(`${plan.reason}\n`);
};

const runCli = async () => {
  const { values } = parseArgs({
    options: { channel: { type: "string" }, sha: { type: "string" } },
  });
  const channel = requireChannel(values.channel ?? "");
  const sha = values.sha ?? "";
  if (gitOutput(repositoryRoot, ["rev-parse", "HEAD"]) !== sha) {
    throw new Error(`The checkout is not at the release commit ${sha}.`);
  }
  const environment = process.env;
  await assertGreenCi({ channel, environment, sha });
  const lastNightly = latestNightlyTag(
    gitOutput(repositoryRoot, ["tag", "--list", "v*"]).split("\n"),
  );
  writePlan(
    planRelease({
      channel,
      date: new Date().toISOString().slice(0, 10).replaceAll("-", ""),
      published: publishedVersions(repositoryRoot),
      root: repositoryRoot,
      skip:
        channel === "nightly"
          ? nightlySkipReason(repositoryRoot, lastNightly, sha)
          : undefined,
    }),
    environment.GITHUB_OUTPUT,
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    await runCli();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
