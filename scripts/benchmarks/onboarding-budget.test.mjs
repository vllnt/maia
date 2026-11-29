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
 * grows against the base revision, and, where a build of the Node and the CLI exists, a live
 * drive of the flow must ask the same questions and answer in time.
 *
 * @typedef {import("./onboarding-flow.mjs").Budget} Budget
 */

const quickStart = readFileSync(join(REPOSITORY_ROOT, FLOW_DOCUMENT), "utf8");
const budgetText = readFileSync(join(REPOSITORY_ROOT, BUDGET_FILE), "utf8");
const budget = /** @type {Budget} */ (JSON.parse(budgetText));

/** The quick start with `extra` added at the end of the step that starts the Node. */
const seeded = (/** @type {string} */ extra) =>
  quickStart.replace("maia status\n```\n", `maia status\n\`\`\`\n\n${extra}\n`);

/** The base revision's budget, `missing` when it has none, or why there is no base. */
const baseBudget = () => {
  const fromEnvironment = process.env[baseVariable];
  const base =
    fromEnvironment === undefined || fromEnvironment === ""
      ? runRepositoryGit({
          arguments: ["merge-base", "HEAD", "origin/main"],
          cwd: REPOSITORY_ROOT,
        })
      : { status: 0, stdout: fromEnvironment };
  if (base.status !== 0)
    return { reason: "no origin/main to compare the budget with" };
  const shown = runRepositoryGit({
    arguments: ["show", `${base.stdout.trim()}:${BUDGET_FILE}`],
    cwd: REPOSITORY_ROOT,
  });
  return shown.status === 0
    ? { budget: /** @type {Budget} */ (JSON.parse(shown.stdout)) }
    : { missing: true };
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
  assert.deepEqual(overBudget(result.counts, budget.counts), []);
  assert.ok(
    result.firstAnswerSeconds <= budget.firstAnswerSeconds,
    `firstAnswerSeconds: ${String(result.firstAnswerSeconds)} is over the budget of ${String(budget.firstAnswerSeconds)}`,
  );
});
