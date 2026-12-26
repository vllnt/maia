import console from "node:console";
import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import process from "node:process";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";
import { trailerValues } from "../../lib/github/commit-message.mjs";
import { assertFullHistory } from "../../metrics/verdict/acceptance.mjs";
import { runGit } from "../change-scope.mjs";
import { comparisonBase } from "../test-policy/known-test-failures.mjs";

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
export const budgetsPath = "scripts/quality/ci-guards/instruction-budget.json";
const acceptedTrailer = "Instruction-Budget-Accepted";

/** @typedef {Readonly<Record<string, number>>} Budgets */

/**
 * The inputs of the check: the budgets, and the base's budgets with the
 * paths whose raise a trailer accepts, when the base has the file, and the
 * errors that kept the comparison from running.
 * @typedef {Readonly<{ accepted?: ReadonlyArray<string>; base?: Budgets; errors?: ReadonlyArray<string>; root: string; table: Budgets }>} BudgetInput
 */

/**
 * The tracked and untracked files named `name` at any depth.
 * @param {string} root @param {string} name @returns {ReadonlyArray<string>}
 */
const filesNamed = (root, name) =>
  runGit(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    `:(glob)**/${name}`,
  ])
    .stdout.split("\0")
    .filter((path) => path !== "" && existsSync(join(root, path)));

/** @param {string} root */
const instructionFiles = (root) => filesNamed(root, "AGENTS.md");

/** The command that writes each `AGENTS.md`'s `CLAUDE.md` copy. */
export const guidesCommand = "pnpm guides:write";

/** The path of a guide's copy, or of a copy's guide. @param {string} path @param {string} name */
const sibling = (path, name) => posix.join(posix.dirname(path), name);

/**
 * The finding for one guide's copy, unless the copy is a regular file that
 * Git lists (`listed`), holding the guide's exact bytes.
 * @param {string} root @param {ReadonlySet<string>} listed @param {string} guide
 * @returns {ReadonlyArray<string>}
 */
const copyFindings = (root, listed, guide) => {
  const copy = sibling(guide, "CLAUDE.md");
  const entry = lstatSync(join(root, copy), { throwIfNoEntry: false });
  if (entry === undefined)
    return [
      `${copy}: missing; it is the copy of ${guide}, so run ${guidesCommand}`,
    ];
  if (!entry.isFile())
    return [
      `${copy}: is not a regular file; it is the copy of ${guide}, so run ${guidesCommand}`,
    ];
  if (!listed.has(copy))
    return [
      `${copy}: Git ignores it; remove the ignore rule so the copy of ${guide} is committed`,
    ];
  return readFileSync(join(root, copy)).equals(readFileSync(join(root, guide)))
    ? []
    : [
        `${copy}: differs from ${guide}; edit ${guide} alone, then run ${guidesCommand}`,
      ];
};

/**
 * One finding per `CLAUDE.md` that is not the exact copy of the `AGENTS.md`
 * beside it, so both agents read the same scoped rules: a missing copy, a
 * link or other non-regular file, one Git ignores, one that differs, and one
 * with no `AGENTS.md`. Each names the fix.
 * @param {string} root @returns {ReadonlyArray<string>}
 */
export const checkGuidePairs = (root) => {
  const guides = instructionFiles(root);
  const copies = new Set(guides.map((guide) => sibling(guide, "CLAUDE.md")));
  const listed = filesNamed(root, "CLAUDE.md");
  const committed = new Set(listed);
  const findings = guides.flatMap((guide) =>
    copyFindings(root, committed, guide),
  );
  const extras = listed.flatMap((copy) =>
    copies.has(copy)
      ? []
      : [
          `${copy}: has no AGENTS.md beside it; move its rules into ${sibling(copy, "AGENTS.md")} and run ${guidesCommand}, or remove it`,
        ],
  );
  return [...findings, ...extras].sort();
};

/**
 * Writes each `AGENTS.md`'s exact `CLAUDE.md` copy where none exists or
 * the bytes differ, as a regular file renamed into place, so a link there is
 * replaced and its target never written; a `CLAUDE.md` with no `AGENTS.md`
 * stays for a person to move.
 * @param {string} root @returns {ReadonlyArray<string>} the copies written
 */
export const writeGuidePairs = (root) =>
  instructionFiles(root).flatMap((guide) => {
    const content = readFileSync(join(root, guide));
    const copy = sibling(guide, "CLAUDE.md");
    const target = join(root, copy);
    const regular = lstatSync(target, { throwIfNoEntry: false })?.isFile();
    if (regular === true && readFileSync(target).equals(content)) return [];
    const staged = `${target}.${String(process.pid)}.tmp`;
    writeFileSync(staged, content);
    renameSync(staged, target);
    return [copy];
  });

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

if (isDirectRun(import.meta.url)) {
  if (process.argv.slice(2).join(" ") === "--write") {
    const written = writeGuidePairs(repositoryRoot);
    console.log(
      written.length === 0
        ? "every CLAUDE.md is the exact copy of its AGENTS.md"
        : `wrote ${written.join(", ")}`,
    );
  } else {
    console.error("Usage: instruction-budget.mjs --write");
    process.exitCode = 1;
  }
}
