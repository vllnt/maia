import assert from "node:assert/strict";
import test from "node:test";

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
    forkJobs("ci.yml", workflow({ build: { ["runs-on"]: "linux-2vcpu" } })),
    [
      {
        event: "pull_request",
        job: "build",
        runner: "linux-2vcpu",
        workflow: "ci.yml",
      },
    ],
  );
});

void test("a same-repository guard, alone or in a conjunction, keeps a fork off the runner", () => {
  const source = workflow({
    alone: { if: `\${{ ${sameRepository} }}`, ["runs-on"]: "linux-2vcpu" },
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
  const guarded = { if: sameRepository, ["runs-on"]: "linux-2vcpu" };
  const source = workflow({
    after: { needs: "guarded", ["runs-on"]: "linux-2vcpu" },
    always: {
      if: "${{ always() }}",
      needs: ["guarded"],
      ["runs-on"]: "linux-2vcpu",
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
      ["runs-on"]: "linux-2vcpu",
    },
    guarded: { if: sameRepository, ["runs-on"]: "linux-2vcpu" },
    open: { ["runs-on"]: "ubuntu-latest" },
    trailing: {
      if: "${{ !cancelled() && needs.open.result == 'success' }}",
      needs: ["open", "undefined-job"],
      ["runs-on"]: "linux-2vcpu",
    },
  });
  assert.deepEqual(jobNames(source), ["trailing"]);
});

void test("a fork-only job of pull_request_target counts, and a head-repository guard of workflow_run does not", () => {
  const target = workflow(
    {
      scan: {
        if: "${{ github.event.pull_request.head.repo.full_name != github.repository }}",
        ["runs-on"]: "linux-2vcpu",
      },
    },
    "pull_request_target:",
  );
  assert.deepEqual(jobNames(target), ["scan"]);
  const run = workflow(
    {
      plan: {
        if: "github.event_name == 'workflow_dispatch' || (github.event_name == 'workflow_run' && github.event.workflow_run.head_repository.full_name == github.repository)",
        ["runs-on"]: "linux-2vcpu",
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
      ["runs-on"]: "linux-4vcpu",
    },
  });
  assert.deepEqual(jobNames(source), ["called", "expression", "unreadable"]);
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

void test("a workflow no fork event starts has no fork job", () => {
  assert.deepEqual(
    jobNames(
      workflow(
        { build: { ["runs-on"]: "linux-2vcpu" } },
        "push:\n    branches: [main]",
      ),
    ),
    [],
  );
});
