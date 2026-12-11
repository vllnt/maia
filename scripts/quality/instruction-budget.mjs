import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { repositoryRoot } from "../dev/environment.mjs";

/**
 * Line budgets for the agent instruction files
 * (docs/contributing/development.mdx#instruction-budgets): the root
 * `AGENTS.md` and each component's. A budget is the file's exact length, so a
 * file that grows fails, and a file that shrinks fails until someone lowers
 * its budget to match: budgets never rise. Detail belongs in the docs page an
 * instruction points at, not in the instruction file.
 */
export const budgetsPath = "scripts/quality/instruction-budget.mjs";

/** Lines per file, as `wc -l` counts them. @type {Readonly<Record<string, number>>} */
export const budgets = {
  "AGENTS.md": 308,
  "apps/cli/AGENTS.md": 94,
  "apps/client/AGENTS.md": 63,
  "apps/desktop/AGENTS.md": 98,
  "apps/web/AGENTS.md": 55,
  "packages/protocol/AGENTS.md": 62,
  "packages/sdk/AGENTS.md": 61,
  "services/node/AGENTS.md": 150,
};

const containers = ["apps", "packages", "services"];

/** @param {string} text @returns {number} */
export const lineCount = (text) => text.split("\n").length - 1;

/** @param {string} root @returns {ReadonlyArray<string>} */
const instructionFiles = (root) => [
  "AGENTS.md",
  ...containers.flatMap((container) =>
    existsSync(join(root, container))
      ? readdirSync(join(root, container), { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${container}/${entry.name}/AGENTS.md`)
      : [],
  ),
];

/**
 * The finding for one instruction file, if it has no budget or misses it.
 * @param {string} root @param {Readonly<Record<string, number>>} table @param {string} path
 * @returns {ReadonlyArray<string>}
 */
const fileFindings = (root, table, path) => {
  const lines = lineCount(readFileSync(join(root, path), "utf8"));
  const budget = table[path];
  if (budget === undefined)
    return [
      `${path}: has no line budget; add "${path}": ${String(lines)} to the budgets in ${budgetsPath}`,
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
 * and per budget that names no file; each names the fix.
 * @param {Readonly<{ root?: string; table?: Readonly<Record<string, number>> }>} [options]
 * @returns {ReadonlyArray<string>}
 */
export const checkInstructionBudgets = ({
  root = repositoryRoot,
  table = budgets,
} = {}) => {
  const files = instructionFiles(root).filter((path) =>
    existsSync(join(root, path)),
  );
  return [
    ...files.flatMap((path) => fileFindings(root, table, path)),
    ...Object.keys(table)
      .filter((path) => !files.includes(path))
      .map(
        (path) =>
          `${path}: has a line budget but no file; remove its entry from ${budgetsPath}`,
      ),
  ];
};
