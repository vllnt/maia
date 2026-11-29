import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runRepositoryGit } from "../lib/process.mjs";
import { baseVariable } from "../quality/change-scope.mjs";

import {
  cannotDrive,
  driveFlow,
  REPOSITORY_ROOT,
} from "./onboarding-drive.mjs";
import {
  BUDGET_FILE,
  budgetProblems,
  countFlow,
  FLOW_DOCUMENT,
  grownFrom,
  overBudget,
  parseFlow,
} from "./onboarding-flow.mjs";

/**
 * The onboarding budget (ONB-K). The quick start's flow must take what
 * `onboarding-budget.json` allows, no more and no less, the budget never
 * grows against the base revision, and, where a build of the Node and the
 * CLI exists, a live drive of the flow must ask the same questions, hold the
 * same terminals and answer in time; commands and copied values are the
 * document's alone.
 *
 * @typedef {import("./onboarding-flow.mjs").Budget} Budget
 */

const quickStart = readFileSync(join(REPOSITORY_ROOT, FLOW_DOCUMENT), "utf8");
const budgetText = readFileSync(join(REPOSITORY_ROOT, BUDGET_FILE), "utf8");
const budget = /** @type {Budget} */ (JSON.parse(budgetText));

/** The quick start with `extra` added at the end of the step that starts the Node. */
const seeded = (/** @type {string} */ extra) =>
  quickStart.replace("maia status\n```\n", `maia status\n\`\`\`\n\n${extra}\n`);

/** @param {ReadonlyArray<string>} arguments_ */
const git = (arguments_) =>
  runRepositoryGit({ arguments: arguments_, cwd: REPOSITORY_ROOT });

/**
 * The base revision: the change base CI names, or the merge base with
 * origin/main; undefined when neither exists.
 */
const baseRevision = () => {
  const named = process.env[baseVariable];
  if (named !== undefined && named !== "") return named;
  const found = git(["merge-base", "HEAD", "origin/main"]);
  return found.status === 0 ? found.stdout.trim() : undefined;
};

/**
 * The base revision's budget, `missing` when the base has no budget file,
 * or why there is no base. A named base that is not a commit of this clone
 * is an error, so the check never passes without comparing.
 */
const baseBudget = () => {
  const base = baseRevision();
  if (base === undefined)
    return { reason: "no origin/main to compare the budget with" };
  if (git(["cat-file", "-e", `${base}^{commit}`]).status !== 0)
    throw new Error(`the base ${base} is not a commit of this clone`);
  if (git(["cat-file", "-e", `${base}:${BUDGET_FILE}`]).status !== 0)
    return { missing: true };
  const shown = git(["show", `${base}:${BUDGET_FILE}`]);
  return { budget: /** @type {Budget} */ (JSON.parse(shown.stdout)) };
};

void test("the budget file passes its strict schema", () => {
  assert.deepEqual(budgetProblems(budget), []);
});

void test("the schema refuses an unknown key, a comment, a missing count and a fraction", () => {
  assert.deepEqual(
    budgetProblems({
      ...budget,
      ["$comment"]: "why",
      counts: { commands: 1.5, copiedValues: 0, prompts: -1 },
    }),
    [
      "$comment: unknown key; the budget holds numbers only, its reasons live in docs/contributing/benchmarks.mdx",
      "counts.terminals: missing",
      "counts.commands: not a whole number, 0 or more",
      "counts.prompts: not a whole number, 0 or more",
    ],
  );
});

void test("the documented flow takes exactly the budget", () => {
  assert.deepEqual(
    overBudget(countFlow(parseFlow(quickStart)), budget.counts),
    [],
  );
});

void test("a seeded extra command fails, naming the count", () => {
  const counts = countFlow(parseFlow(seeded("```sh\nmaia doctor\n```")));
  assert.deepEqual(overBudget(counts, budget.counts), [
    `commands: ${String(budget.counts.commands + 1)} is over the budget of ${String(budget.counts.commands)}`,
  ]);
});

