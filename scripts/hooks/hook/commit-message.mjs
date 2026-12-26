import { readFileSync } from "node:fs";

import { findFrenchWords } from "../../quality/lint-policy/french-words.mjs";

import { runHook, timeStep } from "./hook.mjs";

/**
 * Commit subjects follow Conventional Commits, which the release tooling
 * reads to compute versions and changelogs, and messages stay in English
 * (AGENTS.md). Git's own merge, revert and autosquash subjects pass.
 */

export const commitTypes = Object.freeze([
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
]);

const subjectPattern = new RegExp(
  `^(?:${commitTypes.join("|")})(?:\\([^()\\s]+\\))?!?: \\S`,
  "u",
);
const gitSubjectPattern =
  /^(?:Merge |Reapply "|Revert "|(?:amend|fixup|squash)! )/u;
const scissorsPattern = /^# -{24} >8 -{24}$/mu;

/**
 * The message Git keeps: no comment lines and nothing below the scissors
 * line that `git commit --verbose` adds.
 * @param {string} message
 */
export const commitText = (message) => {
  const scissors = scissorsPattern.exec(message);
  return (scissors === null ? message : message.slice(0, scissors.index))
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n")
    .trim();
};

/** @param {string} subject @returns {ReadonlyArray<string>} */
const subjectProblems = (subject) =>
  subjectPattern.test(subject) || gitSubjectPattern.test(subject)
    ? []
    : [
        `subject ${JSON.stringify(subject)} is not a Conventional Commit`,
        "format: <type>(<optional scope>)!: <summary>",
        `types: ${commitTypes.join(" ")}`,
        "examples: feat(cli): add the status command",
        "          fix(node): keep the socket under the profile directory",
        "          feat(protocol)!: rename the session operation",
      ];

/**
 * Problems with a commit message. Git itself rejects an empty message.
 * @param {string} message
 * @returns {ReadonlyArray<string>}
 */
export const checkCommitMessage = (message) => {
  const text = commitText(message);
  if (text.length === 0) return [];
  const french = findFrenchWords(text);
  return [
    ...subjectProblems(text.split("\n", 1)[0] ?? ""),
    ...(french.length === 0
      ? []
      : [`English only (AGENTS.md); French words: ${french.join(", ")}`]),
  ];
};

/** @param {string} messagePath */
const messageStep = (messagePath) =>
  timeStep("Commit message", () => {
    const problems = checkCommitMessage(readFileSync(messagePath, "utf8"));
    return Promise.resolve(
      problems.length === 0
        ? { problems }
        : {
            fix: `edit the message and retry: git commit --edit --file ${messagePath}`,
            problems,
          },
    );
  });

/**
 * Git passes the path of the message file.
 * @type {import("../run.mjs").HookRunner}
 */
export const runCommitMessage = ([messagePath]) =>
  runHook("commit-msg", async () => {
    if (messagePath === undefined) {
      throw new Error("Git passed no commit message file.");
    }
    return {
      steps: [await messageStep(messagePath)],
      summary: "Conventional Commit message",
    };
  });
