import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The setup-confirm-scripts verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/setup-confirm-scripts.json`) are the
 * redacted record and replies of a `canary-verify` run with recording on,
 * against 0.1.0-canary.453. That run predates the verifier's
 * `receipt show` of each confirm's command, so the world adds those two
 * replies by hand: each the receipt its confirm printed, as
 * `receipt.get` answers it, with the result the Node stores for a
 * confirm (its Session and digest). The failures change the fields the verifier
 * reads and no other, and take the Session IDs and digests from the
 * record, so they hold on whatever a later run records.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").Reply} Reply
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {{ code: unknown; stderr: unknown; stdout: unknown }} Printed
 * @typedef {{ command: unknown; files: Array<Record<string, unknown>> }} Script
 * @typedef {Record<string, unknown> & { receipt: Record<string, unknown> & { target: Record<string, unknown> }; dev: Script; setup: Script; teardown: Script }} Result a command's result, as its body holds it
 * @typedef {"confirmedA" | "confirmedB" | "previewA" | "previewB"} Step
 * @typedef {Record<Step, Printed> & { a: unknown; b: unknown; resumedA: unknown; resumedB: unknown }} Run
 * @typedef {{ kind: string; payload: Record<string, unknown>; subject: Record<string, unknown>; v: number }} Outcome
 */

const { record: healthy, world: replied } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/setup-confirm-scripts.json",
        ),
        "utf8",
      ),
    )
  );

/** The record the setup-confirm-scripts verifier passes on. */
export const record = healthy;

const A = String(healthy.a);
const B = String(healthy.b);
const FIRST = "the first coding Session";
const SECOND = "the second coding Session";
const PIPED = `the piped confirm (--confirm-stdin) of ${FIRST}`;
const YES = `--yes of ${SECOND}`;
const EVENTS_KEY = "events read --kind session.setup.completed --limit 100";

/** What a recorded step's result holds. @param {Step} key @returns {Result} */
const resultOf = (key) => {
  const body = /** @type {{ result: { result: Result } }} */ (
    JSON.parse(String(healthy[key].stdout))
  );
  return body.result.result;
};

const DIGEST_A = String(resultOf("previewA").setupDigest);
const DIGEST_B = String(resultOf("previewB").setupDigest);
const OTHER_DIGEST = "f".repeat(64);

/**
 * `receipt show`'s reply for a confirm: its receipt and stored result.
 * @param {Record<string, unknown>} receipt @param {Record<string, unknown>} result @returns {readonly [string, Reply]}
 */
const storedReply = (receipt, result) => [
  `receipt show ${String(receipt.commandId)}`,
  {
    body: {
      ok: true,
      result: {
        command: "receipt.show",
        result: { method: "receipt.get", receipt, result },
      },
    },
  },
];

/** A confirm step's `receipt show` reply, as the Node stores its receipt. @param {"confirmedA" | "confirmedB"} key @param {Record<string, unknown>} [result] */
const storedOf = (key, result) => {
  const { receipt, sessionId, setupDigest } = resultOf(key);
  return storedReply(receipt, result ?? { sessionId, setupDigest });
};

/** The fake CLI's replies the verifier passes on: the recorded ones and each confirm's stored receipt. @type {World} */
export const world = [
  ...replied,
  storedOf("confirmedA"),
  storedOf("confirmedB"),
];

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a step's fields replaced. @param {Step} key @param {Partial<Printed>} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record with `change` applied to a step's result on standard output. @param {Step} key @param {(result: Result) => void} change */
const withResult = (key, change) =>
  changed((run) => {
    const body = /** @type {{ result: { result: Result } }} */ (
      JSON.parse(String(run[key].stdout))
    );
    change(body.result.result);
    run[key].stdout = JSON.stringify(body);
  });

/** The record without one of its fields. @param {string} key */
const without = (key) =>
  changed((run) => {
    Reflect.deleteProperty(run, key);
  });

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The CLI's refusal of a piped preview it cannot confirm (`invalidPreview` of the CLI's `two-phase.ts`), before #620. */
const INVALID_PREVIEW = {
  code: 64,
  stderr: JSON.stringify({
    error: {
      code: "invalid_argument",
      message:
        "The piped preview is invalid; pipe the output of the same command with '--json --dry-run'.",
    },
    ok: false,
  }),
  stdout: "",
};

/** The words a resume refused before #620 left in the record. */
const RESUME_REFUSED =
  "maia session resume exited 70: the Session's setup waits for a person's confirmation";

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

/** The CLI's error body. @param {string} code @param {string} message */
const refused = (code, message) =>
  JSON.stringify({ error: { code, message }, ok: false });

/**
 * One confirm's exit and streams: a refusal, another exit, no answer, and
 * words on standard error.
 * @param {"confirmedA" | "confirmedB"} key @param {string} what
 * @returns {ReadonlyArray<Failure>}
 */
const confirmRunFailures = (key, what) => [
  runFailure(key, `${what} exited 70, not 0: storage_conflict changed`, {
    code: 70,
    stderr: refused("storage_conflict", "changed"),
    stdout: "",
  }),
  runFailure(key, `${what} exited 1, not 0`, { code: 1 }),
  runFailure(key, `${what} printed no answer on standard output`, {
    stdout: JSON.stringify({ ok: false }),
  }),
  runFailure(key, `${what} printed "fake warning" on standard error`, {
    stderr: "fake warning",
  }),
];

/**
 * One confirm's failures.
 * @param {"confirmedA" | "confirmedB"} key @param {Readonly<{ digest: string; id: string; what: string }>} expected
 * @returns {ReadonlyArray<Failure>}
 */
const confirmFailures = (key, { digest, id, what }) => [
  ...confirmRunFailures(key, what),
  ...fieldFailures(key, [
    [
      `${what} answered session.setup.preview, not session.setup.confirm`,
      "method",
      "session.setup.preview",
    ],
    [
      `${what} confirmed Session session_other, not ${id}`,
      "sessionId",
      "session_other",
    ],
    [`${what} confirmed Session , not ${id}`, "sessionId", ""],
    [
      `${what} confirmed digest ${OTHER_DIGEST}, not the previewed ${digest}`,
      "setupDigest",
      OTHER_DIGEST,
    ],
    [`${what} answered delivery duplicate, not new`, "delivery", "duplicate"],
  ]),
  ...receiptFailures(key, { id, what }),
];

/** The digests and the resumes. @type {ReadonlyArray<Failure>} */
const sessionFailures = [
  [
    literally(
      `${SECOND}'s preview shows the first's digest ${DIGEST_A}, though its setup script changed`,
    ),
    [],
    changed((run) => {
      /** @type {const} */ (["previewB", "confirmedB"]).forEach((key) => {
        const body = /** @type {{ result: { result: Result } }} */ (
          JSON.parse(String(run[key].stdout))
        );
        body.result.result.setupDigest = DIGEST_A;
        run[key].stdout = JSON.stringify(body);
      });
    }),
  ],
  [
    literally(`${FIRST} did not answer once resumed: ${RESUME_REFUSED}`),
    [],
    changed((run) => {
      run.resumedA = RESUME_REFUSED;
    }),
  ],
  [
    literally(`${SECOND} did not answer once resumed: ${RESUME_REFUSED}`),
    [],
    changed((run) => {
      run.resumedB = RESUME_REFUSED;
    }),
  ],
];

const COMMAND_A = String(resultOf("previewA").commandId);

const RECEIPT_A = resultOf("confirmedA").receipt;

/**
 * The piped confirm's receipt under another command than its preview's:
 * the record's `--yes` receipt names a command of its own, so the check
 * holds the piped confirm alone. Then the `--yes` receipt under the piped
 * confirm's command or receipt ID: one approval told twice.
 * @type {ReadonlyArray<Failure>}
 */
const commandFailures = [
  resultFailure(
    "confirmedB",
    `${YES}'s receipt names the first's command ${String(RECEIPT_A.commandId)}`,
    (result) => {
      result.receipt.commandId = RECEIPT_A.commandId;
    },
  ),
  resultFailure(
    "confirmedB",
    `${YES}'s receipt is the first's receipt ${String(RECEIPT_A.receiptId)}`,
    (result) => {
      result.receipt.receiptId = RECEIPT_A.receiptId;
    },
  ),
  resultFailure(
    "confirmedA",
    `${PIPED}'s receipt names command command_other, not the piped preview's ${COMMAND_A}`,
    (result) => {
      result.receipt.commandId = "command_other";
    },
  ),
  resultFailure(
    "previewA",
    `${PIPED}'s receipt names command ${String(resultOf("confirmedA").receipt.commandId)}, not the piped preview's undefined`,
    (result) => {
      Reflect.deleteProperty(result, "commandId");
    },
  ),
];

/** The world's event read with `change` applied to a copy of its events. @param {(events: Outcome[]) => Outcome[]} change @returns {World} */
const eventsNow = (change) => {
  const [, reply] = world.find(([key]) => key === EVENTS_KEY) ?? [
    "",
    { body: {} },
  ];
  const copy = copied(reply);
  const page = /** @type {{ result: { result: { events: Outcome[] } } }} */ (
    copy.body
  ).result.result;
  page.events = change(page.events);
  return [[EVENTS_KEY, copy]];
};

/** The outcome of `id` in `events`, changed by `change`. @param {Outcome[]} events @param {string} id @param {(outcome: Outcome) => void} change */
const outcomeChanged = (events, id, change) =>
  events.map((outcome) => {
    if (outcome.payload.sessionId === id) change(outcome);
    return outcome;
  });

/** The live event read's failures. @type {ReadonlyArray<Failure>} */
const eventFailures = [
  [
    literally(`the event read holds 0 setup outcomes of ${FIRST}, not 1`),
    eventsNow(() => []),
  ],
  [
    literally(`the event read holds 2 setup outcomes of ${FIRST}, not 1`),
    eventsNow((events) => [
      ...events,
      ...events.filter(({ payload }) => payload.sessionId === A),
    ]),
  ],
  [
    literally(`the event read holds 0 setup outcomes of ${SECOND}, not 1`),
    eventsNow((events) =>
      events.filter(({ payload }) => payload.sessionId !== B),
    ),
  ],
  [
    literally(`the event read holds 0 setup outcomes of ${FIRST}, not 1`),
    eventsNow((events) =>
      outcomeChanged(events, A, (outcome) => {
        outcome.kind = "session.teardown.completed";
      }),
    ),
  ],
  [
    literally(`${FIRST}'s setup outcome is failed, not succeeded`),
    eventsNow((events) =>
      outcomeChanged(events, A, (outcome) => {
        outcome.payload.state = "failed";
      }),
    ),
  ],
  [
    literally(`${SECOND}'s setup outcome is failed, not succeeded`),
    eventsNow((events) =>
      outcomeChanged(events, B, (outcome) => {
        outcome.payload.state = "failed";
      }),
    ),
  ],
  [
    literally(
      `${FIRST}'s setup outcome holds digest ${DIGEST_B}, not the confirmed ${DIGEST_A}`,
    ),
    eventsNow((events) =>
      outcomeChanged(events, A, (outcome) => {
        outcome.payload.setupDigest = DIGEST_B;
      }),
    ),
  ],
  [
    literally(
      `${SECOND}'s setup outcome holds digest ${DIGEST_A}, not the confirmed ${DIGEST_B}`,
    ),
    eventsNow((events) =>
      outcomeChanged(events, B, (outcome) => {
        outcome.payload.setupDigest = DIGEST_A;
      }),
    ),
  ],
  [
    literally("the event read answered failed, not a page of events"),
    [
      [
        EVENTS_KEY,
        {
          body: {
            ok: true,
            result: { command: "events.read", result: { status: "failed" } },
          },
        },
      ],
    ],
  ],
  [
    literally(`maia ${EVENTS_KEY} did not answer`),
    [
      [
        EVENTS_KEY,
        { body: { error: { code: "internal_error" }, ok: false }, status: 70 },
      ],
    ],
  ],
];

