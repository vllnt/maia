import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The updater-state verifier's cases. Its record is what the runner
 * recorded on a Node of the first published canary that holds #587;
 * `before587` is the same run on 0.1.0-canary.433, published before
 * #587, whose Node failed `show` and `check` on a check time past year
 * 9999 with an unknown outcome (exit 76) and refused a stale policy
 * revision as a final conflict (exit 70).
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ name: string; outcome: Record<string, unknown> }} Step
 * @typedef {{ steps: Step[] }} Run
 */

const { before587, record: healthy } =
  /** @type {Readonly<{ before587: Run; record: Run }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/updater-state.json",
        ),
        "utf8",
      ),
    )
  );

/** The Node's policy reply. @param {string} value @param {string} revision @returns {World} */
const policyReply = (value, revision) => [
  [
    "node update policy show",
    {
      body: {
        ok: true,
        result: {
          command: "node.update.policy.get",
          result: { method: "node.update.policy.get", revision, value },
        },
      },
    },
  ],
];

/** The reply the updater-state verifier passes on: the policy the first set wrote. */
export const world = policyReply("manual", "1");

/** The record the updater-state verifier passes on. */
export const record = healthy;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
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

const FAR_SHOW = "show with a check time past year 9999";
const FAR_CHECK = "check with a check time past year 9999";
const STALE = "policy set at that revision, now stale";

/** The words the Node refuses a corrupt updater state file with. */
const INVALID =
  "The updater state file (update-state.json in the Maia state directory) is invalid; repair or remove it.";

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    /show with a check time past year 9999: exit 76 outcome_unknown, not retryable, not refused as an invalid state file; check with a check time past year 9999: exit 76 outcome_unknown.*now stale: exit 70 storage_conflict, not retryable, not exit 75 storage_conflict, retryable/u,
    [],
    before587,
  ],
  [
    /show on a valid state: exit 1 internal, not retryable, not exit 0/u,
    [],
    answered("show on a valid state", { code: "internal", exit: 1 }),
  ],
  [
    /check with a check time past year 9999: exit 76 outcome_unknown, not retryable, not refused as an invalid state file/u,
    [],
    answered(FAR_CHECK, {
      code: "outcome_unknown",
      exit: 76,
      message: INVALID,
    }),
  ],
  [
    /show with a check time past year 9999: exit 1 blocked, not retryable, not refused as an invalid state file/u,
    [],
    answered(FAR_SHOW, {
      code: "blocked",
      exit: 1,
      message: "The updater state file cannot be read.",
    }),
  ],
  [
    /policy set at the revision read: exit 70 storage_conflict, not retryable, not exit 0/u,
    [],
    answered("policy set at the revision read", {
      code: "storage_conflict",
      exit: 70,
      retryable: false,
    }),
  ],
  [
    /now stale: exit 70 storage_conflict, not retryable, not exit 75 storage_conflict, retryable/u,
    [],
    answered(STALE, { code: "storage_conflict", exit: 70, retryable: false }),
  ],
  [
    /now stale: exit 75 lease_conflict, retryable, not exit 75 storage_conflict, retryable/u,
    [],
    answered(STALE, { code: "lease_conflict", exit: 75, retryable: true }),
  ],
  [
    /now stale: exit 0, not exit 75 storage_conflict, retryable/u,
    [],
    answered(STALE, { exit: 0 }),
  ],
  [
    /the Node's policy is notify at revision 2, not manual at revision 1/u,
    policyReply("notify", "2"),
  ],
  [
    /the Node's policy is automatic at revision 0, not manual at revision 1/u,
    policyReply("automatic", "0"),
  ],
  [
    /no step: check with a check time past year 9999/u,
    [],
    changed((run) => {
      run.steps = run.steps.filter(({ name }) => name !== FAR_CHECK);
    }),
  ],
  [
    /an unplanned or repeated step: show with a check time past year 9999/u,
    [],
    changed((run) => {
      const repeated = run.steps.find(({ name }) => name === FAR_SHOW);
      if (repeated !== undefined) run.steps.push(repeated);
    }),
  ],
];
