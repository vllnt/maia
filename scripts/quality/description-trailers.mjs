import console from "node:console";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { trailerValues } from "../lib/commit-message.mjs";
import { fetchGitHubJson, repositoryApiUrl } from "../lib/github-api.mjs";
import { runRepositoryGit } from "../lib/process.mjs";

/**
 * The merge queue writes a squash commit's message from the pull request
 * title and description, not from the commit messages. A trailer that
 * accepts an exception (`Growth-Accepted`, `Metrics-Accepted`) and sits in a
 * commit message alone vanishes there, and the merge group's run fails after
 * the wait. This check fails the pull request first: each such trailer of its
 * commits must repeat in the last paragraph of its description, where a
 * squash message keeps trailers. It fetches the description from the GitHub
 * API on each run, so a rerun after an edit sees the new text. It imports no
 * dependency: the CI job installs none. `--print` prints, with the same
 * parser, the paragraph that passes this check, and reads no description.
 */

/** @typedef {Readonly<{ failed: boolean; message: string }>} Verdict */

const acceptanceKeys = ["Growth-Accepted", "Metrics-Accepted"];
const paragraphBreak = /\n(?:[\t ]*\n)+/u;

/** @param {string} value */
const collapse = (value) => value.trim().replaceAll(/\s+/gu, " ");

/** @param {string} description */
const lastParagraph = (description) =>
  description.replaceAll("\r\n", "\n").trimEnd().split(paragraphBreak).at(-1) ??
  "";

/**
 * The trailer lines the commits carry and the last paragraph of the
 * description lacks, one per distinct value, in key order. A last paragraph
 * whose first line is not a trailer has no trailers, as in a squash message.
 * @param {string} log `git log -z --format=%B` of the change @param {string} description
 * @returns {ReadonlyArray<string>}
 */
export const missingTrailers = (log, description) => {
  const paragraph = lastParagraph(description);
  return acceptanceKeys.flatMap((key) => {
    const kept = new Set(trailerValues(paragraph, key).map(collapse));
    return [...new Set(trailerValues(log, key).map(collapse))]
      .filter((value) => !kept.has(value))
      .map((value) => `${key}: ${value}`);
  });
};

/**
 * The last paragraph a description needs for this check to pass: every
 * acceptance trailer the commits carry, once, in key order. Empty when they
 * carry none.
 * @param {string} log `git log -z --format=%B` of the change
 * @returns {string}
 */
export const trailerParagraph = (log) => missingTrailers(log, "").join("\n");

/**
 * @param {Readonly<NodeJS.ProcessEnv>} environment
 * @param {import("../lib/github-api.mjs").FetchJson} fetchJson
 * @returns {Promise<string>}
 */
const readDescription = async (environment, fetchJson) => {
  const number = /^refs\/pull\/(\d+)\/merge$/u.exec(
    environment.GITHUB_REF ?? "",
  )?.[1];
  if (number === undefined) {
    throw new Error("GITHUB_REF is not refs/pull/<number>/merge");
  }
  const token = environment.GITHUB_TOKEN ?? "";
  if (token === "") throw new Error("GITHUB_TOKEN is not set");
  const pull = await fetchJson(
    repositoryApiUrl(environment, `pulls/${number}`),
    token,
  );
  const body =
    typeof pull === "object" && pull !== null && "body" in pull
      ? pull.body
      : undefined;
  if (body === null) return "";
  if (typeof body !== "string") {
    throw new TypeError("the answer has no text in its body field");
  }
  return body;
};

/** @param {string} message @returns {Verdict} */
const pass = (message) => ({ failed: false, message });

/** @param {string} message @returns {Verdict} */
const fail = (message) => ({ failed: true, message });

/** @param {ReadonlyArray<string>} missing */
const missingMessage = (missing) =>
  [
    "The merge queue squashes with the pull request description, which lacks a trailer that its commits carry:",
    ...missing.map(
      (line) =>
        `Add this line to the last paragraph of the pull request description, then rerun this job: ${line}`,
    ),
  ].join("\n");

/**
 * @param {Readonly<{
 *   environment: Readonly<NodeJS.ProcessEnv>;
 *   fetchJson?: import("../lib/github-api.mjs").FetchJson;
 *   log: string;
 * }>} options
 * @returns {Promise<Verdict>}
 */
export const checkDescriptionTrailers = async ({
  environment,
  fetchJson = fetchGitHubJson,
  log,
}) => {
  // Against an empty description, every trailer of the commits is missing.
  const carried = missingTrailers(log, "");
  if (carried.length === 0) {
    return pass(
      "The commits carry no acceptance trailer; nothing to repeat in the pull request description.",
    );
  }
  /** @type {string} */
  let description;
  try {
    description = await readDescription(environment, fetchJson);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return fail(`Cannot read the pull request description: ${reason}.`);
  }
  const missing = missingTrailers(log, description);
  return missing.length === 0
    ? pass(
        `The last paragraph of the pull request description repeats the ${String(carried.length)} acceptance trailer(s) of its commits.`,
      )
    : fail(missingMessage(missing));
};

/**
 * The messages of the commits since their merge base with `base`, oldest
 * first, so a printed paragraph follows commit order.
 * @param {string} root @param {string} base
 */
export const commitLog = (root, base) => {
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) => {
    const result = runRepositoryGit({
      arguments: arguments_,
      cwd: root,
      maximumBufferBytes: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new Error(`git ${arguments_.join(" ")} failed: ${result.stderr}`);
    }
    return result.stdout;
  };
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  return git(["log", "-z", "--reverse", "--format=%B", `${mergeBase}..HEAD`]);
};

/**
 * @param {ReadonlyArray<string>} arguments_
 * @returns {Readonly<{ base: string; print: boolean }>}
 */
const parseArguments = (arguments_) => {
  const others = arguments_.filter((argument) => argument !== "--print");
  const [option, base, ...rest] = others;
  if (
    option === "--base" &&
    base !== undefined &&
    rest.length === 0 &&
    arguments_.length - others.length <= 1
  ) {
    return { base, print: others.length < arguments_.length };
  }
  throw new Error(
    "Usage: node scripts/quality/description-trailers.mjs [--print] --base <commit>",
  );
};

/**
 * @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<number>} the exit code
 */
const runCommandLine = async (arguments_) => {
  const { base, print } = parseArguments(arguments_);
  const log = commitLog(repositoryRoot, base);
  if (print) {
    const paragraph = trailerParagraph(log);
    if (paragraph !== "") console.info(paragraph);
    return 0;
  }
  const verdict = await checkDescriptionTrailers({
    environment: process.env,
    log,
  });
  (verdict.failed ? console.error : console.info)(verdict.message);
  return verdict.failed ? 1 : 0;
};

if (isDirectRun(import.meta.url)) {
  try {
    process.exitCode = await runCommandLine(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