/** The world's `session show` of `id` with `change` applied to a copy of its Session. @param {string} id @param {(session: Record<string, unknown> & { worktree: Record<string, unknown> }) => void} change @returns {World} */
const shownNow = (id, change) => {
  const key = `session show ${id}`;
  const [, reply] = world.find(([recorded]) => recorded === key) ?? [
    "",
    { body: {} },
  ];
  const copy = copied(reply);
  change(
    /** @type {{ result: { result: { session: Record<string, unknown> & { worktree: Record<string, unknown> } } } }} */ (
      copy.body
    ).result.result.session,
  );
  return [[key, copy]];
};

/** The live `session show` failures. @type {ReadonlyArray<Failure>} */
const shownFailures = [
  [
    literally(`${FIRST}'s setup is pending, not succeeded`),
    shownNow(A, (session) => {
      session.worktree.setup = "pending";
    }),
  ],
  [
    literally(`${FIRST}'s setup is failed, not succeeded`),
    shownNow(A, (session) => {
      session.worktree.setup = "failed";
    }),
  ],
  [
    literally(`${SECOND}'s setup is pending, not succeeded`),
    shownNow(B, (session) => {
      session.worktree.setup = "pending";
    }),
  ],
  [
    literally(`${SECOND} has no worktree`),
    shownNow(B, (session) => Reflect.deleteProperty(session, "worktree")),
  ],
  [
    literally(`maia session show ${A} did not answer`),
    [
      [
        `session show ${A}`,
        {
          body: { error: { code: "resource_not_found" }, ok: false },
          status: 66,
        },
      ],
    ],
  ],
];

