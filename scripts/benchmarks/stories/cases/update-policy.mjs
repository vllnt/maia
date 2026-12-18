import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The update-policy verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.453, and what that Node
 * answered the verifier after the run.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ steps: Step[] }} Run
 */

const recorded = /** @type {Readonly<{ record: Run; world: World }>} */ (
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../fixtures/bench-stories/update-policy.json",
      ),
      "utf8",
    ),
  )
);

/** The replies the update-policy verifier passes on: not paused, and notify at revision 4. */
export const world = recorded.world;

/** The record the update-policy verifier passes on. */
export const record = recorded.record;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(record);
  change(run);
  return run;
};

/** The record with one step's outcome replaced. @param {string} name @param {Record<string, unknown>} outcome */
const answered = (name, outcome) =>
  changed((run) => {
    run.steps = run.steps.map((step) =>
      step.name === name ? { ...step, outcome } : step,
    );
  });

/** The record with part of one step's answer changed. @param {string} name @param {Record<string, unknown>} part */
const resultWith = (name, part) =>
  changed((run) => {
    run.steps = run.steps.map((step) =>
      step.name === name
        ? {
            ...step,
            outcome: {
              ...step.outcome,
              result: {
                .../** @type {Record<string, unknown>} */ (step.outcome.result),
                ...part,
              },
            },
          }
        : step,
    );
  });

/** The Node's reply to `arguments_` with its answer's fields changed. @param {string} arguments_ @param {Record<string, unknown>} part @returns {World} */
const nodeWith = (arguments_, part) => {
  const reply = copied(world).find(([said]) => said === arguments_);
  if (reply === undefined) throw new Error(`no reply to ${arguments_}`);
  const body = /** @type {{ result: { result: Record<string, unknown> } }} */ (
    /** @type {{ body: unknown }} */ (reply[1]).body
  );
  body.result.result = { ...body.result.result, ...part };
  return [reply];
};

const UNREADABLE =
  "The update policy file cannot be read; set the policy again first.";
