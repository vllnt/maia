import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const workflow = /** @type {Record<string, unknown>} */ (
  parse(readFileSync(`${repositoryRoot}/.github/workflows/ci.yml`, "utf8"))
);
const cacheAction = "actions/cache@0400d5f644dc74513175e3cd8d07132dd4860809";
const exactCacheKey =
  "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-${{ github.sha }}";

/** @param {unknown} value @returns {Record<string, unknown>} */
const requireRecord = (value) => {
  assert.equal(typeof value, "object");
  assert.ok(value && !Array.isArray(value));
  return /** @type {Record<string, unknown>} */ (value);
};

/** Every CI job, in workflow order. */
const workflowJobs = [
  "quality",
  "test",
  "client-e2e",
  "native-host-linux",
  "native-host-macos",
];
/** @param {string} name */
const workflowJob = (name) => requireRecord(requireRecord(workflow.jobs)[name]);

/** @param {Record<string, unknown>} job */
const workflowSteps = (job) => {
  assert.ok(Array.isArray(job.steps));
  return job.steps.map(requireRecord);
};

/** @param {Record<string, unknown>} job @param {string} name */
const workflowStep = (job, name) => {
  const step = workflowSteps(job).find((candidate) => candidate.name === name);
  assert.ok(step);
  return step;
};

/** @param {Record<string, unknown>} job */
const cacheConfiguration = (job) => {
  const step = workflowStep(job, "Restore Turborepo cache");
  assert.equal(step.uses, cacheAction);
  return requireRecord(step.with);
};

void test("keeps exact CI triggers, statuses, and obsolete-run cancellation", () => {
  const triggers = requireRecord(workflow.on);
  assert.deepEqual(Object.keys(triggers), ["pull_request", "push"]);
  assert.equal(Reflect.get(triggers, "pull_request") ?? false, false);
  assert.deepEqual(requireRecord(triggers.push), { branches: ["main"] });

  const concurrency = requireRecord(workflow.concurrency);
  assert.equal(concurrency["cancel-in-progress"], true);
  assert.equal(
    concurrency.group,
    "ci-${{ github.workflow }}-${{ github.ref }}",
  );
  assert.deepEqual(requireRecord(workflow.permissions), { contents: "read" });

  assert.deepEqual(Object.keys(requireRecord(workflow.jobs)), workflowJobs);
  assert.deepEqual(
    ["quality", "test", "client-e2e"].map((name) => {
      const job = workflowJob(name);
      return [job.name, job["runs-on"]];
    }),
    [
      ["Format, lint, typecheck, build", "ubuntu-latest"],
      ["Package tests", "ubuntu-latest"],
      ["Client renderer E2E", "ubuntu-latest"],
    ],
  );
});

void test("shares one exact-revision Turbo cache after the quality build", () => {
  const quality = workflowJob("quality");
  const packageTests = workflowJob("test");
  const clientE2e = workflowJob("client-e2e");
  assert.equal(packageTests.needs, "quality");
  assert.equal(clientE2e.needs, "quality");

  [quality, packageTests, clientE2e].forEach((job) => {
    const cache = cacheConfiguration(job);
    assert.equal(cache.key, exactCacheKey);
    assert.equal(cache.path, ".cache/turbo");
    assert.equal(
      cache["restore-keys"],
      "turbo-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml', 'turbo.json') }}-\n" +
        "turbo-${{ runner.os }}-\n",
    );
  });

  assert.equal(
    workflowStep(quality, "Run quality check").run,
    "pnpm check:quality",
  );
  assert.equal(
    workflowStep(packageTests, "Run package tests").run,
    "pnpm test",
  );
});

void test("materializes the quality job's exact client build before E2E", () => {
  const clientE2e = workflowJob("client-e2e");
  assert.match(
    /** @type {string} */ (
      workflowStep(clientE2e, "Install Playwright browsers").run
    ),
    /playwright install --with-deps chromium webkit/u,
  );
  const command = /** @type {string} */ (
    workflowStep(clientE2e, "Restore exact client build and run E2E").run
  );
  assert.match(command, /turbo run build --filter=@maiaos\/client/u);
  assert.match(command, /@maiaos\/client exec playwright test/u);
  assert.doesNotMatch(command, /test:e2e/u);
});

void test("checks both native process hosts on their own operating systems", () => {
  const linux = workflowJob("native-host-linux");
  const macos = workflowJob("native-host-macos");
  assert.equal(linux["runs-on"], "ubuntu-latest");
  assert.equal(macos["runs-on"], "macos-15");
  assert.equal(linux.needs, undefined);
  assert.equal(macos.needs, undefined);
  assert.match(
    /** @type {string} */ (
      workflowStep(
        linux,
        "Build, analyze, fuzz and run every lifecycle scenario",
      ).run
    ),
    /run-linux-host-checks\.sh/u,
  );
  assert.match(
    /** @type {string} */ (
      workflowStep(macos, "Run process-resource tests").run
    ),
    /vitest run src\/runtime\/process\/resource/u,
  );
});
