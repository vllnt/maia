import {
  APPROVED,
  changed,
  literally,
  NO_VERSION,
  ORIGINAL,
  PLANNED,
  PLANTED,
  REFUSED,
  refused,
  SILENT,
  UNBOUNDED,
  without,
  withRun,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Key} Key
 * @typedef {import("./fixture.mjs").Refusal} Refusal
 */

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

export {
  before600,
  before610,
  hungFailures,
  outputFailures,
  readFailures,
  refusalFailures,
  withoutRecheck,
  wordsFailures,
};