void test("a seeded extra prompt fails, naming the count", () => {
  const counts = countFlow(parseFlow(seeded("It asks `Continue?` first.")));
  assert.deepEqual(overBudget(counts, budget.counts), [
    `prompts: ${String(budget.counts.prompts + 1)} is over the budget of ${String(budget.counts.prompts)}`,
  ]);
});

void test("a flow that shrank asks for a lower budget", () => {
  const counts = countFlow(parseFlow(quickStart.replace("maia version\n", "")));
  assert.deepEqual(overBudget(counts, budget.counts), [
    `commands: ${String(budget.counts.commands - 1)} is under the budget of ${String(budget.counts.commands)}; lower the budget to ${String(budget.counts.commands - 1)} in ${BUDGET_FILE}`,
  ]);
});

void test("a heading without a number ends the step before it", () => {
  const counts = countFlow(
    parseFlow(seeded("## Troubleshooting\n\n```sh\nmaia doctor\n```")),
  );
  assert.deepEqual(overBudget(counts, budget.counts), []);
});

void test("a comment line, a quoted # and a continuation count as a person types them", () => {
  const flow = parseFlow(
    seeded(
      "```sh\n# a note\nmaia doctor \\\n  --json   # check\necho 'Fix #1'\n```",
    ),
  );
  assert.deepEqual(
    flow.commands
      .filter(({ step }) => step === 2)
      .slice(-2)
      .map(({ line }) => line),
    ["maia doctor --json", "echo 'Fix #1'"],
  );
});

void test("the flow ends at the command that sends the first message", () => {
  const counts = countFlow(
    parseFlow(seeded("```sh\nmaia session create --help\n```")),
  );
  assert.deepEqual(overBudget(counts, budget.counts), [
    `commands: ${String(budget.counts.commands + 1)} is over the budget of ${String(budget.counts.commands)}`,
  ]);
});

void test("a placeholder nobody classified fails the count, naming it", () => {
  assert.throws(
    () =>
      countFlow(
        parseFlow(seeded("```sh\nmaia session show <session-id>\n```")),
      ),
    /placeholder <session-id> is neither copied/u,
  );
});

void test("the budget never grows against the base revision", (context) => {
  const base = baseBudget();
  if ("reason" in base) {
    context.skip(base.reason);
    return;
  }
  if ("missing" in base) {
    context.diagnostic(
      "the base revision has no budget yet; this change adds it",
    );
    return;
  }
  assert.deepEqual(grownFrom(budget, base.budget), []);
});

void test("a grown time budget fails, naming it", () => {
  assert.deepEqual(
    grownFrom(
      { ...budget, firstAnswerSeconds: budget.firstAnswerSeconds + 1 },
      budget,
    ),
    [
      `firstAnswerSeconds: grew from ${String(budget.firstAnswerSeconds)} to ${String(budget.firstAnswerSeconds + 1)}; the budget never grows`,
    ],
  );
});

void test("a grown budget fails, naming the count", () => {
  assert.deepEqual(
    grownFrom(
      {
        ...budget,
        counts: { ...budget.counts, prompts: budget.counts.prompts + 1 },
      },
      budget,
    ),
    [
      `counts.prompts: grew from ${String(budget.counts.prompts)} to ${String(budget.counts.prompts + 1)}; the budget never grows`,
    ],
  );
});

void test("a live drive of the flow on the built Node asks the budgeted questions and answers in time", async (context) => {
  const reason = cannotDrive();
  if (reason !== undefined) {
    context.skip(reason);
    return;
  }
  const result = await driveFlow();
  result.substitutions.forEach((line) => {
    context.diagnostic(line);
  });
  context.diagnostic(
    `first answer after ${String(result.firstAnswerSeconds)} s`,
  );
  assert.deepEqual(
    { prompts: result.prompts, terminals: result.terminals },
    { prompts: budget.counts.prompts, terminals: budget.counts.terminals },
    "the questions the CLI asked and the terminals the flow held",
  );
  assert.ok(
    result.firstAnswerSeconds <= budget.firstAnswerSeconds,
    `firstAnswerSeconds: ${String(result.firstAnswerSeconds)} is over the budget of ${String(budget.firstAnswerSeconds)}`,
  );
});
