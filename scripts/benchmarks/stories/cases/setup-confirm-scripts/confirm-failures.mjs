import { copied } from "../../verifier-cases.mjs";

import {
  A,
  B,
  changed,
  DIGEST_A,
  DIGEST_B,
  EVENTS_KEY,
  FIRST,
  literally,
  OTHER_DIGEST,
  PIPED,
  resultOf,
  RESUME_REFUSED,
  SECOND,
  world,
  YES,
} from "./fixture.mjs";
import {
  fieldFailures,
  receiptFailures,
  resultFailure,
  runFailure,
} from "./preview-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Result} Result
 * @typedef {import("./fixture.mjs").Outcome} Outcome
 */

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

export {
  commandFailures,
  confirmFailures,
  eventFailures,
  RECEIPT_A,
  sessionFailures,
};
