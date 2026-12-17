import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  runProgram,
  sandboxFixture,
  startDocumented,
  tearDown,
} from "./measure-node.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The updater-state story's runner: on a sandboxed Node of the build under
 * test, `maia node update show` runs once on a valid state, then `show` and
 * `check` run with an updater state file whose check time lies past year
 * 9999; then the runner sets the update policy at the revision read and again
 * at that revision, now stale. It records each command's exit code and error;
 * the story's verifier judges the record (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ code?: unknown; exit: number | null; message?: unknown; retryable?: unknown }>} Outcome what a command printed: its exit code, and its error's code, message and retryability when it failed
 * @typedef {Readonly<{ name: string; outcome: Outcome }>} Step
 */

const STORY = "updater-state";

/** A check time past the last millisecond of year 9999, which no date holds. */
const FAR_CHECK_TIME = 1e20;

/** The updater state file of the fixture's default profile. @param {Guarded} fixture */
const stateFileOf = (fixture) =>
  join(
    fixture.root,
    ".local",
    "state",
    "maia",
    "profiles",
    "default",
    "update-state.json",
  );

/** A CLI body's error, or nothing when it holds none. @param {string} text */
const errorIn = (text) => {
  try {
    const { error } = /** @type {{ error?: Record<string, unknown> }} */ (
      JSON.parse(text)
    );
    return error ?? {};
  } catch {
    return {};
  }
};

/**
 * `maia --json <arguments>` on the fixture: its exit code, and its error's
 * code, message and retryability.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Outcome>}
 */
const outcomeOf = async (fixture, arguments_) => {
  const { code, stderr, stdout } = await runProgram(fixture, [
    "maia",
    "--json",
    ...arguments_,
  ]);
  const error = errorIn(stdout.trim() === "" ? stderr : stdout);
  return {
    code: error.code,
    exit: code,
    message: error.message,
    retryable: error.retryable,
  };
};

/**
 * The story's steps on a running Node, in turn.
 * @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>}
 */
export const steps = async (fixture) => {
  const shown = await outcomeOf(fixture, ["node", "update", "show"]);
  const state = stateFileOf(fixture);
  await mkdir(join(state, ".."), { recursive: true });
  await writeFile(
    state,
    JSON.stringify({
      available: {
        channel: "canary",
        checkedAt: FAR_CHECK_TIME,
        version: "0.1.0",
      },
      nodes: {},
    }),
  );
  const farShow = await outcomeOf(fixture, ["node", "update", "show"]);
  const farCheck = await outcomeOf(fixture, ["node", "update", "check"]);
  await writeFile(state, JSON.stringify({ nodes: {} }));
  const policy = ["node", "update", "policy", "set"];
  const read = ["--expected-revision", "0"];
  const set = await outcomeOf(fixture, [...policy, "manual", ...read]);
  const stale = await outcomeOf(fixture, [...policy, "notify", ...read]);
  return [
    { name: "show on a valid state", outcome: shown },
    { name: "show with a check time past year 9999", outcome: farShow },
    { name: "check with a check time past year 9999", outcome: farCheck },
    { name: "policy set at the revision read", outcome: set },
    { name: "policy set at that revision, now stale", outcome: stale },
  ];
};

/**
 * One run: the steps on a fresh fixture's Node, then the verifier over
 * their record.
 * @param {Options["product"]} product
 */
const once = async (product) => {
  const fixture = await sandboxFixture(product);
  try {
    const began = Date.now();
    await startDocumented(fixture);
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify({ steps: await steps(fixture) }));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings: [] };
  } finally {
    await tearDown(fixture);
  }
};

/** The updater-state story's measure: each run its steps and its verifier. */
export const updaterState = verifiedRuns(
  {
    note: "the Node's updater state and policy commands against a corrupt state file and a stale revision",
    series: STORY,
    story: STORY,
  },
  once,
);
