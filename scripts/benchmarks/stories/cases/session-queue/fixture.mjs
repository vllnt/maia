import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changedIn, copied, keyIn } from "../../verifier-cases.mjs";

/**
 * The session-queue verifier's cases. Its record and world are what the
 * runner recorded on a Node of 0.1.0-canary.457 with the stand-in agent,
 * and what that Node answered the verifier after the run. Before #550
 * (0.1.0-canary.370), the Node failed every read of the Session's events
 * after a promote that steers, with `storage_corrupt`.
 *
 * @typedef {import("../../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../../verifier-cases.mjs").Result} Result
 * @typedef {import("../../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ held: string; session: string; steps: Step[] }} Run
 */

const recorded = /** @type {Readonly<{ record: Run; world: World }>} */ (
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../fixtures/bench-stories/sessions/session-queue.json",
      ),
      "utf8",
    ),
  )
);

/** The replies the session-queue verifier passes on. */
export const world = recorded.world;

/** The record the session-queue verifier passes on. */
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

/** A step's answer in a run. @param {Run} run @param {string} name @returns {Result} */
const resultIn = (run, name) =>
  /** @type {Result} */ (
    run.steps.find((step) => step.name === name)?.outcome.result ?? {}
  );

/** The record with part of one step's answer changed. @param {string} name @param {Record<string, unknown>} part */
const resultWith = (name, part) =>
  changed((run) => {
    Object.assign(resultIn(run, name), part);
  });

/** The turn a step's answer names. @param {string} name */
const turnOf = (name) => String(resultIn(record, name).turnId);

const FIRST = turnOf("send with no mode");
const SECOND = turnOf("send with --queue");
const OTHER = "turn_00000000000000000000000000000000";

/** The Node's turn with part of it changed. @param {string} id @param {Record<string, unknown>} part */
const turnWith = (id, part) =>
  changedIn(world, `session turn show ${id} --include-content`, (result) => {
    Object.assign(/** @type {Result} */ (result.turn), part);
  });

/** The Session's events with `change` applied. @param {(items: Result[]) => void} change */
const eventsWith = (change) =>
  changedIn(world, keyIn(world, "session events list", 0), (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/** A listing with `change` applied to its rows. @param {number} index @param {(items: Result[]) => void} change */
const listedWith = (index, change) =>
  changedIn(world, keyIn(world, "session list --all", index), (result) => {
    change(/** @type {Result[]} */ (result.items));
  });

/** A refusal of a step as the runner records it. @param {string} code @param {number} exit */
const refusal = (code, exit) => ({ code, exit, message: "refused" });

export {
  answered,
  changed,
  eventsWith,
  FIRST,
  listedWith,
  OTHER,
  refusal,
  resultIn,
  resultWith,
  SECOND,
  turnOf,
  turnWith,
};
