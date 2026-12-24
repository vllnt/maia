import {
  A,
  B,
  changed,
  EVENTS_KEY,
  FIRST,
  INVALID_PREVIEW,
  literally,
  PIPED,
  RESUME_REFUSED,
  SECOND,
  without,
  withResult,
  withRun,
  YES,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Printed} Printed
 * @typedef {import("./fixture.mjs").Script} Script
 * @typedef {import("./fixture.mjs").Result} Result
 * @typedef {import("./fixture.mjs").Step} Step
 */

/** Each record field the verifier reads, missing. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [literally(`the record names no first coding Session`), [], without("a")],
  [
    literally(`the record names no first coding Session`),
    [],
    changed((run) => {
      run.a = "";
    }),
  ],
  [literally(`the record names no second coding Session`), [], without("b")],
  [
    literally(`the record names one Session twice: ${A}`),
    [],
    changed((run) => {
      run.b = run.a;
    }),
  ],
  ...[
    ["previewA", `${FIRST}'s preview`],
    ["confirmedA", `${FIRST}'s confirm`],
    ["previewB", `${SECOND}'s preview`],
    ["confirmedB", `${SECOND}'s confirm`],
  ].map(
    ([key = "", what = ""]) =>
      /** @type {Failure} */ ([
        literally(`the record holds no run of ${what}`),
        [],
        without(key),
      ]),
  ),
  [
    literally(`the record holds no resume of ${FIRST}`),
    [],
    without("resumedA"),
  ],
  [
    literally(`the record holds no resume of ${SECOND}`),
    [],
    without("resumedB"),
  ],
];

/** The world where no setup ran: no outcome, each setup pending. @type {World} */
const notSetUp = [
  [
    EVENTS_KEY,
    {
      body: {
        ok: true,
        result: {
          command: "events.read",
          result: { events: [], method: "events.read", status: "ok" },
        },
      },
    },
  ],
  ...[A, B].map(
    (id) =>
      /** @type {const} */ ([
        `session show ${id}`,
        {
          body: {
            ok: true,
            result: {
              command: "session.show",
              result: { session: { id, worktree: { setup: "pending" } } },
            },
          },
        },
      ]),
  ),
];

/** A run before #620: each confirm refused as an invalid preview, each resume refused, no setup ran. @type {ReadonlyArray<Failure>} */
const beforeFixFailures = [
  [
    literally(
      `${PIPED} exited 64, not 0: invalid_argument The piped preview is invalid`,
    ),
    notSetUp,
    changed((run) => {
      run.confirmedA = INVALID_PREVIEW;
      run.confirmedB = INVALID_PREVIEW;
      run.resumedA = RESUME_REFUSED;
      run.resumedB = RESUME_REFUSED;
    }),
  ],
  [
    literally(
      `${YES} exited 64, not 0: invalid_argument The piped preview is invalid`,
    ),
    notSetUp,
    changed((run) => {
      run.confirmedB = INVALID_PREVIEW;
      run.resumedB = RESUME_REFUSED;
    }),
  ],
];

/** A failure of a step's printed fields. @param {Step} key @param {string} text @param {Partial<Printed>} fields @returns {Failure} */
const runFailure = (key, text, fields) => [
  literally(text),
  [],
  withRun(key, fields),
];

/** A failure of a step's result. @param {Step} key @param {string} text @param {(result: Result) => void} change @returns {Failure} */
const resultFailure = (key, text, change) => [
  literally(text),
  [],
  withResult(key, change),
];

/**
 * Failures that each set one field of a step's result, or of its receipt
 * when `receipt` is true; `undefined` removes the field.
 * @param {Step} key @param {ReadonlyArray<readonly [string, string, unknown]>} rows @param {boolean} [receipt]
 * @returns {ReadonlyArray<Failure>}
 */
const fieldFailures = (key, rows, receipt = false) =>
  rows.map(([text, field, value]) =>
    resultFailure(key, text, (result) => {
      (receipt ? result.receipt : result)[field] = value;
    }),
  );

/**
 * Each script of one preview: missing, a command naming another file, and
 * no digest of its file.
 * @param {"previewA" | "previewB"} key @param {string} what
 * @returns {ReadonlyArray<Failure>}
 */
const scriptFailures = (key, what) =>
  /** @type {const} */ (["setup", "dev", "teardown"]).flatMap((name) => {
    const path = `scripts/${name}.sh`;
    const noCommand = `${what} shows no ${name} command naming ${path}`;
    const noDigest = `${what} lists no digest of ${path} for its ${name} command`;
    const healthyScript = { command: ["/bin/sh", path], files: [] };
    /** @param {Partial<Script>} fields */
    const script = (fields) => ({ ...healthyScript, ...fields });
    return fieldFailures(key, [
      [noCommand, name, undefined],
      [noCommand, name, script({ command: ["/bin/sh", "scripts/other.sh"] })],
      [noDigest, name, script({ files: [] })],
      [noDigest, name, script({ files: [{ path, sha256: "not-a-digest" }] })],
    ]);
  });

/**
 * One preview's failures.
 * @param {"previewA" | "previewB"} key @param {Readonly<{ id: string; what: string }>} expected
 * @returns {ReadonlyArray<Failure>}
 */
const previewFailures = (key, { id, what }) => [
  runFailure(key, `${what} exited 1, not 0`, { code: 1 }),
  runFailure(key, `${what} printed no answer on standard output`, {
    stdout: "",
  }),
  ...fieldFailures(key, [
    [
      `${what} answered session.setup.confirm of ${id}, not session.setup.preview of ${id}`,
      "method",
      "session.setup.confirm",
    ],
    [
      `${what} answered session.setup.preview of session_other, not session.setup.preview of ${id}`,
      "sessionId",
      "session_other",
    ],
    [`${what} shows the setup approved (true)`, "approved", true],
    [`${what} shows no setup digest: undefined`, "setupDigest", undefined],
    [`${what} shows no setup digest: SHA`, "setupDigest", "SHA"],
  ]),
  ...scriptFailures(key, what),
];

/**
 * One confirm's receipt failures.
 * @param {"confirmedA" | "confirmedB"} key @param {Readonly<{ id: string; what: string }>} expected
 * @returns {ReadonlyArray<Failure>}
 */
const receiptFailures = (key, { id, what }) => [
  ...fieldFailures(key, [
    [`${what} answered with no receipt`, "receipt", undefined],
  ]),
  ...fieldFailures(
    key,
    [
      [`${what}'s receipt is failed, not succeeded`, "state", "failed"],
      [
        `${what}'s receipt names session.setup.preview, not session.setup.confirm`,
        "method",
        "session.setup.preview",
      ],
      [
        `${what}'s receipt targets session:session_other, not session:${id}`,
        "target",
        { id: "session_other", type: "session" },
      ],
      [
        `${what}'s receipt targets workspace:${id}, not session:${id}`,
        "target",
        { id, type: "workspace" },
      ],
      [`${what}'s receipt names no command`, "commandId", undefined],
      [`${what}'s receipt has no receipt ID`, "receiptId", undefined],
    ],
    true,
  ),
];

export {
  beforeFixFailures,
  fieldFailures,
  previewFailures,
  receiptFailures,
  recordFailures,
  resultFailure,
  runFailure,
};
