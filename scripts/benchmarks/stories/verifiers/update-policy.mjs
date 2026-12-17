import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): each
 * update command it ran on a sandboxed Node, with its exit code and its
 * error's code and message, or the fields of its answer. The verifier
 * checks each step against control-updates.mdx, "Choose what the updater
 * does with a release", "Install a release now" and "Pause and resume",
 * then asks the Node for the policy and the pause the run ends with.
 * @typedef {Readonly<{ paused?: unknown; reason?: unknown; receiptId?: unknown; replayed?: unknown; revision?: unknown; unreadable?: unknown; value?: unknown }>} Answer
 * @typedef {Readonly<{ code?: unknown; exit?: unknown; message?: unknown; result?: Answer }>} Outcome
 * @typedef {Readonly<{ name?: unknown; outcome?: Outcome }>} Step
 * @typedef {Readonly<{ steps?: ReadonlyArray<Step> }>} Run
 * @typedef {(name: string) => Answer} Answered a step that succeeded, by name: its answer
 */

/** The steps the runner plans, in its order. */
const PLANNED = [
  "default policy",
  "set notify",
  "policy after the set",
  "set notify again",
  "set manual with a command ID",
  "set manual with that command ID again",
  "policy after the repeated command",
  "policy of a file that names no policy",
  "install preview under that policy",
  "set notify over that file",
  "pause",
  "state while paused",
  "install preview while paused",
  "resume",
];

/** The pause's reason the runner gave. */
const REASON = "release freeze";

/** The code and exit of the Node's hold on an install now. */
const HELD = "storage_conflict";
const HELD_EXIT = 70;

/** What the Node says when it holds an install now, by cause (control.ts). */
const UNREADABLE =
  "The update policy file cannot be read; set the policy again first.";
const PAUSED = "Updates are paused; resume updates first.";

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no update steps");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A value as JSON text, for a reason. @param {unknown} value */
const shown = (value) => JSON.stringify(value) ?? "nothing";

/** A revision as a number, or nothing. @param {unknown} revision */
const numberOf = (revision) =>
  typeof revision === "string" && /^\d+$/u.test(revision)
    ? Number(revision)
    : Number.NaN;

/**
 * Each planned step, once and in order; returns each step's outcome by
 * name. @param {Run} run @returns {ReadonlyMap<string, Outcome>}
 */
const stepsOf = (run) => {
  const names = (run.steps ?? []).map(({ name }) => name);
  expect(
    shown(names) === shown(PLANNED),
    `the run took the steps ${shown(names)}, not ${shown(PLANNED)}`,
  );
  return new Map(
    (run.steps ?? []).map(({ name, outcome }) => [String(name), outcome ?? {}]),
  );
};

/** A reader of each step that must have succeeded. @param {ReadonlyMap<string, Outcome>} steps @returns {Answered} */
const answeredIn = (steps) => (name) => {
  const outcome = steps.get(name);
  expect(
    outcome?.exit === 0,
    `${name} exited ${shown(outcome?.exit)} with ${shown(outcome?.code ?? "no error")}`,
  );
  return outcome?.result ?? {};
};

/** The default policy, the set and its read. @param {Answered} answered */
const checkSet = (answered) => {
  const first = answered("default policy");
  expect(
    first.value === "automatic" && first.unreadable === undefined,
    `the default policy reads ${shown(first.value)}${first.unreadable === true ? ", unreadable" : ""}, not automatic`,
  );
  const set = answered("set notify");
  expect(
    set.value === "notify" && numberOf(set.revision) > numberOf(first.revision),
    `set notify answered ${shown(set.value)} at revision ${shown(set.revision)}, not notify past ${shown(first.revision)}`,
  );
  const after = answered("policy after the set");
  expect(
    after.value === "notify" && after.revision === set.revision,
    `the policy after the set reads ${shown(after.value)} at revision ${shown(after.revision)}, not notify at ${shown(set.revision)}`,
  );
};

