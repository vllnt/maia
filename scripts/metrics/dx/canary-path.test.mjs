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
  leftOutJobs,
  stagedStep,
} from "./canary-path.mjs";

/** @typedef {Readonly<{ environment: ReadonlyArray<string>; id: string; script: string }>} WorkflowStep */

/** @param {unknown} value @returns {Record<string, unknown>} */
const recordOf = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {};

const releaseJobs = recordOf(
  recordOf(
    parse(
      readFileSync(
        fileURLToPath(
          new URL("../../../.github/workflows/publish.yml", import.meta.url),
        ),
        "utf8",
      ),
    ),
  ).jobs,
);

/** @param {Readonly<{ job: string; step: string }>} mirrored */
const idOf = ({ job, step }) => `${job}: ${step}`;

/**
 * The steps that run a script in every job the path does not leave out, in
 * the order the workflow lists them: `<job>: <step>`, script and variables.
 * @type {ReadonlyArray<WorkflowStep>}
 */
const workflowSteps = Object.keys(releaseJobs)
  .filter((job) => !Object.hasOwn(leftOutJobs, job))
  .flatMap((job) => {
    const { steps } = recordOf(releaseJobs[job]);
    assert.ok(Array.isArray(steps), job);
    return steps
      .map(recordOf)
      .filter(({ run }) => typeof run === "string")
      .map(({ env, name, run }) => ({
        environment: Object.keys(recordOf(env)),
        id: idOf({ job, step: String(name) }),
        script: String(run),
      }));
  });

/** A script on one line: continuations joined and blanks collapsed. @param {string} script */
const flat = (script) =>
  script.replaceAll("\\\n", " ").replaceAll(/\s+/gu, " ").trim();

/** @param {ReadonlyArray<WorkflowStep>} steps @param {Readonly<{ job: string; step: string }>} mirrored */
const stepOf = (steps, mirrored) => {
  const [only, ...others] = steps.filter(({ id }) => id === idOf(mirrored));
  assert.ok(only !== undefined && others.length === 0, idOf(mirrored));
  return only;
};

/**
 * Each timed step whose mirrored workflow step runs another script than the
 * path says it runs, named with that workflow step.
 * @param {ReadonlyArray<WorkflowStep>} steps
 */
const differences = (steps) =>
  canaryPath.flatMap(({ mirrors, name, script }) =>
    mirrors
      .filter(
        (mirrored) =>
          flat(stepOf(steps, mirrored).script) !==
          flat(mirrored.script ?? script),
      )
      .map((mirrored) => `${name} (${idOf(mirrored)})`),
  );

void test("every step that runs a script in the release workflow's jobs that build, pack and test the tarballs is timed by the local-canary path or left out with its reason, once, and every other job is left out with its reason", () => {
  const timed = canaryPath.flatMap(({ mirrors }) => mirrors.map(idOf));
  const named = [...timed, ...Object.keys(leftOut)];
  assert.deepEqual(
    named.toSorted(),
    workflowSteps.map(({ id }) => id).toSorted(),
  );
  assert.equal(new Set(named).size, named.length);
  Object.entries({ ...leftOut, ...leftOutJobs }).forEach(([name, reason]) => {
    assert.ok(reason.trim().length > 0, name);
  });
  Object.keys(leftOutJobs).forEach((job) => {
    assert.ok(Object.hasOwn(releaseJobs, job), job);
  });
});

void test("the local-canary path runs its steps in the workflow's order", () => {
  const order = canaryPath.map(({ mirrors: [first] }) =>
    workflowSteps.indexOf(
      stepOf(workflowSteps, first ?? { job: "", step: "" }),
    ),
  );
  assert.deepEqual(
    order,
    order.toSorted((left, right) => left - right),
  );
});

void test("each workflow step a timed step stands for runs the whole script the path says it runs: the step's own, or the one it names where its own differs", () => {
  assert.deepEqual(differences(workflowSteps), []);
});

void test("a mirrored workflow step that gains a flag or a command fails the comparison, which names the timed step and the workflow step", () => {
  canaryPath.forEach(({ mirrors, name }) => {
    mirrors.forEach((mirrored) => {
      [" --verbose", "\necho done"].forEach((gained) => {
        const changed = workflowSteps.map((step) =>
          step.id === idOf(mirrored)
            ? { ...step, script: `${step.script}${gained}` }
            : step,
        );
        assert.deepEqual(differences(changed), [`${name} (${idOf(mirrored)})`]);
      });
    });
  });
});

// A runner sets these two itself; the path sets them for the one step that refuses to run without them.
const runnerOnly = new Set(["CI", "GITHUB_ACTIONS"]);

void test("a timed step sets the variables its workflow steps set, and one it does not set is left out with its reason", () => {
  canaryPath.forEach((step) => {
    const wanted = step.mirrors
      .flatMap((mirrored) => stepOf(workflowSteps, mirrored).environment)
      .filter((name) => !Object.hasOwn(leftOutEnvironment, name));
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