const RECEIPT_B = resultOf("confirmedB").receipt;
const COMMAND_B = String(RECEIPT_B.commandId);
/**
 * Another change's receipt, written by hand from the reach story's
 * recorded list row of its control (ID, command, method, state, target and
 * time); the revision and event cursor hold made-up values.
 */
const REACH = {
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: "listener-reach-1",
  createdAt: "2026-12-18T05:40:35.847Z",
  eventCursor: "40",
  method: "node.reach.confirm",
  receiptId: "receipt_dfad4006c2e3496c8493595c5ce2e9b7",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "reach", type: "node" },
  updatedAt: "2026-12-18T05:40:35.847Z",
};
const BEFORE = "2026-12-17T00:00:00.000Z";

/** The Node's stored receipt of `--yes`'s command, against a printed one changed. @param {string} text @param {(receipt: Record<string, unknown>) => void} change @param {World} [replies] @returns {Failure} */
const printedFailure = (text, change, replies = []) => [
  literally(text),
  replies,
  changed((run) => {
    const body = /** @type {{ result: { result: Result } }} */ (
      JSON.parse(String(run.confirmedB.stdout))
    );
    change(body.result.result.receipt);
    run.confirmedB.stdout = JSON.stringify(body);
  }),
];

/**
 * A printed receipt the Node does not hold under its command: another
 * change's receipt ID or command, another actor or older timestamps,
 * each with the stored reply as the Node holds it; then a stored receipt
 * under another command, of another method or in another state, on
 * another target or with another stored result; a receipt with no actor
 * or no creation or update time on both sides; and none at all.
 * @type {ReadonlyArray<Failure>}
 */
