import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import { CANARY_PACKAGES } from "./canary-packages.mjs";

/**
 * @typedef {Record<string, unknown>} JsonObject
 * @typedef {Readonly<{ directory: string; id: string }>} ReleasePackage
 * @typedef {Readonly<{ status: number | null; stderr: string; stdout: string }>} CommandResult
 * @typedef {(arguments_: ReadonlyArray<string>) => CommandResult} GitCommand
 * @typedef {(arguments_: ReadonlyArray<string>, options: { cwd: string }) => CommandResult} GitRunner
 */

export const BLOCKED_STABLE_TAG = "v0.1.0";
export const RETIRED_NPM_PACKAGES = Object.freeze(["@maiaos/local-ipc"]);

const canaryRefPattern = /^refs\/tags\/(v(0\.1\.0-canary\.([1-9][0-9]*)))$/u;
const fullShaPattern = /^[0-9a-f]{40}$/u;
const dependencyFields = Object.freeze([
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
]);
const maximumApiResponseBytes = 1024 * 1024;
const retiredPackageIds = new Set(RETIRED_NPM_PACKAGES);

/** @param {unknown} value @param {string} label @returns {JsonObject} */
const requireObject = (value, label) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object.`);
  }
  return /** @type {JsonObject} */ (value);
};

/** @param {string} ref */
export const classifyReleaseRef = (ref) => {
  if (ref === `refs/tags/${BLOCKED_STABLE_TAG}`) {
    return Object.freeze({
      channel: "stable-blocked",
      publish: false,
      tag: BLOCKED_STABLE_TAG,
      version: "0.1.0",
    });
  }
  const match = canaryRefPattern.exec(ref);
  if (match === null) {
    throw new TypeError(
      "Release ref must be refs/tags/v0.1.0-canary.N with N a positive integer without a leading zero, or the blocked future stable ref refs/tags/v0.1.0.",
    );
  }
  return Object.freeze({
    channel: "canary",
    publish: true,
    tag: match[1] ?? "",
    version: match[2] ?? "",
  });
};

/** @param {string} value @param {string} label */
const assertFullSha = (value, label) => {
  if (!fullShaPattern.test(value)) {
    throw new TypeError(`${label} must be a full lowercase Git commit SHA.`);
  }
};

/** @type {GitRunner} */
const runGit = (arguments_, options) => {
  const result = spawnSync("git", arguments_, {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
  };
};

/** @param {GitCommand} command @param {string} ref @param {string} sha */
const assertExactReleaseCommit = (command, ref, sha) => {
  const observations = [
    command(["rev-parse", "--verify", "HEAD^{commit}"]),
    command(["rev-parse", "--verify", `${ref}^{commit}`]),
    command(["cat-file", "-t", sha]),
  ];
  if (
    observations.some(({ status }) => status !== 0) ||
    observations[0]?.stdout.trim() !== sha ||
    observations[1]?.stdout.trim() !== sha ||
    observations[2]?.stdout.trim() !== "commit"
  ) {
    throw new Error(
      "The checked-out commit, pushed lightweight tag, and GITHUB_SHA must identify the same exact commit.",
    );
  }
};

/**
 * @param {{ ref: string; root?: string; run?: GitRunner; sha: string }} input
 */
export const assertLocalReleaseGitEvidence = ({
  ref,
  root = repositoryRoot,
  run = runGit,
  sha,
}) => {
  const release = classifyReleaseRef(ref);
  if (release.channel !== "canary") return release;
  assertFullSha(sha, "GITHUB_SHA");
  /** @type {GitCommand} */
  const command = (arguments_) => run(arguments_, { cwd: root });
  assertExactReleaseCommit(command, ref, sha);
  if (
    command(["merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"])
      .status !== 0
  ) {
    throw new Error(
      "The tagged commit is not an ancestor of the fetched origin/main ref.",
    );
  }
  return release;
};

/** @param {JsonObject} candidate @param {string} repository @param {string} sha */
const isTrustedCiRun = (candidate, repository, sha) => {
  const headRepository = requireObject(
    Reflect.get(candidate, "head_repository"),
    "workflow run head_repository",
  );
  return (
    Reflect.get(candidate, "conclusion") === "success" &&
    Reflect.get(candidate, "event") === "push" &&
    Reflect.get(candidate, "head_branch") === "main" &&
    Reflect.get(candidate, "head_sha") === sha &&
    Reflect.get(headRepository, "full_name") === repository
  );
};

/**
 * @param {{ payload: unknown; repository: string; sha: string }} input
 */
export const selectTrustedCiRun = ({ payload, repository, sha }) => {
  assertFullSha(sha, "release SHA");
  const response = requireObject(payload, "GitHub Actions response");
  const workflowRuns = Reflect.get(response, "workflow_runs");
  if (!Array.isArray(workflowRuns) || workflowRuns.length > 100) {
    throw new TypeError(
      "GitHub Actions response must contain at most 100 workflow runs.",
    );
  }
  const run = workflowRuns
    .map((value, index) =>
      requireObject(value, `workflow run ${String(index)}`),
    )
    .find((candidate) => isTrustedCiRun(candidate, repository, sha));
  if (run === undefined) {
    throw new Error(
      "No successful trusted CI run exists for this exact commit from a same-repository push to main. Wait for main CI to pass before creating the tag; pull-request CI is insufficient.",
    );
  }
  return run;
};

/** @param {string} repository */
const assertRepository = (repository) => {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) {
    throw new TypeError("GITHUB_REPOSITORY must be an owner/name pair.");
  }
};

/** @param {string} apiUrl @param {string} repository @param {string} sha */
const trustedCiUrl = (apiUrl, repository, sha) => {
  const url = new URL(
    `/repos/${repository}/actions/workflows/ci.yml/runs`,
    `${apiUrl}/`,
  );
  if (url.protocol !== "https:") {
    throw new TypeError("GITHUB_API_URL must use HTTPS.");
  }
  [
    ["branch", "main"],
    ["event", "push"],
    ["head_sha", sha],
    ["per_page", "100"],
    ["status", "completed"],
  ].forEach(([name = "", value = ""]) => {
    url.searchParams.set(name, value);
  });
  return url;
};

/** @param {Response} response @param {string} repository @param {string} sha */
const selectTrustedCiResponse = async (response, repository, sha) => {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `GitHub Actions API returned HTTP ${String(response.status)}.`,
    );
  }
  if (Buffer.byteLength(body, "utf8") > maximumApiResponseBytes) {
    throw new RangeError("GitHub Actions API response exceeds one MiB.");
  }
  return selectTrustedCiRun({
    payload: /** @type {unknown} */ (JSON.parse(body)),
    repository,
    sha,
  });
};

/**
 * @param {{ apiUrl: string; fetchImplementation: (url: URL, input: RequestInit) => Promise<Response>; repository: string; sha: string; token: string }} input
 */
export const fetchTrustedCiRun = async ({
  apiUrl,
  fetchImplementation,
  repository,
  sha,
  token,
}) => {
  assertRepository(repository);
  assertFullSha(sha, "release SHA");
  if (token === "") throw new TypeError("GITHUB_TOKEN is required.");
  const response = await fetchImplementation(
    trustedCiUrl(apiUrl, repository, sha),
    {
      headers: Object.fromEntries([
        ["Accept", "application/vnd.github+json"],
        ["Authorization", `Bearer ${token}`],
        ["X-GitHub-Api-Version", "2022-11-28"],
      ]),
    },
  );
  return selectTrustedCiResponse(response, repository, sha);
};

/**
 * @param {{ manifests: ReadonlyMap<string, JsonObject>; packages?: ReadonlyArray<ReleasePackage> }} input
 */
export const retiredReleaseClosureFindings = ({
  manifests,
  packages = CANARY_PACKAGES,
}) => {
  /** @type {string[]} */
  const findings = [];
  packages.forEach(({ id }) => {
    if (retiredPackageIds.has(id))
      findings.push(`${id} is in the release closure`);
    const manifest = manifests.get(id);
    if (manifest === undefined) {
      throw new TypeError(`Missing release manifest for ${id}.`);
    }
    dependencyFields.forEach((field) => {
      if (manifest[field] === undefined) return;
      const dependencies = requireObject(manifest[field], `${id} ${field}`);
      Object.keys(dependencies).forEach((dependency) => {
        if (retiredPackageIds.has(dependency)) {
          findings.push(`${id} ${field} references ${dependency}`);
        }
      });
    });
  });
  return Object.freeze(findings);
};

/**
 * @param {{ packages?: ReadonlyArray<ReleasePackage>; root?: string }} [input]
 */
export const assertNoRetiredReleaseClosure = ({
  packages = CANARY_PACKAGES,
  root = repositoryRoot,
} = {}) => {
  const manifests = new Map(
    packages.map(({ directory, id }) => [
      id,
      requireObject(
        /** @type {unknown} */ (
          JSON.parse(
            readFileSync(join(root, directory, "package.json"), "utf8"),
          )
        ),
        `${id} package manifest`,
      ),
    ]),
  );
  const findings = retiredReleaseClosureFindings({ manifests, packages });
  if (findings.length > 0) {
    throw new Error(
      `Canary publication is blocked because the release closure still contains retired npm package @maiaos/local-ipc: ${findings.join("; ")}. Migrate its SDK and Node consumers before changing the closure; do not republish the retired package.`,
    );
  }
};

const classifyCommand = () => {
  const release = classifyReleaseRef(
    Reflect.get(process.env, "GITHUB_REF") ?? "",
  );
  console.log(`channel=${release.channel}`);
  console.log(`publish=${String(release.publish)}`);
  console.log(`tag=${release.tag}`);
  console.log(`version=${release.version}`);
};

const verifyCommand = async () => {
  const ref = Reflect.get(process.env, "GITHUB_REF") ?? "";
  const sha = Reflect.get(process.env, "GITHUB_SHA") ?? "";
  const release = assertLocalReleaseGitEvidence({ ref, sha });
  if (release.channel !== "canary") {
    throw new Error("Only a canary ref may enter publication preflight.");
  }
  assertNoRetiredReleaseClosure();
  const run = await fetchTrustedCiRun({
    apiUrl: Reflect.get(process.env, "GITHUB_API_URL") ?? "",
    fetchImplementation: globalThis.fetch,
    repository: Reflect.get(process.env, "GITHUB_REPOSITORY") ?? "",
    sha,
    token: Reflect.get(process.env, "GITHUB_TOKEN") ?? "",
  });
  console.log(
    `Trusted main CI ${String(run.id)} succeeded for ${sha}; canary preflight passed.`,
  );
};

const runCli = async () => {
  const { positionals } = parseArgs({ allowPositionals: true, strict: true });
  if (positionals.length !== 1) {
    throw new TypeError("Expected classify or verify.");
  }
  if (positionals[0] === "classify") {
    classifyCommand();
    return;
  }
  if (positionals[0] === "verify") {
    await verifyCommand();
    return;
  }
  throw new TypeError("Expected classify or verify.");
};

if (isDirectRun(import.meta.url)) await runCli();
