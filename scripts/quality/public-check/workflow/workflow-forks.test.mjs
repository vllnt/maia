import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { evaluateCondition, forkJobs } from "./workflow-forks.mjs";

const sameRepository =
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository";

/** @param {Readonly<Record<string, unknown>>} jobs @param {string} [on] */
const workflow = (jobs, on = "pull_request:\n  push:\n    branches: [main]") =>
  [
    "on:",
    `  ${on}`,
    "jobs:",
    ...Object.entries(jobs).flatMap(([name, job]) => [
      `  ${name}:`,
      ...Object.entries(/** @type {Record<string, unknown>} */ (job)).map(
        ([key, value]) => `    ${key}: ${JSON.stringify(value)}`,
      ),
    ]),
  ].join("\n");

/** @param {string} source */
const jobNames = (source) => forkJobs("ci.yml", source).map(({ job }) => job);

void test("a fork's pull request can start an unguarded job on a self-hosted runner", () => {
  assert.deepEqual(
    forkJobs("ci.yml", workflow({ build: { ["runs-on"]: "own-runner" } })),
    [
      {
        event: "pull_request",
        job: "build",
        runner: "own-runner",
        workflow: "ci.yml",
      },
    ],
  );
});

void test("a same-repository guard, alone or in a conjunction, keeps a fork off the runner", () => {
  const source = workflow({
    alone: { if: `\${{ ${sameRepository} }}`, ["runs-on"]: "own-runner" },
    conjunction: {
      if: `\${{ !cancelled() && vars.RUNNER != '' && (${sameRepository}) && needs.scope.result != 'success' }}`,
      ["runs-on"]: "${{ vars.RUNNER }}",
    },
  });
  assert.deepEqual(jobNames(source), []);
});

void test("a GitHub-hosted runner may run a fork's job", () => {
  assert.deepEqual(
    jobNames(workflow({ lint: { ["runs-on"]: "ubuntu-latest" } })),
    [],
  );
});

/** A job whose runner reads `matrix`. @param {unknown} matrix */
const matrixJob = (matrix) => ({
  ["runs-on"]: "${{ matrix.runner }}",
  strategy: { matrix },
});

void test("a matrix runner is hosted only when every literal entry names a hosted label", () => {
  assert.deepEqual(
    jobNames(
      workflow({
        expression: matrixJob("${{ fromJSON(vars.RUNNERS) }}"),
        hosted: matrixJob({
          include: [{ runner: "ubuntu-24.04-arm" }, { runner: "macos-15" }],
        }),
        missing: matrixJob({ include: [{ runner: "macos-15" }, {}] }),
        mixed: matrixJob({
          include: [{ runner: "macos-15" }, { runner: "own-runner" }],
        }),
        product: matrixJob({ include: [], runner: ["ubuntu-latest"] }),
      }),
    ),
    ["expression", "missing", "mixed", "product"],
  );
});

void test("a hosted label beside self-hosted counts as our runner", () => {
  assert.deepEqual(
    jobNames(
      workflow({
        build: { ["runs-on"]: ["self-hosted", "ubuntu-latest"] },
        lint: { ["runs-on"]: ["ubuntu-latest"] },
      }),
    ),
    ["build"],
  );
});

void test("a job that needs a skipped job is skipped, unless its condition reads a status", () => {
  const guarded = { if: sameRepository, ["runs-on"]: "own-runner" };
  const source = workflow({
    after: { needs: "guarded", ["runs-on"]: "own-runner" },
    always: {
      if: "${{ always() }}",
      needs: ["guarded"],
      ["runs-on"]: "own-runner",
    },
    guarded,
  });
  assert.deepEqual(jobNames(source), ["always"]);
});

void test("a status condition on a skipped job's result stays false; one on a job that may run does not", () => {
  const source = workflow({
    after: {
      if: "${{ !cancelled() && needs.guarded.result == 'success' }}",
      needs: "guarded",
      ["runs-on"]: "own-runner",
    },
    guarded: { if: sameRepository, ["runs-on"]: "own-runner" },
    open: { ["runs-on"]: "ubuntu-latest" },
    trailing: {
      if: "${{ !cancelled() && needs.open.result == 'success' }}",
      needs: ["open", "undefined-job"],
      ["runs-on"]: "own-runner",
    },
  });
  assert.deepEqual(jobNames(source), ["trailing"]);
});

