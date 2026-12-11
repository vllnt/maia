import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { repositoryRoot } from "../dev/environment.mjs";
import { trailerValues } from "../lib/commit-message.mjs";
import { assertFullHistory } from "../metrics/verdict/acceptance.mjs";

import { runGit } from "./change-scope.mjs";
import { comparisonBase } from "./known-test-failures.mjs";

/**
 * Line budgets for the agent instruction files
 * (docs/contributing/development.mdx#instruction-budgets): every tracked
 * `AGENTS.md`. A budget is the file's exact length, so a file that grows
 * fails, and a file that shrinks fails until someone lowers its budget to
 * match. A budget above the base's (under a renamed file's base path too)
 * fails, unless a commit since the base carries an
 * `Instruction-Budget-Accepted: <path>: <reason>` trailer, which the pull
 * request description repeats (description-trailers.mjs checks it).
 */
export const budgetsPath = "scripts/quality/instruction-budget.json";
const acceptedTrailer = "Instruction-Budget-Accepted";

/** @typedef {Readonly<Record<string, number>>} Budgets */

/**
 * The inputs of the check: the budgets, and the base's budgets with the
 * paths whose raise a trailer accepts, when the base has the file, and the
 * errors that kept the comparison from running.
 * @typedef {Readonly<{ accepted?: ReadonlyArray<string>; base?: Budgets; errors?: ReadonlyArray<string>; root: string; table: Budgets }>} BudgetInput
 */

/** @param {string} root @returns {ReadonlyArray<string>} */
const instructionFiles = (root) =>
  runGit(
    root,
    "ls-files -z --cached --others --exclude-standard -- :(glob)**/AGENTS.md".split(
      " ",
    ),
  )
    .stdout.split("\0")
    .filter((path) => path !== "" && existsSync(join(root, path)));

/**
 * The finding for one instruction file, if it has no budget or misses it.
 * @param {BudgetInput} input @param {string} path
 * @returns {ReadonlyArray<string>}
 */
const fileFindings = ({ root, table }, path) => {
  const lines = readFileSync(join(root, path), "utf8").split("\n").length - 1;
  const budget = table[path];
  if (budget === undefined)
    return [
      `${path}: has no line budget; add "${path}": ${String(lines)} to ${budgetsPath}`,
    ];
  if (lines > budget)
    return [
      `${path}: ${String(lines)} lines, over its budget of ${String(budget)}; shorten it and move detail to the docs page it points at`,
    ];
  return lines < budget
    ? [
        `${path}: ${String(lines)} lines, under its budget of ${String(budget)}; lower its budget to ${String(lines)} in ${budgetsPath} (budgets only go down)`,
      ]
    : [];
};

/**
 * One finding per instruction file over or under its budget or without one,
 * per budget that names no file, and per budget raised above the base's
 * without an accepting trailer; each names the fix.
 * @param {BudgetInput} input
 * @returns {ReadonlyArray<string>}
 */
export const checkInstructionBudgets = (input) => {
  const { accepted = [], base = {}, errors = [], root, table } = input;
  const files = instructionFiles(root);
  return [
    ...errors,
    ...files.flatMap((path) => fileFindings(input, path)),
    ...Object.entries(table).flatMap(([path, budget]) => {
      const before = base[path];
      if (!files.includes(path))
        return [
          `${path}: has a line budget but no file; remove its entry from ${budgetsPath}`,
        ];
      return before !== undefined && budget > before && !accepted.includes(path)
        ? [
            `${path}: its budget rose from ${String(before)} to ${String(budget)}; budgets only go down, so shorten it, or accept the raise with an "${acceptedTrailer}: ${path}: <reason>" trailer in a commit and in the last paragraph of the pull request description`,
          ]
        : [];
    }),
  ];
};

/**
 * The paths whose raise a commit since `since` accepts with a path, a colon
 * and a reason; it throws in a shallow checkout.
 * @param {string} root @param {string} since
 */
const acceptedRaises = (root, since) => {
  assertFullHistory(root, since);
  return trailerValues(
    runGit(root, ["log", "-z", "--format=%B", `${since}..HEAD`]).stdout,
    acceptedTrailer,
  ).flatMap((value) => /^([^:\s]+)\s*:\s*\S/u.exec(value)?.slice(1, 2) ?? []);
};

/**
 * The base's budgets, each under the new path of an `AGENTS.md` renamed since.
 * @param {string} root @param {string} base @param {Budgets} budgets
 * @returns {Budgets}
 */
const renamedBase = (root, base, budgets) => {
  const fields = runGit(root, [
    "diff",
    "-z",
    "--name-status",
    "--find-renames",
    "--diff-filter=R",
    base,
    "--",
    ":(glob)**/AGENTS.md",
  ]).stdout.split("\0");
  /** @type {ReadonlyArray<readonly [string, number]>} */
  const renamed = fields.flatMap((field, index) => {
    const before = budgets[fields[index + 1] ?? ""];
    return field.startsWith("R") && before !== undefined
      ? [[fields[index + 2] ?? "", before]]
      : [];
  });
  return Object.fromEntries([...Object.entries(budgets), ...renamed]);
};

/**
 * The repository's input: its budgets, compared with the base CI names in
 * KNOWN_FAILURES_BASE (a local run uses the default base). A base that has
 * no budgets file accepts every budget, and this reads the trailers when a
 * budget rose.
 * @param {string} [root]
 * @param {Readonly<{ base: string; required: boolean }>} [comparison]
 * @returns {BudgetInput}
 */
export const repositoryBudgets = (
  root = repositoryRoot,
  { base, required } = comparisonBase(process.env),
) => {
  /** @type {Budgets} */
  const table = JSON.parse(readFileSync(join(root, budgetsPath), "utf8"));
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  const shown = runGit(root, ["show", `${base}:${budgetsPath}`]);
  if (mergeBase.status !== 0) {
    const missing = `${budgetsPath}: the base ${base} is not in this clone; fetch it`;
    return { errors: required ? [missing] : [], root, table };
  }
  if (shown.status !== 0) return { root, table };
  /** @type {Budgets} */
  const baseBudgets = JSON.parse(shown.stdout);
  const before = renamedBase(root, base, baseBudgets);
  const rose = Object.entries(table).some(
    ([path, budget]) => budget > (before[path] ?? budget),
  );
  try {
    const since = mergeBase.stdout.trim();
    const accepted = rose ? acceptedRaises(root, since) : [];
    return { accepted, base: before, root, table };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { base: before, errors: [`${budgetsPath}: ${reason}`], root, table };
  }
};
