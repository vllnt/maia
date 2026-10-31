import { appendFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../lib/github-api.mjs";
import { runCommand } from "../lib/process.mjs";

import { RELEASE_PACKAGES } from "./npm-packages.mjs";
import { resolveRelease } from "./version.mjs";

/**
 * Decides whether a commit publishes, and at which version. A canary needs a
 * green CI run of its exact commit from this repository: a push, or a pull
 * request run whose recorded tested tree is the commit's, since such a run
 * tests the merge with a base that can move. Stable, next and nightly stay
 * blocked (D-132, D-185): `resolveRelease` refuses them.
 * @typedef {Readonly<Record<string, unknown>>} JsonObject
 * @typedef {Readonly<{ channel?: "canary"; publish: boolean; reason: string; version?: string }>} ReleasePlan
 */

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
 * Whether a CI run proves `sha` green; `artifacts` names the run's artifacts
 * and `tree` is the commit's tree.
 * @param {unknown} value
 * @param {Readonly<{ artifacts: ReadonlyArray<string>; repository: string; sha: string; tree: string }>} release
 */
export const isGreenCiRun = (value, { artifacts, repository, sha, tree }) => {
  const run = record(value);
  if (!isGreenRunOf(run, sha, repository)) return false;
  return (
    run.event === "push" ||
    (run.event === "pull_request" && artifacts.includes(`tested-tree-${tree}`))
  );
};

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
 * @param {Readonly<{ published: ReadonlyArray<string>; root: string }>} input
 * @returns {ReleasePlan}
 */
export const planRelease = ({ published, root }) => {
  const { channel, version } = resolveRelease({
    channel: "canary",
    published,
    root,
  });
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
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; sha: string }>} input
 */
const greenCiProofs = async ({ environment, sha }) => {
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
            repository: environment.GITHUB_REPOSITORY ?? "",
            sha,
            tree,
          }),
        ),
      )
    : none;
};

/**
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; sha: string }>} input
 */
const assertGreenCi = async (input) => {
  const proofs = await greenCiProofs(input);
  if (!proofs.includes(true)) {
    throw new Error(
      `No green CI run from this repository tested the tree of ${input.sha}; update the branch with its base and let CI pass.`,
    );
  }
};

/** @param {string} value */
const requireCanary = (value) => {
  if (value !== "canary") {
    throw new TypeError(
      `Maia publishes canary builds only, not ${value} (D-132, D-185).`,
    );
  }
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
  requireCanary(values.channel ?? "");
  const sha = values.sha ?? "";
  if (gitOutput(repositoryRoot, ["rev-parse", "HEAD"]) !== sha) {
    throw new Error(`The checkout is not at the release commit ${sha}.`);
  }
  const environment = process.env;
  await assertGreenCi({ environment, sha });
  writePlan(
    planRelease({
      published: publishedVersions(repositoryRoot),
      root: repositoryRoot,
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