void test("a fork-only job of pull_request_target counts, and a head-repository guard of workflow_run does not", () => {
  const target = workflow(
    {
      scan: {
        if: "${{ github.event.pull_request.head.repo.full_name != github.repository }}",
        ["runs-on"]: "own-runner",
      },
    },
    "pull_request_target:",
  );
  assert.deepEqual(jobNames(target), ["scan"]);
  const run = workflow(
    {
      plan: {
        if: "github.event_name == 'workflow_dispatch' || (github.event_name == 'workflow_run' && github.event.workflow_run.head_repository.full_name == github.repository)",
        ["runs-on"]: "own-runner",
      },
    },
    "workflow_run:\n    workflows: [CI]\n  workflow_dispatch:",
  );
  assert.deepEqual(jobNames(run), []);
});

void test("an unreadable condition, a runner expression and a called workflow count as runnable", () => {
  const source = workflow({
    called: { uses: "./.github/workflows/other.yml" },
    expression: { ["runs-on"]: "${{ vars.RUNNER }}" },
    unreadable: {
      if: "${{ github.event_name == }}",
      ["runs-on"]: "own-large-runner",
    },
  });
  assert.deepEqual(jobNames(source), ["called", "expression", "unreadable"]);
});

void test("a runner chosen by visibility keeps a fork, which only a public repository has, off our runners", () => {
  const isPrivate = "github.event.repository.private";
  const source = workflow({
    macos: {
      ["runs-on"]: `\${{ ${isPrivate} && vars.MACOS_RUNNER || 'macos-latest' }}`,
    },
    routed: {
      ["runs-on"]: `\${{ ${isPrivate} && 'own-runner' || 'ubuntu-latest' }}`,
    },
    scoped: {
      ["runs-on"]: `\${{ ${isPrivate} && (needs.scope.outputs.packages == 'false' && 'own-runner' || 'own-large-runner') || 'ubuntu-latest' }}`,
    },
    unknownFirst: {
      ["runs-on"]: `\${{ vars.LANE || ${isPrivate} && 'own-runner' || 'ubuntu-latest' }}`,
    },
    wrongWay: {
      ["runs-on"]: `\${{ ${isPrivate} && 'ubuntu-latest' || 'own-runner' }}`,
    },
  });
  assert.deepEqual(jobNames(source), ["unknownFirst", "wrongWay"]);
});

void test("no workflow of this repository lets a fork's pull request start a job on our runners", () => {
  const directory = fileURLToPath(
    new URL("../../../../.github/workflows/", import.meta.url),
  );
  const files = readdirSync(directory).filter((file) => /\.ya?ml$/u.test(file));
  assert.ok(files.includes("ci.yml"));
  assert.deepEqual(
    files.flatMap((file) =>
      forkJobs(file, readFileSync(`${directory}${file}`, "utf8")),
    ),
    [],
  );
});

void test("conditions evaluate with three values", () => {
  const context = {
    ["github.event_name"]: "pull_request",
    ["github.repository"]: "a/b",
  };
  assert.equal(
    evaluateCondition("github.event_name == 'PULL_REQUEST'", context),
    true,
  );
  assert.equal(
    evaluateCondition(
      "github.event_name != 'pull_request' && vars.X == 'y'",
      context,
    ),
    false,
  );
  assert.equal(typeof evaluateCondition("vars.X == 'y'", context), "symbol");
  assert.equal(
    evaluateCondition("!cancelled() || vars.X == 'y'", context),
    true,
  );
  assert.equal(
    evaluateCondition("contains(github.event_name, 'pull') && false", context),
    false,
  );
});

void test("`&&` and `||` yield an operand, as GitHub's expressions do", () => {
  const context = { ["github.event_name"]: "pull_request" };
  assert.equal(
    evaluateCondition("github.event_name == 'push' && 'a' || 'b'", context),
    "b",
  );
  assert.equal(evaluateCondition("'' || 0 || 'c'", context), "c");
  assert.equal(evaluateCondition("vars.X || 'c'", context), true);
});

void test("a workflow no fork event starts has no fork job", () => {
  assert.deepEqual(
    jobNames(
      workflow(
        { build: { ["runs-on"]: "own-runner" } },
        "push:\n    branches: [main]",
      ),
    ),
    [],
  );
});
