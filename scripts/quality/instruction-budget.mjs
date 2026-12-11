import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { repositoryRoot } from "../dev/environment.mjs";
import { trailerValues } from "../lib/commit-message.mjs";

import { runGit } from "./change-scope.mjs";
import { comparisonBase } from "./known-test-failures.mjs";

/**
 * Line budgets for the agent instruction files
 * (docs/contributing/development.mdx#instruction-budgets): every tracked
 * `AGENTS.md`. A budget is the file's exact length, so a file that grows
 * fails, and a file that shrinks fails until someone lowers its budget to
 * match. A budget above the base's fails too, unless a commit since the base
 * carries an `Instruction-Budget-Accepted: <path>: <reason>` trailer.
 */
export const budgetsPath = "scripts/quality/instruction-budget.json";
const acceptedTrailer = "Instruction-Budget-Accepted";

/** @typedef {Readonly<Record<string, number>>} Budgets */

/**
 * The inputs of the check: the budgets, and the base's budgets with the
 * paths whose raise a trailer accepts, when the base has the file.
 * @typedef {Readonly<{ accepted?: ReadonlyArray<string>; base?: Budgets; root: string; table: Budgets }>} BudgetInput
 */

/** @param {string} root @returns {ReadonlyArray<string>} */
const instructionFiles = (root) =>
  runGit(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ":(glob)**/AGENTS.md",
  ])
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
  const { accepted = [], base = {}, root, table } = input;
  const files = instructionFiles(root);
  return [
    ...files.flatMap((path) => fileFindings(input, path)),
    ...Object.entries(table).flatMap(([path, budget]) => {
      const before = base[path];
      if (!files.includes(path))
        return [
          `${path}: has a line budget but no file; remove its entry from ${budgetsPath}`,
        ];
      return before !== undefined && budget > before && !accepted.includes(path)
        ? [
            `${path}: its budget rose from ${String(before)} to ${String(budget)}; budgets only go down, so shorten it, or accept the raise with an "${acceptedTrailer}: ${path}: <reason>" trailer`,
          ]
        : [];
    }),
  ];
};

/**
 * The paths whose budget raise a commit since `since` accepts.
 * @param {string} root @param {string} since
 * @returns {ReadonlyArray<string>}
 */
const acceptedRaises = (root, since) =>
  trailerValues(
    runGit(root, ["log", "-z", "--format=%B", `${since}..HEAD`]).stdout,
    acceptedTrailer,
  ).map((value) => value.split(":")[0]?.trim() ?? "");

/**
 * The repository's input: its budgets, compared with the base CI names in
 * KNOWN_FAILURES_BASE (a local run uses the default base). A base that has
 * no budgets file accepts every budget; a base CI names that is not in the
 * clone is a finding.
 * @param {string} [root]
 * @param {Readonly<{ base: string; required: boolean }>} [comparison]
 * @returns {Readonly<{ findings: ReadonlyArray<string>; input: BudgetInput }>}
 */
export const repositoryBudgets = (
  root = repositoryRoot,
  { base, required } = comparisonBase(process.env),
) => {
  /** @type {Budgets} */
  const table = JSON.parse(readFileSync(join(root, budgetsPath), "utf8"));
  const mergeBase = runGit(root, ["merge-base", base, "HEAD"]);
  if (mergeBase.status !== 0)
    return {
      findings: required
        ? [`${budgetsPath}: the base ${base} is not in this clone; fetch it`]
        : [],
      input: { root, table },
    };
  const shown = runGit(root, ["show", `${base}:${budgetsPath}`]);
  if (shown.status !== 0) return { findings: [], input: { root, table } };
  return {
    findings: [],
    input: {
      accepted: acceptedRaises(root, mergeBase.stdout.trim()),
      base: JSON.parse(shown.stdout),
      root,
      table,
    },
  };
};
