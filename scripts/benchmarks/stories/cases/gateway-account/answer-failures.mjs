import {
  literally,
  PLANTED,
  refused,
  REPLAY_KEY,
  without,
  withResult,
  withRun,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Receipt} Receipt
 * @typedef {import("./fixture.mjs").Connection} Connection
 * @typedef {import("./fixture.mjs").Step} Step
 * @typedef {import("./fixture.mjs").Refusal} Refusal
 */

/** What the failures of one refusal's exit and standard output say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const exitFailures = ({ exit, replace, what }) => [
  [
    literally(`${what} exited 1, not ${String(exit)}`),
    [],
    replace({ code: 1 }),
  ],
  [
    literally(`the record holds no standard output of ${what}`),
    [],
    replace({ stdout: undefined }),
  ],
  [
    literally(
      `${what} printed "{}" on standard output, where a refusal prints nothing`,
    ),
    [],
    replace({ stdout: "{}" }),
  ],
];

/** What the failures of one refusal's body, key and run say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const bodyFailures = ({ code, remove, replace, what, words }) => [
  [
    literally(`${what} printed no refusal on standard error (ok is not false)`),
    [],
    replace({ stderr: "refused" }),
  ],
  [
    literally(`${what} refused with internal_error, not ${code}`),
    [],
    replace({ stderr: refused("internal_error", words) }),
  ],
  [
    literally(`${what} refused with "Refused.", which does not say "${words}"`),
    [],
    replace({ stderr: refused(code, "Refused.") }),
  ],
  [literally(`the record holds no run of ${what}`), [], remove()],
];

/** What the failures of one refusal's key check say: either key printed, or no check. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const refusalKeyFailures = ({ code, replace, what, words }) => [
  [
    literally(`${what} printed the key`),
    [],
    replace({ stderr: refused(code, `${words} ${PLANTED}`) }),
  ],
  [
    literally(`${what} printed the key`),
    [],
    replace({ stderr: refused(code, `${words} ${REPLAY_KEY}`) }),
  ],
  [literally(`${what} printed the key`), [], replace({ keyShown: true })],
  [
    literally(`the record holds no key check of ${what}`),
    [],
    replace({ keyShown: undefined }),
  ],
];

/** What the failures of one refusal say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const refusalFailures = (refusal) => [
  ...exitFailures(refusal),
  ...bodyFailures(refusal),
  ...refusalKeyFailures(refusal),
];

/** A key in a success's output. @param {Step} key @param {string} value */
const leaked = (key, value) =>
  withResult(key, (result) => {
    result.note = value;
  });

/** The failures every successful step shares: its exit, its answer, either key, its run. @param {Step} key @param {string} what @returns {ReadonlyArray<Failure>} */
const answerFailures = (key, what) => [
  [literally(`${what} exited 1, not 0`), [], withRun(key, { code: 1 })],
  [
    literally(`${what} printed no answer on standard output (ok is not true)`),
    [],
    withRun(key, { stdout: "" }),
  ],
  [literally(`${what} printed the key`), [], leaked(key, PLANTED)],
  [literally(`${what} printed the key`), [], leaked(key, REPLAY_KEY)],
  [literally(`${what} printed the key`), [], withRun(key, { keyShown: true })],
  [
    literally(`the record holds no key check of ${what}`),
    [],
    withRun(key, { keyShown: undefined }),
  ],
  [literally(`the record holds no run of ${what}`), [], without(key)],
];

/** A step's result whose Connection, and receipt's target when it has one, hold no ID. @param {Step} key */
const withoutConnectionId = (key) =>
  withResult(key, (result) => {
    Reflect.deleteProperty(result.connection, "connectionId");
    if (result.receipt !== undefined)
      Reflect.deleteProperty(result.receipt.target, "id");
  });

/** A step's result with its Connection, and its receipt's target when it has one, given `id`. @param {Step} key @param {unknown} id */
const withConnectionId = (key, id) =>
  withResult(key, (result) => {
    result.connection.connectionId = id;
    if (result.receipt !== undefined) result.receipt.target.id = id;
  });

/**
 * The failures of the ID of the Connection a step answered: missing or
 * empty (in the receipt's target too), or another one.
 * @param {Step} key @param {Readonly<{ id?: string; what: string }>} expected @returns {ReadonlyArray<Failure>}
 */
const connectionIdFailures = (key, { id, what }) => [
  [
    literally(`${what} answered Connection undefined, not ${id ?? "one"}`),
    [],
    withoutConnectionId(key),
  ],
  [
    literally(`${what} answered Connection , not ${id ?? "one"}`),
    [],
    withConnectionId(key, ""),
  ],
  ...(id === undefined
    ? []
    : [
        /** @type {Failure} */ ([
          literally(`${what} answered Connection connection_other, not ${id}`),
          [],
          withConnectionId(key, "connection_other"),
        ]),
      ]),
];

