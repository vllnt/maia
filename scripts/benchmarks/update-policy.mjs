import { chmod, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  runProgram,
  sandboxFixture,
  startDocumented,
  tearDown,
} from "./measure-node.mjs";
import { stateFileOf } from "./updater-state.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The update-policy story's runner (upd.channels): on a sandboxed Node of
 * the build under test, as control-updates.mdx describes, the runner
 *
 * - reads the default policy, sets `notify` and reads it back;
 * - sets `notify` again, then sets `manual` twice with one command ID;
 * - writes a word that names no policy into the policy file, reads the
 *   policy, and previews an install now;
 * - sets the policy again, pauses updates with a reason, reads the
 *   updater's state, previews an install now, and resumes.
 *
 * It records each command's exit code, its error's code and message, and
 * the fields of its answer the verifier reads; the story's verifier
 * judges the record (`MAIA_BENCH_EXPECTED`) and asks the Node for the
 * policy and the pause it ends with.
 *
 * @typedef {import("./measure.mjs").Options} Options
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<Record<string, unknown>>} Answer the fields of an answer the verifier reads
 * @typedef {Readonly<{ code?: unknown; exit: number | null; message?: unknown; result?: Answer }>} Outcome what a command printed: its exit code, and its error's code and message or its answer
 * @typedef {Readonly<{ name: string; outcome: Outcome }>} Step
 */

const STORY = "update-policy";

/** A word the policy file holds that names no policy. */
export const PLANTED = "sometimes";

/** The pause's reason, as the docs write it. */
export const REASON = "release freeze";

/** The command ID the story repeats. */
const REPEATED = "update-policy-repeated";

/** The Node an install-now preview names; each refusal comes before its lookup. */
const NODE = "default";

/** The answer fields the verifier reads. */
const READ = new Set([
  "paused",
  "reason",
  "receiptId",
  "replayed",
  "revision",
  "unreadable",
  "value",
]);

/** The fields of `result` the verifier reads. @param {unknown} result @returns {Answer} */
const keptOf = (result) =>
  Object.fromEntries(
    Object.entries(
      /** @type {Record<string, unknown>} */ (result ?? {}),
    ).filter(([key]) => READ.has(key)),
  );

/** A CLI body, or nothing when the text holds none. @param {string} text @returns {Record<string, unknown>} */
const bodyOf = (text) => {
  try {
    /** @type {Record<string, unknown>} */
    const body = JSON.parse(text);
    return body;
  } catch {
    return {};
  }
};

/**
 * `maia --json <arguments>` on the fixture: its exit code, and its error's
 * code and message or the fields of its answer the verifier reads.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {Promise<Outcome>}
 */
const outcomeOf = async (fixture, arguments_) => {
  const { code, stderr, stdout } = await runProgram(fixture, [
    "maia",
    "--json",
    ...arguments_,
  ]);
  const body = bodyOf(stdout.trim() === "" ? stderr : stdout);
  const error = /** @type {Record<string, unknown> | undefined} */ (body.error);
  if (error !== undefined)
    return { code: error.code, exit: code, message: error.message };
  const answer = /** @type {{ result?: unknown } | undefined} */ (body.result);
  return { exit: code, result: keptOf(answer?.result) };
};

/** `maia node update <arguments>` on the fixture. @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ */
const update = (fixture, ...arguments_) =>
  outcomeOf(fixture, ["node", "update", ...arguments_]);

/** Writes `word` into the policy file, private to its owner as the Node requires. @param {Guarded} fixture @param {string} word */
const writePolicy = async (fixture, word) => {
  const policy = join(dirname(stateFileOf(fixture)), "update-policy");
  await writeFile(policy, `${word}\n`, { mode: 0o600 });
  await chmod(policy, 0o600);
};

/** The default policy, a set and a read, and two sets that answer with receipts. @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>} */
const policySteps = async (fixture) => {
  const shown = await update(fixture, "policy", "show");
  const set = await update(fixture, "policy", "set", "notify");
  const shownSet = await update(fixture, "policy", "show");
  const same = await update(fixture, "policy", "set", "notify");
  const once = ["policy", "set", "manual", "--command-id", REPEATED];
  const first = await update(fixture, ...once);
  const repeated = await update(fixture, ...once);
  const shownRepeated = await update(fixture, "policy", "show");
  return [
    { name: "default policy", outcome: shown },
    { name: "set notify", outcome: set },
    { name: "policy after the set", outcome: shownSet },
    { name: "set notify again", outcome: same },
    { name: "set manual with a command ID", outcome: first },
    { name: "set manual with that command ID again", outcome: repeated },
    { name: "policy after the repeated command", outcome: shownRepeated },
  ];
};

/** A policy file that names no policy: the read and an install-now preview. @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>} */
const unreadableSteps = async (fixture) => {
  await writePolicy(fixture, PLANTED);
  const shown = await update(fixture, "policy", "show");
  const preview = await update(fixture, "apply", NODE, "--dry-run");
  const repaired = await update(fixture, "policy", "set", "notify");
  return [
    { name: "policy of a file that names no policy", outcome: shown },
    { name: "install preview under that policy", outcome: preview },
    { name: "set notify over that file", outcome: repaired },
  ];
};

/** A pause with a reason: the state, an install-now preview, and the resume. @param {Guarded} fixture @returns {Promise<ReadonlyArray<Step>>} */
const pauseSteps = async (fixture) => {
  const paused = await update(fixture, "pause", "--reason", REASON);
  const shown = await update(fixture, "show");
  const preview = await update(fixture, "apply", NODE, "--dry-run");
  const resumed = await update(fixture, "resume");
  return [
    { name: "pause", outcome: paused },
    { name: "state while paused", outcome: shown },
    { name: "install preview while paused", outcome: preview },
    { name: "resume", outcome: resumed },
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
    const steps = [
      ...(await policySteps(fixture)),
      ...(await unreadableSteps(fixture)),
      ...(await pauseSteps(fixture)),
    ];
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify({ steps }));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings: [] };
  } finally {
    await tearDown(fixture);
  }
};

/** The update-policy story's measure: each run its steps and its verifier. */
export const updatePolicy = verifiedRuns(
  {
    note: "the update policy's default, a set and its read, a repeated set and a repeated command ID, a policy file that names no policy, and a pause with a reason, each against an install-now preview where the docs promise a refusal; the verifier checks each step and asks the Node for the policy and the pause it ends with",
    series: STORY,
    story: STORY,
  },
  once,
);
