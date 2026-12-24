import { copied } from "../../verifier-cases.mjs";

import { RECEIPTED } from "./control-failures.mjs";
import {
  answerFailure,
  answerIn,
  BIND,
  CONTROL_BIND,
  healthy,
  literally,
  recordFailure,
  world,
} from "./fixture.mjs";
import {
  extraReceipt,
  itemsChanged,
  RECEIPTS_KEY,
  set,
} from "./held-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Fields} Fields
 */

/** The receipts: one more, or the control's command under another, for each receipted method. @type {ReadonlyArray<Failure>} */
const receiptFailures = RECEIPTED.flatMap((method) => {
  const sent = String(answerIn(copied(healthy), "controls", method).sent);
  const count = method === "node.reach.confirm" ? 2 : 1;
  return /** @type {ReadonlyArray<Failure>} */ ([
    [
      literally(
        `the Node holds ${String(count + 1)} ${method} receipt(s), not the run's ${String(count)}`,
      ),
      itemsChanged(RECEIPTS_KEY, "items", (items) => [
        ...items,
        extraReceipt(items, method),
      ]),
    ],
    [
      literally(
        `the Node holds no succeeded ${method} receipt of the control's command ${sent}`,
      ),
      itemsChanged(
        RECEIPTS_KEY,
        "items",
        set((item) => item.commandId === sent, {
          commandId: "listener-other-1",
        }),
      ),
    ],
  ]);
});

/** The receipt a control answered with, by its ID. @param {string} method */
const receiptIdOf = (method) =>
  String(answerIn(copied(healthy), "controls", method).result?.receiptId);
const OPENING_RECEIPT = String(healthy.reach.result?.receiptId);
const REACH_SENT = String(
  answerIn(copied(healthy), "controls", "node.reach.confirm").sent,
);

/** The recorded receipt rows. */
const ROWS = (() => {
  const [, reply] = world.find(([key]) => key === RECEIPTS_KEY) ?? [];
  const { items } = /** @type {{ result: { items: Fields[] } }} */ (
    /** @type {{ body: unknown }} */ (reply).body
  ).result;
  return items;
})();

/** The recorded receipt row with `id`. @param {string} id @returns {Fields} */
const rowOf = (id) => {
  const found = ROWS.find((item) => item.receiptId === id);
  if (found === undefined) throw new Error(`no receipt ${id}`);
  return found;
};

/** A row as the verifier names it. @param {Fields} row @param {Fields} [change] */
const rowShown = (row, change = {}) => {
  const shown = { ...row, ...change };
  return `the ${String(shown.method)} ${String(shown.state)} receipt of command ${String(shown.commandId)}`;
};

/**
 * An ID-bearing control answering with another live receipt's ID: each
 * one a succeeded receipt, but of another operation or command.
 * @type {ReadonlyArray<Failure>}
 */
const receiptIdFailures = /** @type {const} */ ([
  ["node.pairing.confirm", receiptIdOf("node.principal.confirm")],
  ["node.principal.confirm", receiptIdOf("node.pairing.confirm")],
  ["node.reach.confirm", OPENING_RECEIPT],
]).map(([method, id]) => {
  const { result = {}, sent } = answerIn(copied(healthy), "controls", method);
  return answerFailure(
    `loopback answered ${method} with receipt ${id}, which the Node holds as ${rowShown(rowOf(id))}, not a succeeded ${method} receipt of its command ${String(sent)}`,
    ["controls", method],
    { result: { ...result, receiptId: id } },
  );
});

/** A control in another method's receipt shape. @type {ReadonlyArray<Failure>} */
const shapeFailures = [
  answerFailure(
    "loopback answered node.pairing.confirm with delivery new, replayed undefined, not a new change",
    ["controls", "node.pairing.confirm"],
    {
      result: {
        ...answerIn(copied(healthy), "controls", "node.pairing.confirm").result,
        delivery: "new",
        replayed: undefined,
      },
    },
  ),
  answerFailure(
    "loopback answered secret.set.confirm with no succeeded receipt of its command listener-secret-1",
    ["controls", "secret.set.confirm"],
    {
      result: {
        ...answerIn(copied(healthy), "controls", "secret.set.confirm").result,
        receiptId: receiptIdOf("node.pairing.confirm"),
      },
    },
  ),
];

/** The piped reach confirmation's answer, changed. @param {string} text @param {Fields} fields @returns {Failure} */
const openingFailure = (text, fields) =>
  recordFailure(text, (run) => {
    run.reach.result = { ...run.reach.result, ...fields };
  });

const OPENING_ROW = rowOf(OPENING_RECEIPT);
const OPENING_NOT_OWN =
  "not a succeeded node.reach.confirm receipt of its own command";

/** The opening's own receipt and answer: each one field off. @type {ReadonlyArray<Failure>} */
const openingReceiptFailures = [
  openingFailure(
    `the piped reach confirmation answered receipt ${receiptIdOf("node.reach.confirm")}, which the Node holds as ${rowShown(rowOf(receiptIdOf("node.reach.confirm")))}, ${OPENING_NOT_OWN}`,
    { receiptId: receiptIdOf("node.reach.confirm") },
  ),
  openingFailure(
    `the piped reach confirmation applied ${CONTROL_BIND}, not the confirmed bind ${BIND}`,
    {
      bind: {
        address: CONTROL_BIND.split(":")[0],
        port: Number(CONTROL_BIND.split(":")[1]),
      },
    },
  ),
  openingFailure(
    `the piped reach confirmation answered replayed true with receipt ${OPENING_RECEIPT}, not a fresh change under a receipt`,
    { replayed: true },
  ),
  openingFailure(
    "the piped reach confirmation answered node.reach.preview, not node.reach.confirm",
    { method: "node.reach.preview" },
  ),
  [
    literally(
      `the piped reach confirmation answered receipt ${OPENING_RECEIPT}, which the Node holds as ${rowShown(OPENING_ROW, { state: "failed" })}, ${OPENING_NOT_OWN}`,
    ),
    itemsChanged(
      RECEIPTS_KEY,
      "items",
      set((item) => item.receiptId === OPENING_RECEIPT, { state: "failed" }),
    ),
  ],
  [
    literally(
      `the piped reach confirmation answered receipt ${OPENING_RECEIPT}, which the Node holds as ${rowShown(OPENING_ROW, { commandId: REACH_SENT })}, ${OPENING_NOT_OWN}`,
    ),
    itemsChanged(
      RECEIPTS_KEY,
      "items",
      set((item) => item.receiptId === OPENING_RECEIPT, {
        commandId: REACH_SENT,
      }),
    ),
  ],
  [
    literally(
      `the piped reach confirmation's receipt targets node:reach_other, not node:reach`,
    ),
    itemsChanged(
      RECEIPTS_KEY,
      "items",
      set((item) => item.receiptId === OPENING_RECEIPT, {
        target: { id: "reach_other", type: "node" },
      }),
    ),
  ],
];

export {
  OPENING_NOT_OWN,
  OPENING_RECEIPT,
  OPENING_ROW,
  openingReceiptFailures,
  REACH_SENT,
  receiptFailures,
  receiptIdFailures,
  receiptIdOf,
  rowOf,
  ROWS,
  rowShown,
  shapeFailures,
};
