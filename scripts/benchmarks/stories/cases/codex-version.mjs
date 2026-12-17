import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The codex-version verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/codex-version.json`) are what a
 * `canary-verify` run of `codex-version` with recording on took from
 * 0.1.0-canary.441, the first canary with #610, redacted as the recorder
 * redacts. The failures change the fields the verifier reads and no other,
 * so they hold on whatever a later run records.
 *
 * `before600` is the run through a Node from before #600, which planned
 * every Codex without reading its version; `before610` the run through a
 * Node with #600 and without #610, which read a version past the bound
 * (`isBoundedVersion`) as one from 0.153.0 up and planned it, and planned a
 * Codex whose file changed while `--version` ran; `withoutRecheck` the run
 * through a Node with the bound and without the recheck of the file.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, stderr, stdout }`, and the hung Codex's `elapsedMs` and `hung`
 * @typedef {{ bare: Printed; control: Printed; core: Printed; digits: Printed; long: Printed; old: Printed; planted: string; silent: Printed; swapped: Printed; unapproved: Printed }} Run
 * @typedef {"bare" | "control" | "core" | "digits" | "long" | "old" | "silent" | "swapped" | "unapproved"} Key
 * @typedef {Readonly<{ code: string; echoed?: string; exit: number; key: Key; what: string; words: string }>} Refusal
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
const INVALID = { code: "configuration_invalid", exit: 70 };

/** Each Codex past the bound: its run, how a failure names it and the part past the bound. @type {ReadonlyArray<readonly ["core" | "digits" | "long", string, string]>} */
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

/** Each refused Codex: its run, how a failure names it, its code, exit and words, and what it printed as its version. @type {ReadonlyArray<Refusal>} */
const REFUSED = [
  {
    ...INVALID,
    echoed: "0.0.1",
    key: "old",
    what: "a Codex that reports codex-cli 0.0.1",
    words: "older than 0.153.0",
  },
  { ...INVALID, key: "silent", what: SILENT, words: NO_VERSION },
  {
    ...INVALID,
    echoed: "0.200.0",
    key: "bare",
    what: "a Codex whose --version prints a bare 0.200.0 after an update notice",
    words: NO_VERSION,
  },
  ...UNBOUNDED.map(([key, what, part]) => ({
    ...INVALID,
    echoed: part,
    key,
    what,
    words: NO_VERSION,
  })),
  {
    code: "resource_not_found",
    echoed: "0.170.0",
    exit: 66,
    key: "swapped",
    what: "a Codex whose --version rewrites its own file",
    words: "Codex integration target is unavailable",
  },
];

/** The run through a Node from before #600: each Codex planned, none refused, none run for its version. */
const before600 = changed((run) => {
  REFUSED.forEach(({ key }) => {
    run[key] = { ...run[key], code: 0, stderr: "", stdout: PLANNED };
  });
  run.silent = { ...run.silent, elapsedMs: 900, hung: "never started" };
});

/** The run through a Node with #600 and without #610: each Codex past the bound, and the one whose file changed, planned. */
const before610 = changed((run) => {
  /** @type {ReadonlyArray<Key>} */ ([
    ...UNBOUNDED.map(([key]) => key),
    "swapped",
  ]).forEach((key) => {
    run[key] = { ...run[key], code: 0, stderr: "", stdout: PLANNED };
  });
});

/** The run through a Node with the bound and without the recheck of the Codex file: the one whose file changed planned. */
const withoutRecheck = withRun("swapped", {
  code: 0,
  stderr: "",
  stdout: PLANNED,
});

/** What the failures of one refused Codex's exit and refusal say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const refusalFailures = ({ code, exit, key, what, words }) => [
  [
    literally(`the plan approved ${what} (exit 0), not refused with ${code}`),
    [],
    withRun(key, { code: 0, stderr: "", stdout: PLANNED }),
  ],
  [
    literally(`the plan of ${what} exited 1, not ${String(exit)}`),
    [],
    withRun(key, { code: 1 }),
  ],
  [
    literally(`the plan of ${what} printed no refusal`),
    [],
    withRun(key, { stderr: PLANNED }),
  ],
  [
    literally(`the plan of ${what} refused with internal_error, not ${code}`),
    [],
    withRun(key, { stderr: refused("internal_error", words) }),
  ],
];

/** What the failures of one refused Codex's standard output say: none recorded, or something printed there. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const outputFailures = ({ echoed, key, what }) => [
  [
    literally(`the record holds no standard output of the plan of ${what}`),
    [],
    changed((run) => {
      Reflect.deleteProperty(run[key], "stdout");
    }),
  ],
  [
    literally(
      `the plan of ${what} printed "${PLANTED}\\n" on standard output, where a refusal prints nothing`,
    ),
    [],
    withRun(key, { stdout: `${PLANTED}\n` }),
  ],
  ...(echoed === undefined
    ? []
    : [
        /** @type {Failure} */ ([
          literally(
            `the plan of ${what} printed "codex-cli ${echoed}\\n" on standard output, where a refusal prints nothing`,
          ),
          [],
          withRun(key, { stdout: `codex-cli ${echoed}\n` }),
        ]),
      ]),
];

/** What the failure of a refusal that prints the stand-in's version says. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const echoFailures = ({ code, echoed, key, what, words }) =>
  echoed === undefined
    ? []
    : [
        [
          literally(
            `the plan of ${what} printed ${echoed}, which the stand-in printed as its version`,
          ),
          [],
          withRun(key, {
            stderr: refused(code, `${words} (it printed ${echoed})`),
          }),
        ],
      ];

/** What the failures of one refused Codex's words, error output and record say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const wordsFailures = (refusal) => {
  const { code, key, what, words } = refusal;
  return [
    [
      literally(
        `the plan of ${what} refused with "Codex failed", which does not say "${words}"`,
      ),
      [],
      withRun(key, { stderr: refused(code, "Codex failed") }),
    ],
    [
      literally(`the plan of ${what} printed the value the stand-in planted`),
      [],
      withRun(key, { stderr: refused(code, `${words}: ${PLANTED}`) }),
    ],
    ...echoFailures(refusal),
    [
      literally(`the record holds no run of the plan of ${what}`),
      [],
      without(key),
    ],
  ];
};

const NO_TIME = `the record holds no positive number of milliseconds for the plan of ${SILENT}`;

/** The changes to the hung Codex's record: how long the plan took, and what became of it. @type {ReadonlyArray<Failure>} */
const hungFailures = [
  [
    literally(
      `the plan of ${SILENT} took 10000 ms to refuse, over the 10000 ms`,
    ),
    [],
    withRun("silent", { elapsedMs: 10_000 }),
  ],
  [literally(NO_TIME), [], withRun("silent", { elapsedMs: "3500" })],
  [literally(NO_TIME), [], withRun("silent", { elapsedMs: 0 })],
  [literally(NO_TIME), [], withRun("silent", { elapsedMs: -1 })],
  [
    literally(NO_TIME),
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
  [
    literally(
      "the plan approved a Codex whose --version rewrites its own file (exit 0), not refused with resource_not_found",
    ),
    [],
    withoutRecheck,
  ],
  ...REFUSED.flatMap(refusalFailures),
  ...REFUSED.flatMap(outputFailures),
  ...REFUSED.flatMap(wordsFailures),
  ...hungFailures,
  ...readFailures,
];
