import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): each
 * updater command it ran on a sandboxed Node, with its exit code and its
 * error. The verifier checks that the Node reads a state file whose check
 * time is the last millisecond of year 9999, and refuses one whose check
 * time lies past it as an invalid state file, a final `storage_conflict`
 * (exit 70), where an unhandled defect used to leave the outcome unknown
 * (exit 76); and that a policy set at a stale revision fails as a retryable
 * conflict (exit 75), not a final one (exit 70). The Node itself must then
 * read the policy the first set wrote, so the stale set changed nothing.
 * @typedef {Readonly<{ code?: unknown; exit?: unknown; message?: unknown; retryable?: unknown }>} Outcome
 * @typedef {Readonly<{ name?: unknown; outcome?: Outcome }>} Step
 * @typedef {Readonly<{ steps?: ReadonlyArray<Step> }>} Run
 */

/** A refusal of the corrupt state file: its words name the file as invalid. */
const REFUSED_STATE =
  /updater state file \(update-state\.json[^)]*\)[^;]* is invalid/u;

const SUCCEEDED = "exit 0";

/** The Node's refusal of the corrupt state file, in the terms `said` uses. */
const REFUSED =
  "exit 70 storage_conflict, not retryable, as an invalid state file";

/** Each step the record must hold and what it must have printed, as text. @type {ReadonlyMap<string, string>} */
const EXPECTED = new Map([
  ["check on a valid state", SUCCEEDED],
  ["check with a check time past year 9999", REFUSED],
  [
    "policy set at that revision, now stale",
    "exit 75 storage_conflict, retryable",
  ],
  ["policy set at the revision read", SUCCEEDED],
  ["show on a valid state", SUCCEEDED],
  ["show with a check time past year 9999", REFUSED],
]);

/**
 * An outcome as text: its exit code, error code and retryability, and
 * whether its words name the updater state file as invalid.
 * @param {Outcome | undefined} outcome
 */
const said = (outcome) => {
  if (outcome?.exit === 0) return SUCCEEDED;
  const retry = outcome?.retryable === true ? "retryable" : "not retryable";
  const invalid =
    typeof outcome?.message === "string" && REFUSED_STATE.test(outcome.message)
      ? ", as an invalid state file"
      : "";
  return `exit ${String(outcome?.exit)} ${String(outcome?.code)}, ${retry}${invalid}`;
};

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no updater steps");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** The Node holds the policy the first set wrote, at the revision it made. */
const checkPolicy = () => {
  const { revision, value } =
    /** @type {{ revision?: unknown; value?: unknown }} */ (
      read("node", "update", "policy", "show")
    );
  expect(
    value === "manual" && revision === "1",
    `the Node's policy is ${String(value)} at revision ${String(revision)}, not manual at revision 1`,
  );
};

/** Each planned step ran once and printed what it must. @param {Run} run */
const checkSteps = (run) => {
  const steps = (run.steps ?? []).map(({ name, outcome }) => ({
    name: String(name),
    said: said(outcome),
  }));
  const named = steps.map(({ name }) => name);
  const missing = [...EXPECTED.keys()].filter((name) => !named.includes(name));
  expect(missing.length === 0, `no step: ${missing.join("; ")}`);
  const extra = named.filter(
    (name, index) => !EXPECTED.has(name) || named.indexOf(name) !== index,
  );
  expect(
    extra.length === 0,
    `an unplanned or repeated step: ${extra.join("; ")}`,
  );
  const wrong = steps.flatMap(({ name, said: outcome }) =>
    EXPECTED.get(name) === outcome
      ? []
      : [`${name}: ${outcome}, not ${String(EXPECTED.get(name))}`],
  );
  expect(wrong.length === 0, wrong.join("; "));
};

verify(import.meta.url, () => {
  checkSteps(recorded());
  checkPolicy();
});
