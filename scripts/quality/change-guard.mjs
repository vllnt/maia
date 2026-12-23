import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";
import { checkCommitMessage } from "../hooks/hook/commit-message.mjs";
import { renderOutcome, timeStep } from "../hooks/hook/hook.mjs";
import { checkStagedGuard } from "../hooks/staged-files/staged-guard.mjs";
import { runChecked, runRepositoryGit } from "../lib/process.mjs";

import {
  changeIdentityProblems,
  identityFix,
} from "./public-check/identity.mjs";

/**
 * The commit-time guards that Git hooks ran alone run again in CI, so a
 * skipped hook skips nothing that merging requires:
 *
 *   change-guard.mjs content --base <commit>   the pre-commit secret and size
 *       guard, over what the commits from <commit> to HEAD add
 *   change-guard.mjs subject                   the commit-msg subject check, on
 *       the subject that lands on main
 *   change-guard.mjs identity --base <commit> [--head <commit>]
 *       every commit from <commit> to the head names GitHub noreply
 *       addresses alone: author, committer and the trailers that name a
 *       person (the rules of the public check's identity check), and its
 *       message holds no other address outside placeholder domains
 *
 * Pull requests merge by squash, so the subject that lands on main is the
 * pull request title (the variable below); for any other event the subject
 * is HEAD's own. The rules are the hooks' own functions. Nothing here
 * imports a package, so a CI job that installs no dependencies can run it; a
 * test keeps that true. Exit 0: passed. Exit 1: a finding. Exit 2: the check
 * could not run (a bad option, or a base outside the fetched history).
 */

/** The pull request title, which the workflow passes in from the event. */
export const titleVariable = "MAIA_PULL_REQUEST_TITLE";

const usage = `Usage:
  change-guard.mjs content --base <commit>
  change-guard.mjs subject
  change-guard.mjs identity --base <commit> [--head <commit>]`;
const maximumPathListBytes = 16 * 1024 * 1024;

/**
 * The full id of the commit a reference names. A reference that starts with
 * a dash could pass for a Git option, so it never reaches Git.
 * @param {string} root @param {string} reference
 */
const resolveCommit = (root, reference) => {
  const result = reference.startsWith("-")
    ? undefined
    : runRepositoryGit({
        arguments: [
          "rev-parse",
          "--verify",
          "--quiet",
          `${reference}^{commit}`,
        ],
        cwd: root,
      });
  if (result?.status !== 0) {
    throw new Error(
      `${JSON.stringify(reference)} is not a commit in the fetched history; check out the full history`,
    );
  }
  return result.stdout.trim();
};

/** The paths the commits from `base` to HEAD add, copy, change or rename. @param {string} root @param {string} base */
const changedPaths = (root, base) =>
  runChecked({
    arguments: [
      "diff",
      "--diff-filter=ACMR",
      "--name-only",
      "-z",
      base,
      "HEAD",
      "--",
    ],
    command: "git",
    cwd: root,
    maximumBufferBytes: maximumPathListBytes,
  })
    .split("\0")
    .filter((path) => path.length > 0);

/** @param {string} root @param {string} reference */
export const checkContent = (root, reference) => {
  const base = resolveCommit(root, reference);
  return checkStagedGuard({ base, paths: changedPaths(root, base), root });
};

/**
 * The addresses of every commit the head adds to the base. A pull request
 * passes its head, not the merge commit CI checks out, which GitHub writes.
 * @param {string} root @param {string} baseReference @param {string} headReference
 * @returns {Readonly<{ fix?: string; problems: ReadonlyArray<string> }>}
 */
export const checkIdentities = (root, baseReference, headReference) => {
  const base = resolveCommit(root, baseReference);
  const head = resolveCommit(root, headReference);
  const records = runChecked({
    arguments: ["rev-list", "--header", head, "--not", base],
    command: "git",
    cwd: root,
    maximumBufferBytes: maximumPathListBytes,
  })
    .split("\0")
    .filter((record) => record.trim() !== "");
  const problems = changeIdentityProblems(records);
  return problems.length === 0
    ? { problems }
    : { fix: identityFix(base.slice(0, 8)), problems };
};

/**
 * @param {Readonly<{ environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {Readonly<{ fix?: string; problems: ReadonlyArray<string> }>}
 */
export const checkSubject = ({ environment, root }) => {
  const subject =
    environment.GITHUB_EVENT_NAME === "pull_request"
      ? (environment[titleVariable] ?? "")
      : runChecked({
          arguments: ["log", "--max-count=1", "--format=%s", "HEAD"],
          command: "git",
          cwd: root,
        }).trim();
  const fix =
    "edit the pull request title; a squash merge writes it as the subject on main";
  if (subject.trim() === "") {
    return { fix, problems: ["there is no subject to check"] };
  }
  // The commit-msg check drops a line that starts with `#` as a Git comment
  // and would pass a subject such as "#12 fix the socket".
  const problems = subject.startsWith("#")
    ? [
        `subject ${JSON.stringify(subject)} starts with #, which Git reads as a comment`,
        "format: <type>(<optional scope>)!: <summary>",
      ]
    : checkCommitMessage(subject);
  return problems.length === 0 ? { problems } : { fix, problems };
};

/**
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 */
const selectCheck = ({ arguments_, environment, root }) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...arguments_],
    options: { base: { type: "string" }, head: { type: "string" } },
  });
  const { base, head } = values;
  if (positionals.length === 1 && positionals[0] === "identity" && base) {
    return {
      check: () => checkIdentities(root, base, head ?? "HEAD"),
      name: "Commit author, committer, trailer and message addresses",
    };
  }
  if (head !== undefined) throw new Error(usage);
  if (positionals.length === 1 && positionals[0] === "content" && base) {
    return {
      check: () => checkContent(root, base),
      name: "Added lines and file sizes",
    };
  }
  if (positionals.length === 1 && positionals[0] === "subject" && !base) {
    return {
      check: () => checkSubject({ environment, root }),
      name: "Subject that lands on main",
    };
  }
  throw new Error(usage);
};

/**
 * @param {Readonly<{ arguments_: ReadonlyArray<string>; environment: Readonly<NodeJS.ProcessEnv>; root: string }>} input
 * @returns {Promise<Readonly<{ lines: ReadonlyArray<string>; passed: boolean }>>}
 */
export const runChangeGuard = async (input) => {
  const { check, name } = selectCheck(input);
  const step = await timeStep(name, () => Promise.resolve(check()));
  return renderOutcome(
    "change-guard",
    { steps: [step], summary: `${name} passed` },
    step.seconds,
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    const { lines, passed } = await runChangeGuard({
      arguments_: process.argv.slice(2),
      environment: process.env,
      root: repositoryRoot,
    });
    (passed ? console.info : console.error)(lines.join("\n"));
    process.exitCode = passed ? 0 : 1;
  } catch (error) {
    console.error(
      `change-guard: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 2;
  }
}
