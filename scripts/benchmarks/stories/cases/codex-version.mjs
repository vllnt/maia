import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The codex-version verifier's cases. Its record and world come from
 * the source until a canary run records them: the refusals are the CLI's
 * error body holding the Node's own words (`application.ts`,
 * `session-protocol.ts`), the plan and the status are the shapes the CLI
 * prints, and the hung plan's `elapsedMs` is the reader's deadline plus
 * its kill grace, not a measurement. A `canary:verify` run of
 * `codex-version` with recording on replaces
 * `scripts/fixtures/bench-stories/codex-version.json`; the failures hold
 * on whatever it records.
 *
 * `before600` is the run through a Node from before #600, which planned
 * every Codex without reading its version; `before610` the run through a
 * Node with #600 and without #610, which read a version past the bound
 * (`isBoundedVersion`) as one from 0.153.0 up and planned it.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, stderr, stdout }`, and the hung Codex's `elapsedMs` and `hung`
 * @typedef {{ bare: Printed; control: Printed; digits: Printed; core: Printed; long: Printed; old: Printed; planted: string; silent: Printed; unapproved: Printed }} Run
 * @typedef {"bare" | "control" | "digits" | "core" | "long" | "old" | "silent" | "unapproved"} Key
 */

const { record: healthy, world } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/codex-version.json",
        ),
        "utf8",
      ),
    )
  );

export { world };

/** The record the codex-version verifier passes on. */
export const record = healthy;

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a run's fields replaced. @param {Key} key @param {Printed} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record without a run. @param {Key} key */
const without = (key) =>
  changed((run) => {
    Reflect.deleteProperty(run, key);
  });

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The CLI's error body. @param {string} code @param {string} message */
const refused = (code, message) =>
  JSON.stringify({ error: { code, message, retryable: false }, ok: false });

/** The result of a command as a success body. @param {string} command @param {object} result */
const answered = (command, result) => ({
  ok: true,
  result: { command, result },
});

/** What a plan prints when it plans a Codex. */
const PLANNED = JSON.stringify(
  answered("integration.plan", {
    integration: "codex",
    plan: { planId: "plan_example0002" },
  }),
);

/** A status that shows a Codex a person approved. */
const APPROVED = answered("integration.status", {
  integration: "codex",
  items: [{ authorization: { state: "active" }, nextAction: "none" }],
});

const NO_VERSION = "Codex reported no version Maia can read";
const PLANTED = healthy.planted;
const ORIGINAL = "the original stand-in Codex";
const SILENT = "a Codex whose --version never answers";

/** Each Codex past the bound: its run, how a failure names it and the part past the bound. @type {ReadonlyArray<readonly [Key, string, string]>} */
const UNBOUNDED = [
  [
    "digits",
    "a Codex that reports codex-cli 0.153.0+<24 digits>",
    "012345678901234567890123",
  ],
  ["core", "a Codex that reports codex-cli 100000.0.0", "100000"],
  [
    "long",
    "a Codex that reports codex-cli 0.153.1-<17 letters>",
    "abcdefghijklmnopq",
  ],
];

/** Each refused Codex: its run, how a failure names it and the words its refusal holds. @type {ReadonlyArray<readonly [Key, string, string]>} */
const REFUSED = [
  ["old", "a Codex that reports codex-cli 0.0.1", "older than 0.153.0"],
  ["silent", SILENT, NO_VERSION],
  [
    "bare",
    "a Codex whose --version prints a bare 0.200.0 after an update notice",
    NO_VERSION,
  ],
  ...UNBOUNDED.map(
    ([key, what]) => /** @type {const} */ ([key, what, NO_VERSION]),
  ),
];

/** The run through a Node from before #600: each Codex planned, none refused, none run for its version. */
const before600 = changed((run) => {
  REFUSED.forEach(([key]) => {
    run[key] = { ...run[key], code: 0, stderr: "", stdout: PLANNED };
  });
  run.silent = { ...run.silent, elapsedMs: 900, hung: "never started" };
});

/** The run through a Node with #600 and without #610: each Codex past the bound planned. */
const before610 = changed((run) => {
  UNBOUNDED.forEach(([key]) => {
    run[key] = { ...run[key], code: 0, stderr: "", stdout: PLANNED };
  });
});

/** What the failure of a refusal that prints the part of a version past the bound says. @param {readonly [Key, string, string]} unbounded @returns {Failure} */
const echoFailure = ([key, what, part]) => [
  literally(
    `the plan of ${what} printed ${part}, the part of its version past the bound`,
  ),
  [],
  withRun(key, {
    stderr: refused(
      "configuration_invalid",
      `${NO_VERSION}. Check that 'codex --version' prints one (it printed ${part}), then plan again.`,
    ),
  }),
];

/** What the failures of one refused Codex's exit and refusal say. @param {readonly [Key, string, string]} refusal @returns {ReadonlyArray<Failure>} */
const refusalFailures = ([key, what, words]) => [
  [
    literally(`the plan approved ${what} (exit 0)`),
    [],
    withRun(key, { code: 0, stderr: "", stdout: PLANNED }),
  ],
  [
    literally(`the plan of ${what} exited 1, not 70`),
    [],
    withRun(key, { code: 1 }),
  ],
  [
    literally(`the plan of ${what} printed no refusal`),
    [],
    withRun(key, { stderr: PLANNED }),
  ],
  [
    literally(
      `the plan of ${what} refused with internal_error, not configuration_invalid`,
    ),
    [],
    withRun(key, { stderr: refused("internal_error", words) }),
  ],
];

/** What the failures of one refused Codex's words, output and record say. @param {readonly [Key, string, string]} refusal @returns {ReadonlyArray<Failure>} */
const wordsFailures = ([key, what, words]) => [
  [
    literally(
      `the plan of ${what} refused with "Codex failed", which does not say "${words}"`,
    ),
    [],
    withRun(key, { stderr: refused("configuration_invalid", "Codex failed") }),
  ],
  [
    literally(`the plan of ${what} printed the value the stand-in planted`),
    [],
    withRun(key, {
      stderr: refused("configuration_invalid", `${words}: ${PLANTED}`),
    }),
  ],
  [
    literally(`the plan of ${what} printed the value the stand-in planted`),
    [],
    withRun(key, { stdout: `${PLANTED}\n` }),
  ],
  [
    literally(`the record holds no run of the plan of ${what}`),
    [],
    without(key),
  ],
];

/** The changes to the hung Codex's record: how long the plan took, and what became of it. @type {ReadonlyArray<Failure>} */
const hungFailures = [
  [
    literally(
      `the plan of ${SILENT} took 10000 ms to refuse, over the 10000 ms`,
    ),
    [],
    withRun("silent", { elapsedMs: 10_000 }),
  ],
  [
    literally(
      `the record holds no number of milliseconds for the plan of ${SILENT}`,
    ),
    [],
    withRun("silent", { elapsedMs: "3500" }),
  ],
  [
    literally(
      `the record holds no number of milliseconds for the plan of ${SILENT}`,
    ),
    [],
    changed((run) => {
      Reflect.deleteProperty(run.silent, "elapsedMs");
    }),
  ],
  [
    literally(`the plan never ran --version of ${SILENT}`),
    [],
    withRun("silent", { hung: "never started" }),
  ],
  [
    literally(`${SILENT} was still running 5 s after the plan refused it`),
    [],
    withRun("silent", { hung: "left running" }),
  ],
  [
    literally(`the record holds no state of ${SILENT}`),
    [],
    changed((run) => {
      Reflect.deleteProperty(run.silent, "hung");
    }),
  ],
];

/** The changes to the control's and the status reads. @type {ReadonlyArray<Failure>} */
const readFailures = [
  [
    literally(
      `the plan of ${ORIGINAL} exited 70, not 0: a refusal above may come from the fixture, not the version`,
    ),
    [],
    withRun("control", {
      code: 70,
      stderr: refused("configuration_invalid", NO_VERSION),
      stdout: "",
    }),
  ],
  [
    literally(`the plan of ${ORIGINAL} named no plan ID`),
    [],
    withRun("control", { stdout: PLANNED.replace("plan_example0002", "") }),
  ],
  [
    literally(`the record holds no run of the plan of ${ORIGINAL}`),
    [],
    without("control"),
  ],
  [
    literally(
      "maia integration status codex shows an approval after the refused plans, not no_authorization",
    ),
    [],
    withRun("unapproved", { stdout: JSON.stringify(APPROVED) }),
  ],
  [
    literally("maia integration status codex exited 1 after the refused plans"),
    [],
    withRun("unapproved", { code: 1 }),
  ],
  [
    literally("the record holds no status read after the refused plans"),
    [],
    without("unapproved"),
  ],
  [
    literally(
      "maia integration status codex shows an approval at the end of the run, not no_authorization",
    ),
    [["integration status codex", { body: APPROVED }]],
  ],
  [
    literally("maia integration status codex did not answer"),
    [
      [
        "integration status codex",
        { body: { error: { code: "internal_error" }, ok: false }, status: 70 },
      ],
    ],
  ],
  [
    literally("the record names no planted value"),
    [],
    changed((run) => {
      run.planted = "";
    }),
  ],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  [
    literally(
      "the plan approved a Codex that reports codex-cli 0.0.1 (exit 0)",
    ),
    [],
    before600,
  ],
  [
    literally(
      "the plan approved a Codex that reports codex-cli 0.153.0+<24 digits> (exit 0)",
    ),
    [],
    before610,
  ],
  ...UNBOUNDED.map(echoFailure),
  ...REFUSED.flatMap(refusalFailures),
  ...REFUSED.flatMap(wordsFailures),
  ...hungFailures,
  ...readFailures,
];