const PAUSED = "Updates are paused; resume updates first.";
const OTHER = "receipt_00000000000000000000000000000000";
const AT_UNREADABLE = "install preview under that policy";
const AT_PAUSE = "install preview while paused";

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    /the run took the steps .*"install preview while paused"\], not/u,
    [],
    changed((run) => {
      run.steps = run.steps.filter(({ name }) => name !== "resume");
    }),
  ],
  [
    /set notify exited 1 with "internal"/u,
    [],
    answered("set notify", { code: "internal", exit: 1, message: "failed" }),
  ],
  [
    /the default policy reads "notify", not automatic/u,
    [],
    resultWith("default policy", { value: "notify" }),
  ],
  [
    /the default policy reads "automatic", unreadable, not automatic/u,
    [],
    resultWith("default policy", { unreadable: true }),
  ],
  [
    /set notify answered "notify" at revision "0", not notify past "0"/u,
    [],
    resultWith("set notify", { revision: "0" }),
  ],
  [
    /set notify answered "manual" at revision "1", not notify past "0"/u,
    [],
    resultWith("set notify", { value: "manual" }),
  ],
  [
    /the policy after the set reads "automatic" at revision "1", not notify at "1"/u,
    [],
    resultWith("policy after the set", { value: "automatic" }),
  ],
  [
    /the policy after the set reads "notify" at revision "0", not notify at "1"/u,
    [],
    resultWith("policy after the set", { revision: "0" }),
  ],
  [
    /setting notify again answered "notify" with the receipt "receipt_e1ca14418b844e0cb21af407e201adbd", not notify with a receipt of its own/u,
    [],
    resultWith("set notify again", {
      receiptId: "receipt_e1ca14418b844e0cb21af407e201adbd",
    }),
  ],
  [
    /setting notify again answered "notify" with the receipt nothing, not notify with a receipt of its own/u,
    [],
    changed((run) => {
      const same = run.steps.find(({ name }) => name === "set notify again");
      const result = /** @type {Record<string, unknown>} */ (
        same?.outcome.result
      );
      delete result.receiptId;
    }),
  ],
  [
    /setting notify again answered "automatic" with the receipt/u,
    [],
    resultWith("set notify again", { value: "automatic" }),
  ],
  [
    /the repeated command ID answered the receipt "receipt_0+" \(replayed true\), not "receipt_8ee749d365c640eabbdbd0ec8e653349" replayed/u,
    [],
    resultWith("set manual with that command ID again", { receiptId: OTHER }),
  ],
  [
    /the repeated command ID answered the receipt "receipt_8ee749d365c640eabbdbd0ec8e653349" \(replayed false\)/u,
    [],
    resultWith("set manual with that command ID again", { replayed: false }),
  ],
  [
    /after the repeated command the policy reads "manual" at revision "4", not manual at "3"/u,
    [],
    resultWith("policy after the repeated command", { revision: "4" }),
  ],
  [
    /after the repeated command the policy reads "notify" at revision "3"/u,
    [],
    resultWith("policy after the repeated command", { value: "notify" }),
  ],
  [
    /a policy file that names no policy reads "automatic" \(unreadable true\), not manual and unreadable/u,
    [],
    resultWith("policy of a file that names no policy", { value: "automatic" }),
  ],
  [
    /a policy file that names no policy reads "manual" \(unreadable false\)/u,
    [],
    resultWith("policy of a file that names no policy", { unreadable: false }),
  ],
  [
    /install preview under that policy exited 0 with "no error", not 70 with storage_conflict/u,
    [],
    answered(AT_UNREADABLE, { exit: 0, result: {} }),
  ],
  [
    /install preview under that policy exited 70 with "lease_conflict", not 70 with storage_conflict/u,
    [],
    answered(AT_UNREADABLE, {
      code: "lease_conflict",
      exit: 70,
      message: UNREADABLE,
    }),
  ],
  [
    /install preview under that policy said "Updates are paused; resume updates first\.", not "The update policy file cannot be read/u,
    [],
    answered(AT_UNREADABLE, {
      code: "storage_conflict",
      exit: 70,
      message: PAUSED,
    }),
  ],
  [
    /set notify over that file answered "manual", not notify/u,
    [],
    resultWith("set notify over that file", { value: "manual" }),
  ],
  [
    /the pause answered paused true for "nothing", not paused for "release freeze"/u,
    [],
    resultWith("pause", { reason: "nothing" }),
  ],
  [
    /the pause answered paused false for "release freeze"/u,
    [],
    resultWith("pause", { paused: false }),
  ],
  [
    /the updater's state while paused reads paused false for "release freeze"/u,
    [],
    resultWith("state while paused", { paused: false }),
  ],
  [
    /the updater's state while paused reads paused true for "maintenance"/u,
    [],
    resultWith("state while paused", { reason: "maintenance" }),
  ],
  [
    /install preview while paused exited 0 with "no error", not 70 with storage_conflict/u,
    [],
    answered(AT_PAUSE, { exit: 0, result: {} }),
  ],
  [
    /install preview while paused exited 75 with "storage_conflict", not 70 with storage_conflict/u,
    [],
    answered(AT_PAUSE, { code: "storage_conflict", exit: 75, message: PAUSED }),
  ],
  [
    /install preview while paused said "The update policy file cannot be read; set the policy again first\.", not "Updates are paused/u,
    [],
    answered(AT_PAUSE, {
      code: "storage_conflict",
      exit: 70,
      message: UNREADABLE,
    }),
  ],
  [
    /the resume answered paused true, not false/u,
    [],
    resultWith("resume", { paused: true }),
  ],
  [
    /the Node's updater reads paused true for "release freeze" after the resume/u,
    nodeWith("node update show", { paused: true, reason: "release freeze" }),
  ],
  [
    /the Node's updater reads paused false for "release freeze" after the resume/u,
    nodeWith("node update show", { reason: "release freeze" }),
  ],
  [
    /the Node's policy reads "manual" at revision "4", not notify at "4"/u,
    nodeWith("node update policy show", { value: "manual" }),
  ],
  [
    /the Node's policy reads "notify" at revision "3", not notify at "4"/u,
    nodeWith("node update policy show", { revision: "3" }),
  ],
  [
    /the Node's policy reads "notify" at revision "4", unreadable, not notify at "4"/u,
    nodeWith("node update policy show", { unreadable: true }),
  ],
];