/** The same policy set again, and one command ID sent twice. @param {Answered} answered */
const checkReceipts = (answered) => {
  const set = answered("set notify");
  const same = answered("set notify again");
  expect(
    same.value === "notify" &&
      typeof same.receiptId === "string" &&
      same.receiptId !== set.receiptId,
    `setting notify again answered ${shown(same.value)} with the receipt ${shown(same.receiptId)}, not notify with a receipt of its own`,
  );
  const first = answered("set manual with a command ID");
  const again = answered("set manual with that command ID again");
  expect(
    again.receiptId === first.receiptId && again.replayed === true,
    `the repeated command ID answered the receipt ${shown(again.receiptId)} (replayed ${shown(again.replayed)}), not ${shown(first.receiptId)} replayed`,
  );
  const after = answered("policy after the repeated command");
  expect(
    after.value === "manual" && after.revision === first.revision,
    `after the repeated command the policy reads ${shown(after.value)} at revision ${shown(after.revision)}, not manual at ${shown(first.revision)}`,
  );
};

/**
 * An install-now preview the Node held, with the docs' sentence.
 * @param {ReadonlyMap<string, Outcome>} steps @param {string} name @param {string} message
 */
const checkRefused = (steps, name, message) => {
  const outcome = steps.get(name);
  expect(
    outcome?.exit === HELD_EXIT && outcome.code === HELD,
    `${name} exited ${shown(outcome?.exit)} with ${shown(outcome?.code ?? "no error")}, not ${String(HELD_EXIT)} with ${HELD}`,
  );
  expect(
    outcome?.message === message,
    `${name} said ${shown(outcome?.message)}, not ${shown(message)}`,
  );
};

/** A policy file that names no policy reads as manual, and holds an install. @param {ReadonlyMap<string, Outcome>} steps @param {Answered} answered */
const checkUnreadable = (steps, answered) => {
  const policy = answered("policy of a file that names no policy");
  expect(
    policy.value === "manual" && policy.unreadable === true,
    `a policy file that names no policy reads ${shown(policy.value)} (unreadable ${shown(policy.unreadable)}), not manual and unreadable`,
  );
  checkRefused(steps, "install preview under that policy", UNREADABLE);
  const repaired = answered("set notify over that file");
  expect(
    repaired.value === "notify",
    `set notify over that file answered ${shown(repaired.value)}, not notify`,
  );
};

/** The pause, its reason in the updater's state, a held install, and the resume. @param {ReadonlyMap<string, Outcome>} steps @param {Answered} answered */
const checkPause = (steps, answered) => {
  const paused = answered("pause");
  expect(
    paused.paused === true && paused.reason === REASON,
    `the pause answered paused ${shown(paused.paused)} for ${shown(paused.reason)}, not paused for ${shown(REASON)}`,
  );
  const state = answered("state while paused");
  expect(
    state.paused === true && state.reason === REASON,
    `the updater's state while paused reads paused ${shown(state.paused)} for ${shown(state.reason)}, not paused for ${shown(REASON)}`,
  );
  checkRefused(steps, "install preview while paused", PAUSED);
  const resumed = answered("resume");
  expect(
    resumed.paused === false,
    `the resume answered paused ${shown(resumed.paused)}, not false`,
  );
};

/** The Node now: updates not paused, and the policy the last set wrote. @param {Answered} answered */
const checkNode = (answered) => {
  const state = /** @type {Answer} */ (read("node", "update", "show"));
  expect(
    state.paused === false && state.reason === undefined,
    `the Node's updater reads paused ${shown(state.paused)} for ${shown(state.reason)} after the resume`,
  );
  const policy = /** @type {Answer} */ (
    read("node", "update", "policy", "show")
  );
  const last = answered("set notify over that file");
  expect(
    policy.value === "notify" &&
      policy.unreadable === undefined &&
      policy.revision === last.revision,
    `the Node's policy reads ${shown(policy.value)} at revision ${shown(policy.revision)}${policy.unreadable === true ? ", unreadable" : ""}, not notify at ${shown(last.revision)}`,
  );
};

verify(import.meta.url, () => {
  const steps = stepsOf(recorded());
  const answered = answeredIn(steps);
  checkSet(answered);
  checkReceipts(answered);
  checkUnreadable(steps, answered);
  checkPause(steps, answered);
  checkNode(answered);
});