/**
 * The failures of the Connection a step answered: its ID, another name or
 * executor.
 * @param {Step} key @param {Readonly<{ id?: string; name: string; what: string }>} expected @returns {ReadonlyArray<Failure>}
 */
const identityFailures = (key, { id, name, what }) => [
  ...connectionIdFailures(key, { id, what }),
  [
    literally(`${what} answered a Connection named other, not ${name}`),
    [],
    withResult(key, (result) => {
      result.connection.name = "other";
    }),
  ],
  [
    literally(
      `${what} answered a Connection of executor codex-cli, not gateway`,
    ),
    [],
    withResult(key, (result) => {
      result.connection.executor = "codex-cli";
    }),
  ],
];

/** The failures of the command a result and its receipt name. @param {Step} key @param {Readonly<{ commandId: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const receiptIdFailures = (key, { commandId, what }) => [
  [
    literally(`${what} answered command other-command, not ${commandId}`),
    [],
    withResult(key, (result) => {
      result.commandId = "other-command";
    }),
  ],
  [
    literally(`${what} answered command , not ${commandId}`),
    [],
    withResult(key, (result) => {
      result.commandId = "";
      if (result.receipt !== undefined) result.receipt.commandId = "";
    }),
  ],
  [
    literally(
      `the receipt of ${what} names command other-command, not ${commandId}`,
    ),
    [],
    withReceipt(key, (receipt) => {
      receipt.commandId = "other-command";
    }),
  ],
];

/** The record with `change` applied to a step's receipt. @param {Step} key @param {(receipt: Receipt) => void} change */
const withReceipt = (key, change) =>
  withResult(key, (result) => {
    if (result.receipt !== undefined) change(result.receipt);
  });

/** The failures of a receipt's method and target. @param {Step} key @param {Readonly<{ method: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const receiptFieldFailures = (key, { method, what }) => [
  [
    literally(
      `the receipt of ${what} names method connection.create, not ${method}`,
    ),
    [],
    withReceipt(key, (receipt) => {
      receipt.method = "connection.create";
    }),
  ],
  [
    literally(`the receipt of ${what} names another target`),
    [],
    withReceipt(key, (receipt) => {
      receipt.target.type = "session";
    }),
  ],
  [
    literally(`the receipt of ${what} names another target`),
    [],
    withReceipt(key, (receipt) => {
      receipt.target.id = "connection_other";
    }),
  ],
  [
    literally(`the receipt of ${what} names another target`),
    [],
    withReceipt(key, (receipt) => Reflect.deleteProperty(receipt.target, "id")),
  ],
];

/** The failures of the revision a receipt and its result name. @param {Step} key @param {Readonly<{ revision: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const revisionFailures = (key, { revision, what }) => [
  [
    literally(
      `${what} left revision ${revision} with a receipt at 9, not ${revision}`,
    ),
    [],
    withReceipt(key, (receipt) => {
      receipt.aggregateRevision = "9";
    }),
  ],
  [
    literally(
      `${what} left revision 9 with a receipt at ${revision}, not ${revision}`,
    ),
    [],
    withResult(key, (result) => {
      result.connection.revision = "9";
    }),
  ],
];

/** Every failure of a receipt. @param {Step} key @param {Readonly<{ commandId: string; method: string; revision: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const receiptFailures = (key, expected) => [
  [
    literally(`${expected.what} answered with no receipt`),
    [],
    withResult(key, (result) => Reflect.deleteProperty(result, "receipt")),
  ],
  ...receiptIdFailures(key, expected),
  [
    literally(`the receipt of ${expected.what} is failed, not succeeded`),
    [],
    withReceipt(key, (receipt) => {
      receipt.state = "failed";
    }),
  ],
  ...receiptFieldFailures(key, expected),
  ...revisionFailures(key, expected),
];

/** The failures of a creation's delivery and key custody. @param {Step} key @param {Readonly<{ custody: string; delivery: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const deliveryFailures = (key, { custody, delivery, what }) => {
  const otherDelivery = delivery === "new" ? "duplicate" : "new";
  const otherCustody = custody === "stored" ? "kept" : "stored";
  return [
    [
      literally(`${what} answered delivery ${otherDelivery}, not ${delivery}`),
      [],
      withResult(key, (result) => {
        result.delivery = otherDelivery;
      }),
    ],
    [
      literally(`${what} reports key custody ${otherCustody}, not ${custody}`),
      [],
      withResult(key, (result) => {
        result.keyCustody = otherCustody;
      }),
    ],
  ];
};

export {
  answerFailures,
  deliveryFailures,
  identityFailures,
  receiptFailures,
  refusalFailures,
};
