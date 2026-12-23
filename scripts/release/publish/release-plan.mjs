import { appendFileSync } from "node:fs";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../../lib/github-api.mjs";
import { runCommand } from "../../lib/process.mjs";
import { RELEASE_PACKAGES } from "../npm-packages.mjs";

import { publishedChannelOf, resolveRelease } from "./version.mjs";

/**
 * Decides whether a commit publishes, and at which version. A canary needs a
 * green CI run of its exact commit from this repository: a push, or a pull
 * request run whose recorded tested tree is the commit's, since such a run
 * tests the merge with a base that can move. Maia publishes canary builds and
 * no other channel (D-202): `resolveRelease` refuses the rest. A real run of
 * `main` publishes (`mayPublish`) a commit that `main` holds, unless the newest
 * canary already carries it, so a rerun of older source never takes `canary`
 * or `latest` back (`staleSource`). The commit need not be the tip: `main`
 * often moves on before CI on a commit finishes, and a rule for the tip alone
 * would then never publish. Any other run builds and tests and publishes
 * nothing.
 * @typedef {Readonly<Record<string, unknown>>} JsonObject
 * @typedef {Readonly<{ channel?: "canary"; publish: boolean; reason: string; release?: boolean; version?: string }>} ReleasePlan
 */

const mainRef = "refs/heads/main";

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
 * Whether a run may publish: a real run of `main`. Any other run builds and
 * tests, so `canary` and `latest` name source that `main` holds.
 * @param {Readonly<{ dryRun: boolean; ref: string }>} run
 */
export const mayPublish = ({ dryRun, ref }) => !dryRun && ref === mainRef;

/** @param {string} tag a `v*-canary.*` tag */
const isCanaryTag = (tag) => {
  try {
    return publishedChannelOf(tag.slice(1)) === "canary";
  } catch {
    return false;
  }
};

/**
 * The newest tag `publishedChannelOf` accepts (canary.10 follows canary.9), or
 * "" before the first. A refused tag cannot hide the canary on the tip.
 * @param {string} root
 */
const newestCanaryTag = (root) =>
  gitOutput(root, ["tag", "--list", "--sort=-version:refname", "v*-canary.*"])
    .split("\n")
    .find(isCanaryTag) ?? "";

/**
 * Whether `main` holds the compared commit, from a GitHub comparison of that
 * commit with the tip of `main`: the tip is the same commit or ahead of it.
 * @param {unknown} value
 */
export const onMainOf = (value) => {
  const status = record(value).status;
  if (typeof status !== "string" || status === "") {
    throw new TypeError("GitHub did not compare the commit with main.");
  }
  return status === "identical" || status === "ahead";
};

/**
 * Why `sha` may not publish, or "" when it may. `main` must hold it
 * (`onMain`: the tip `tip` is it or descends from it), and the newest canary
 * must not already carry it: a canary of a descendant already holds its
 * changes, and publishing it again would take `canary` and `latest` back to
 * older code.
 * @param {Readonly<{ onMain: boolean; root: string; sha: string; tip: string }>} source
 */
export const staleSource = ({ onMain, root, sha, tip }) => {
  if (!onMain) {
    return `main (${tip}) does not hold ${sha}; only a commit of main may take canary and latest.`;
  }
  const tag = newestCanaryTag(root);
  if (tag === "") return "";
  const carried = runCommand({
    arguments: ["merge-base", "--is-ancestor", sha, `${tag}^{commit}`],
    command: "git",
    cwd: root,
  });
  if (carried.status === 0) {
    return `${tag} already carries ${sha}; there is nothing new to publish.`;
  }
  if (carried.status !== 1) throw new Error(carried.stderr.trim());
  return "";
};

/**
 * `source` is a real run of `main`: its commit, the tip and whether `main`
 * holds the commit; omitted otherwise.
 * @param {Readonly<{ published: ReadonlyArray<string>; root: string; source?: Readonly<{ onMain: boolean; sha: string; tip: string }> }>} input
 * @returns {ReleasePlan}
 */
export const planRelease = ({ published, root, source }) => {
  const stale = source === undefined ? "" : staleSource({ root, ...source });
  if (stale !== "")
    return { publish: false, reason: `Not publishing: ${stale}` };
  const { channel, version } = resolveRelease({
    channel: "canary",
    published,
    root,
  });
  const release = source !== undefined;
  return {
    channel,
    publish: true,
    reason: release
      ? `Publishing ${version}.`
      : `Building ${version} and publishing nothing: only a real run of main publishes.`,
    release,
    version,
  };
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
      `Maia publishes canary builds only, not ${value} (D-202).`,
    );
  }
};

/** The commit `main` points at, from its GitHub reference. @param {unknown} value */
export const tipOf = (value) => {
  const sha = record(record(value).object).sha;
  if (typeof sha !== "string" || sha === "") {
    throw new TypeError("GitHub did not name the tip of main.");
  }
  return sha;
};

/** @param {Readonly<NodeJS.ProcessEnv>} environment */
const mainTip = async (environment) =>
  tipOf(
    await fetchGitHubJson(
      repositoryApiUrl(environment, "git/ref/heads/main"),
      environment.GITHUB_TOKEN ?? "",
    ),
  );

/**
 * Whether `main` (`tip`) holds `sha`, from GitHub, since the tip may be newer
 * than the history this checkout fetched.
 * @param {Readonly<NodeJS.ProcessEnv>} environment @param {string} sha @param {string} tip
 */
const mainHolds = async (environment, sha, tip) =>
  onMainOf(
    await fetchGitHubJson(
      repositoryApiUrl(environment, `compare/${sha}...${tip}`),
      environment.GITHUB_TOKEN ?? "",
    ),
  );

/** @param {ReleasePlan} plan @param {string | undefined} outputPath */
const writePlan = (plan, outputPath) => {
  const lines = [
    `publish=${String(plan.publish)}`,
    `release=${String(plan.release === true)}`,
    `version=${plan.version ?? ""}`,
    `channel=${plan.channel ?? ""}`,
  ];
  if (outputPath !== undefined)
    appendFileSync(outputPath, `${lines.join("\n")}\n`);
  process.stdout.write(`${plan.reason}\n`);
};

const parseArguments = () => {
  const { values } = parseArgs({
    options: {
      channel: { type: "string" },
      ["dry-run"]: { type: "string" },
      ref: { type: "string" },
      sha: { type: "string" },
    },
  });
  requireCanary(values.channel ?? "");
  if (values.ref === undefined || values.ref === "") {
    throw new Error("Expected --ref, the Git reference the run started from.");
  }
  return {
    dryRun: values["dry-run"] === "true",
    ref: values.ref,
    sha: values.sha ?? "",
  };
};

const runCli = async () => {
  const { dryRun, ref, sha } = parseArguments();
  if (gitOutput(repositoryRoot, ["rev-parse", "HEAD"]) !== sha) {
    throw new Error(`The checkout is not at the release commit ${sha}.`);
  }
  const environment = process.env;
  await assertGreenCi({ environment, sha });
  const tip = mayPublish({ dryRun, ref }) ? await mainTip(environment) : "";
  const source =
    tip === ""
      ? undefined
      : { onMain: await mainHolds(environment, sha, tip), sha, tip };
  writePlan(
    planRelease({
      published: publishedVersions(repositoryRoot),
      root: repositoryRoot,
      source,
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
