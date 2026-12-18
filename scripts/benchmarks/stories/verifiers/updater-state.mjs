import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): each
 * updater command it ran on a sandboxed Node, with its exit code and its
 * error, and the check time its result held. The verifier checks that the
 * Node reads a state file whose check time is the last millisecond of year
 * 9999, and refuses one whose check time lies past it as an invalid state
 * file, a final `storage_conflict` (exit 70), where an unhandled defect used
 * to leave the outcome unknown (exit 76). It checks that `show`, `check` and
 * `status` read a file with all six of its times at 0, and one with all six
 * at the last millisecond of year 9999, `check` reading the check time back
 * at each bound; and that each of them refuses, as that invalid state file,
 * every file that puts one of the six times one millisecond out of range,
 * at -1 or at the first millisecond of year 10000. It checks that a policy
 * set at a stale revision fails as a retryable conflict (exit 75), not a
 * final one (exit 70). The Node itself must then read the policy the first
 * set wrote, so the stale set changed nothing.
 * @typedef {Readonly<{ checkedAt?: unknown; code?: unknown; exit?: unknown; message?: unknown; retryable?: unknown }>} Outcome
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

/** The commands that read the whole state file, each of which must refuse any one bad time in it. */
const READERS = ["show", "check", "status"];

/** The six times of an updater state file, by the path a step names. */
const FIELDS = [
  "available.checkedAt",
  "nodes[local].busy.since",
  "nodes[local].reachedAt",
  "nodes[local].requested.at",
  "web.failure.at",
  "web.live.at",
];

/** The first and last times the Node reads: 0 and the last millisecond of year 9999. */
const BOUNDS = [0, 253_402_300_799_999];

/** One millisecond past each bound: before 1970 and into year 10000. */
const OUT_OF_RANGE = [-1, 253_402_300_800_000];

/** The check time `check` must read back from a file with every time at a bound. @type {ReadonlyMap<string, string>} */
const READ_BACK = new Map(
  BOUNDS.map((time) => [
    `check with every time at ${String(time)}`,
    new Date(time).toISOString(),
  ]),
);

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
  ...READERS.flatMap((command) => [
    ...BOUNDS.map(
      (time) =>
        /** @type {const} */ ([
          `${command} with every time at ${String(time)}`,
          SUCCEEDED,
        ]),
    ),
    ...FIELDS.flatMap((field) =>
      OUT_OF_RANGE.map(
        (time) =>
          /** @type {const} */ ([
            `${command} with ${field} at ${String(time)}`,
            REFUSED,
          ]),
      ),
    ),
  ]),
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
  const misread = [...READ_BACK].flatMap(([name, time]) => {
    const read = run.steps?.find((step) => step.name === name)?.outcome
      ?.checkedAt;
    return read === time ? [] : [`${name} read ${String(read)}, not ${time}`];
  });
  expect(misread.length === 0, `the check time: ${misread.join("; ")}`);
};

verify(import.meta.url, () => {
  checkSteps(recorded());
  checkPolicy();
});
