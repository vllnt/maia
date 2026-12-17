import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";

import { CODEX_DRIVER_MODELS } from "../../apps/web/e2e/codex-driver.ts";
import { runRepositoryGit } from "../lib/process.mjs";
import { baseVariable } from "../quality/change-scope.mjs";

import {
  cannotDrive,
  driveFlow,
  onboardingCodex,
  onTerminal,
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
 * `onboarding-budget.json` allows, no more and no less, the counts never
 * grow against the base revision, and, where a current build of the Node and
 * the CLI exists, a live drive of the flow must run the page's command count,
 * ask the same questions and hold the same terminals. The test reports the
 * drive's time and kind and never gates them.
 *
 * @typedef {import("./onboarding-flow.mjs").Budget} Budget
 */

const quickStart = readFileSync(join(REPOSITORY_ROOT, FLOW_DOCUMENT), "utf8");
const budgetText = readFileSync(join(REPOSITORY_ROOT, BUDGET_FILE), "utf8");
const budget = /** @type {Budget} */ (JSON.parse(budgetText));

/** The quick start with `extra` added at the end of the step that starts the Node. */
const seeded = (/** @type {string} */ extra) =>
  quickStart.replace(
    "maia node start\n```\n",
    `maia node start\n\`\`\`\n\n${extra}\n`,
  );

/** The counts of the quick start with `extra` seeded. @param {string} extra */
const seededCounts = (extra) => countFlow(parseFlow(seeded(extra)));

/** @param {number} extra */
const commandsOver = (extra) => [
  `commands: ${String(budget.counts.commands + extra)} is over the budget of ${String(budget.counts.commands)}`,
];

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

void test("the schema refuses an unknown key, a comment, a missing count, a fraction and a gated time", () => {
  assert.deepEqual(
    budgetProblems({
      ...budget,
      ["$comment"]: "why",
      counts: { commands: 1.5, copiedValues: 0, prompts: -1 },
      firstAnswer: { ...budget.firstAnswer, ci: "gated" },
    }),
    [
      "$comment: unknown key; the budget holds numbers only, its reasons live in docs/contributing/benchmarks.mdx",
      "counts.terminals: missing",
      "counts.commands: not a whole number, 0 or more",
      "counts.prompts: not a whole number, 0 or more",
      "firstAnswer.ci: not unmeasured; no CI job runs the drive yet (ONB-K2)",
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
  assert.deepEqual(
    overBudget(seededCounts("```sh\nmaia doctor\n```"), budget.counts),
    commandsOver(1),
  );
});

void test("a seeded extra prompt, quoted with its marker, fails, naming the count", () => {
  assert.deepEqual(
    overBudget(seededCounts("It asks `Continue? [y/N]` first."), budget.counts),
    [
      `prompts: ${String(budget.counts.prompts + 1)} is over the budget of ${String(budget.counts.prompts)}`,
    ],
  );
});

void test("a question without its marker fails the parse", () => {
  assert.throws(
    () => parseFlow(seeded("It asks `Continue?` first.")),
    /the question 'Continue\?' lacks its \[y\/N\] marker/u,
  );
});

void test("an unlabeled fence, another language's fence and a command in a text fence fail the parse", () => {
  [
    { error: /an unlabeled fence/u, extra: "```\nmaia doctor\n```" },
    {
      error: /a console fence in a step/u,
      extra: "```console\nmaia doctor\n```",
    },
    {
      error: /a text fence holds the command 'maia doctor'/u,
      extra: "```text\nmaia doctor\n```",
    },
  ].forEach(({ error, extra }) => {
    assert.throws(() => parseFlow(seeded(extra)), error);
  });
});

void test("an unnumbered heading among the steps fails the parse", () => {
  assert.throws(
    () => parseFlow(seeded("## Troubleshooting\n\n```sh\nmaia doctor\n```")),
    /an unnumbered heading among the steps; number it or move it after step 4/u,
  );
});

void test("&&, ||, ; and a | pipe split a line into its commands, outside quotes only", () => {
  assert.deepEqual(
    overBudget(
      seededCounts(
        "```sh\nmaia doctor && maia status; maia version | cat || true\necho 'a && b; c | d'\n```",
      ),
      budget.counts,
    ),
    commandsOver(6),
  );
});

void test("a flow that shrank asks for a lower budget", () => {
  const counts = countFlow(parseFlow(quickStart.replace("maia version\n", "")));
  assert.deepEqual(overBudget(counts, budget.counts), [
    `commands: ${String(budget.counts.commands - 1)} is under the budget of ${String(budget.counts.commands)}; lower the budget to ${String(budget.counts.commands - 1)} in ${BUDGET_FILE}`,
  ]);
});

void test("a comment line, a quoted # and a continuation count as a person types them", () => {
  const flow = parseFlow(
    seeded(
      "```sh\n# a note\nmaia doctor \\\n  --json   # check\necho 'Fix #1'\n```",
    ),
  );
  assert.deepEqual(
    flow.lines
      .filter(({ step }) => step === 2)
      .slice(-2)
      .map(({ typed }) => typed),
    ["maia doctor --json", "echo 'Fix #1'"],
  );
});

void test("the flow ends at the command that sends the first message", () => {
  assert.deepEqual(
    overBudget(
      seededCounts("```sh\nmaia session create --help\n```"),
      budget.counts,
    ),
    commandsOver(1),
  );
});

void test("a placeholder nobody classified fails the count, naming it", () => {
  assert.throws(
    () => seededCounts("```sh\nmaia session show <session-id>\n```"),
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

/**
 * Runs the drive's stand-in Codex once with `cli` and `input` on stdin.
 * @param {ReadonlyArray<string>} cli @param {string} [input]
 */
const standIn = (cli, input = "") => {
  const directory = mkdtempSync(join(tmpdir(), "onboarding-codex-"));
  try {
    writeFileSync(join(directory, "codex.cjs"), onboardingCodex());
    return spawnSync(process.execPath, [join(directory, "codex.cjs"), ...cli], {
      encoding: "utf8",
      input,
      timeout: 10_000,
    });
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("the drive's stand-in answers the probes of maia setup", () => {
  assert.match(standIn(["--version"]).stdout, /^codex-cli \d+\.\d+\.\d+\n$/u);
  assert.equal(
    standIn(["login", "status"]).stdout,
    "Logged in using ChatGPT\n",
  );
  assert.equal(standIn(["debug", "prompt-input"]).status, 2);
});

void test("the drive's stand-in opens a host-authority thread with the posture it was asked for", () => {
  const start = {
    id: 1,
    method: "thread/start",
    params: { approvalPolicy: "on-request", sandbox: "danger-full-access" },
  };
  assert.deepEqual(
    JSON.parse(standIn([], `${JSON.stringify(start)}\n`).stdout),
    {
      id: 1,
      result: {
        approvalPolicy: "on-request",
        model: CODEX_DRIVER_MODELS[0],
        sandbox: { type: "dangerFullAccess" },
        thread: { id: "thread_0001" },
      },
    },
  );
});

/**
 * Holds the event loop, as a loaded host does, until `marker` exists and
 * half a second more, so a terminal's last output arrives after it ended.
 */
const holdUntil = (
  /** @type {string} */ marker,
  deadline = Date.now() + 10_000,
) => {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  if (existsSync(marker) || Date.now() > deadline) {
    Atomics.wait(pause, 0, 0, 500);
    return;
  }
  Atomics.wait(pause, 0, 0, 10);
  holdUntil(marker, deadline);
};

void test("the drive judges a terminal whose output it reads after the terminal ended by its exit code", async () => {
  const directory = mkdtempSync(join(tmpdir(), "onboarding-terminal-"));
  try {
    const marker = join(directory, "ended");
    const pending = onTerminal(`printf 'done\\n'; : > '${marker}'`, {
      cwd: directory,
      environment: process.env,
    });
    holdUntil(marker);
    const { output } = await pending;
    assert.match(output, /done/u);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

void test("a live drive of the flow on the built Node runs the page's commands and asks its questions", async (context) => {
  const reason = cannotDrive();
  if (reason !== undefined) {
    context.skip(reason);
    return;
  }
  const result = await driveFlow({ headroom: false });
  [
    ...result.adaptations.map((line) => `adapted: ${line}`),
    ...result.substitutions.map((line) => `substituted: ${line}`),
    `first answer after ${String(result.firstAnswerSeconds)} s, a ${result.kind} run; the drive reports it and never gates it`,
  ].forEach((line) => {
    context.diagnostic(line);
  });
  assert.deepEqual(
    {
      commands: result.ran + result.notRun,
      prompts: result.prompts,
      terminals: result.terminals,
    },
    {
      commands: countFlow(parseFlow(quickStart)).commands,
      prompts: budget.counts.prompts,
      terminals: budget.counts.terminals,
    },
    "the commands the shell ran (plus the install lines it skipped), the questions the CLI asked and the terminals the flow held",
  );
});
