import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { parse } from "yaml";

import {
  canaryPath,
  canaryStepNames,
  leftOut,
  leftOutEnvironment,
  stagedStep,
} from "./canary-path.mjs";

const workflow = /** @type {unknown} */ (
  parse(
    readFileSync(
      fileURLToPath(
        new URL("../../../.github/workflows/publish.yml", import.meta.url),
      ),
      "utf8",
    ),
  )
);

/** @param {unknown} value @returns {Record<string, unknown>} */
const recordOf = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};

/** The two jobs that build, pack and verify the packages, in the order they run. */
const jobs = /** @type {const} */ (["linux-host", "build"]);

/**
 * The steps of a workflow job that run a script: name, script and variables.
 * @param {string} job
 */
const runSteps = (job) => {
  const { steps } = recordOf(recordOf(recordOf(workflow).jobs)[job]);
  assert.ok(Array.isArray(steps), job);
  return steps
    .map(recordOf)
    .filter(({ run }) => typeof run === "string")
    .map(({ env, name, run }) => ({
      environment: Object.keys(recordOf(env)),
      job,
      name: String(name),
      script: String(run),
    }));
};

const workflowSteps = jobs.flatMap(runSteps);

/** A script on one line: continuations joined and blanks collapsed. @param {string} script */
const flat = (script) =>
  script.replaceAll("\\\n", " ").replaceAll(/\s+/gu, " ").trim();

/** @param {import("./canary-path.mjs").CanaryStep} step */
const workflowStepOf = (step) => {
  const found = workflowSteps.filter(
    ({ job, name }) => job === step.job && name === step.step,
  );
  const [only, ...others] = found;
  assert.ok(only !== undefined && others.length === 0, step.step);
  return only;
};

void test("every step of the release workflow's process host and build jobs that runs a script is timed by the local-canary path or left out with its reason, once", () => {
  const timed = canaryPath.map(({ step }) => step);
  const named = [...timed, ...Object.keys(leftOut)];
  assert.deepEqual(
    named.toSorted(),
    workflowSteps.map(({ name }) => name).toSorted(),
  );
  assert.equal(new Set(named).size, named.length);
  Object.entries(leftOut).forEach(([step, reason]) => {
    assert.ok(reason.trim().length > 0, step);
  });
});

void test("the local-canary path runs its steps in the workflow's order", () => {
  const order = canaryPath.map((step) =>
    workflowSteps.indexOf(workflowStepOf(step)),
  );
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
  );
});

void test("a timed step runs the workflow step's script unchanged, or the commands it names as shared with it", () => {
  canaryPath.forEach((step) => {
    const { script } = workflowStepOf(step);
    if (step.same === true) {
      assert.equal(flat(step.script), flat(script), step.name);
      return;
    }
    assert.ok(step.shares !== undefined && step.shares.length > 0, step.name);
    step.shares.forEach((command) => {
      assert.ok(flat(script).includes(flat(command)), `${step.name}: workflow`);
      assert.ok(flat(step.script).includes(flat(command)), step.name);
    });
  });
});

// A runner sets these two itself; the path sets them for the one step that refuses to run without them.
const runnerOnly = new Set(["CI", "GITHUB_ACTIONS"]);

void test("a timed step sets the variables its workflow step sets, and one it does not set is left out with its reason", () => {
  canaryPath.forEach((step) => {
    const wanted = workflowStepOf(step).environment.filter(
      (name) => !Object.hasOwn(leftOutEnvironment, name),
    );
    const set = (step.environment ?? []).filter(
      (name) => !runnerOnly.has(name),
    );
    assert.deepEqual(set.toSorted(), wanted.toSorted(), step.name);
  });
  const all = new Set(workflowSteps.flatMap(({ environment }) => environment));
  Object.entries(leftOutEnvironment).forEach(([name, reason]) => {
    assert.ok(all.has(name), name);
    assert.ok(reason.trim().length > 0, name);
  });
});

void test("a timing file's steps are the path's, each named once, then the canary staged for the update", () => {
  assert.deepEqual(canaryStepNames, [
    ...canaryPath.map(({ name }) => name),
    stagedStep,
  ]);
  assert.equal(new Set(canaryStepNames).size, canaryStepNames.length);
});