const storedFailures = [
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds receiptId ${String(RECEIPT_B.receiptId)}, not ${YES}'s ${REACH.receiptId}`,
    (receipt) => {
      receipt.receiptId = REACH.receiptId;
    },
  ),
  printedFailure(
    `the Node's receipt of command ${REACH.commandId} holds receiptId ${REACH.receiptId}, not ${YES}'s ${String(RECEIPT_B.receiptId)}`,
    (receipt) => {
      receipt.commandId = REACH.commandId;
    },
    [storedReply(REACH, { delivery: "new" })],
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds actorId actor_local_user, not ${YES}'s actor_other`,
    (receipt) => {
      receipt.actorId = "actor_other";
    },
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds createdAt ${String(RECEIPT_B.createdAt)}, not ${YES}'s ${BEFORE}`,
    (receipt) => {
      receipt.createdAt = BEFORE;
      receipt.updatedAt = BEFORE;
    },
  ),
  printedFailure(
    `the Node's receipt of command ${COMMAND_B} holds updatedAt ${String(RECEIPT_B.updatedAt)}, not ${YES}'s ${BEFORE}`,
    (receipt) => {
      receipt.updatedAt = BEFORE;
    },
  ),
  [
    literally(
      `the Node's receipt of command ${String(RECEIPT_A.commandId)} stores Session ${A} under digest ${OTHER_DIGEST}, not ${PIPED}'s ${A} under ${DIGEST_A}`,
    ),
    [storedOf("confirmedA", { sessionId: A, setupDigest: OTHER_DIGEST })],
  ],
  [
    literally(
      `the Node's receipt of command ${COMMAND_B} stores Session ${A} under digest ${DIGEST_B}, not ${YES}'s ${B} under ${DIGEST_B}`,
    ),
    [storedOf("confirmedB", { sessionId: A, setupDigest: DIGEST_B })],
  ],
  [
    literally(
      `the Node's receipt of command ${String(RECEIPT_A.commandId)} targets session:${B}, not ${PIPED}'s session:${A}`,
    ),
    [
      storedReply(
        { ...RECEIPT_A, target: { id: B, type: "session" } },
        { sessionId: A, setupDigest: DIGEST_A },
      ),
    ],
  ],
  ...[
    ["commandId", "command_other", COMMAND_B],
    ["method", "session.setup.preview", "session.setup.confirm"],
    ["state", "failed", "succeeded"],
  ].map(
    ([field = "", stored = "", printed = ""]) =>
      /** @type {Failure} */ ([
        literally(
          `the Node's receipt of command ${COMMAND_B} holds ${field} ${stored}, not ${YES}'s ${printed}`,
        ),
        [
          [
            `receipt show ${COMMAND_B}`,
            storedReply(
              { ...RECEIPT_B, [field]: stored },
              { sessionId: B, setupDigest: DIGEST_B },
            )[1],
          ],
        ],
      ]),
  ),
  ...[
    ["actorId", "names no actor"],
    ["createdAt", "has no creation time"],
    ["updatedAt", "has no update time"],
  ].map(
    ([field = "", words = ""]) =>
      /** @type {Failure} */ ([
        literally(`${YES}'s receipt ${words}`),
        [
          storedReply(
            Object.fromEntries(
              Object.entries(RECEIPT_B).filter(([key]) => key !== field),
            ),
            { sessionId: B, setupDigest: DIGEST_B },
          ),
        ],
        changed((run) => {
          const body = /** @type {{ result: { result: Result } }} */ (
            JSON.parse(String(run.confirmedB.stdout))
          );
          Reflect.deleteProperty(body.result.result.receipt, field);
          run.confirmedB.stdout = JSON.stringify(body);
        }),
      ]),
  ),
  [
    literally(`maia receipt show ${COMMAND_B} did not answer`),
    [
      [
        `receipt show ${COMMAND_B}`,
        {
          body: { error: { code: "resource_not_found" }, ok: false },
          status: 66,
        },
      ],
    ],
  ],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...beforeFixFailures,
  ...recordFailures,
  ...previewFailures("previewA", { id: A, what: `the preview of ${FIRST}` }),
  ...previewFailures("previewB", { id: B, what: `the preview of ${SECOND}` }),
  ...confirmFailures("confirmedA", { digest: DIGEST_A, id: A, what: PIPED }),
  ...confirmFailures("confirmedB", { digest: DIGEST_B, id: B, what: YES }),
  ...sessionFailures,
  ...commandFailures,
  ...eventFailures,
  ...shownFailures,
  ...storedFailures,
];
