import { copied } from "../../verifier-cases.mjs";

import {
  answerFailure,
  answerIn,
  changed,
  healthy,
  literally,
  recordFailure,
} from "./fixture.mjs";
import { itemsChanged, RECEIPTS_KEY } from "./held-failures.mjs";
import {
  OPENING_NOT_OWN,
  OPENING_RECEIPT,
  OPENING_ROW,
  rowOf,
  ROWS,
  rowShown,
} from "./receipt-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Fields} Fields
 * @typedef {import("./fixture.mjs").Run} Run
 */

/** Returns `run` unchanged. @param {Run} run */
const unchanged = (run) => run;

/** The controls whose answer embeds their receipt. */
const EMBEDDED = [
  "connection.gateway.create",
  "connection.github.create",
  "mcp.servers.change.confirm",
  "secret.set.confirm",
  "session.tools.set.confirm",
];

/** A control's command and the live receipt row of it. @param {string} method */
const liveOf = (method) => {
  const sent = String(answerIn(copied(healthy), "controls", method).sent);
  const row = ROWS.find(
    (item) => item.commandId === sent && item.method === method,
  );
  return { id: String(row?.receiptId), sent };
};

/** The operator's actor, which every embedded receipt names. */
const OPERATOR_ACTOR = "actor_local_user";

/** A control's live receipt row's target. @param {string} method @returns {Fields} */
const liveTarget = (method) =>
  /** @type {Fields} */ (rowOf(liveOf(method).id).target);

/**
 * `run` as a run of the runner's record format 2 writes it: the format,
 * the opening's preview command (the one its receipt names) and the time
 * before it (the opening receipt's own, the latest a run can take), and
 * each embedded receipt's ID and target (its live row's) and actor (the
 * operator's).
 * @param {Run} run
 */
const formatTwo = (run) => {
  run.format = 2;
  run.reach.previewCommandId = OPENING_ROW.commandId;
  run.reach.notBefore = OPENING_ROW.createdAt;
  run.reach.valueShown = false;
  EMBEDDED.forEach((method) => {
    const answer = answerIn(run, "controls", method);
    answer.result = {
      ...answer.result,
      receiptActorId: OPERATOR_ACTOR,
      receiptReceiptId: liveOf(method).id,
      receiptTargetId: liveTarget(method).id,
      receiptTargetType: liveTarget(method).type,
    };
  });
};

/** A format 2 record with `change` applied, failing for `text`. @param {string} text @param {(run: Run) => void} change @param {World} [replies] @returns {Failure} */
const formatTwoFailure = (text, change, replies = []) => [
  literally(text),
  replies,
  changed((run) => {
    formatTwo(run);
    change(run);
  }),
];

/** The verifier's words for an embedded receipt ID other than its live row's. @param {string} method @param {unknown} kept @param {string} [live] */
const embeddedWords = (method, kept, live = liveOf(method).id) =>
  `loopback answered ${method} with embedded receipt ${String(kept)}, not the Node's ${live} of its command ${liveOf(method).sent}`;

/** Sets the embedded receipt ID `method`'s control kept. @param {string} method @param {unknown} kept */
const keptAs = (method, kept) => (/** @type {Run} */ run) => {
  const answer = answerIn(run, "controls", method);
  answer.result = { ...answer.result, receiptReceiptId: kept };
};

/** Drops the embedded receipt ID `method`'s control kept. @param {string} method */
const keptDropped = (method) => (/** @type {Run} */ run) => {
  const answer = answerIn(run, "controls", method);
  const result = { ...answer.result };
  Reflect.deleteProperty(result, "receiptReceiptId");
  answer.result = result;
};

/** The words for an opening receipt whose command is not its preview's. @param {unknown} row @param {unknown} preview */
const previewWords = (row, preview) =>
  `the piped reach confirmation's receipt names command ${String(row)}, not its preview's ${String(preview)}`;

const OPENING_COMMAND = String(OPENING_ROW.commandId);
const SECRET = "secret.set.confirm";

/**
 * The record's format and format 2's fields: an unknown format; under
 * format 2 a preview command or an embedded receipt ID missing or empty;
 * in the fixture's record, one present and empty or wrong.
 * @type {ReadonlyArray<Failure>}
 */
const formatFailures = [
  ...[1, 3, "2", ""].map((format) =>
    recordFailure(
      `the run's record is format ${JSON.stringify(format)}, which this verifier does not read: a run records format 2`,
      (run) => {
        run.format = format;
      },
    ),
  ),
  ...[undefined, ""].map((preview) =>
    formatTwoFailure(previewWords(OPENING_COMMAND, preview), (run) => {
      run.reach.previewCommandId = preview;
      if (preview === undefined)
        Reflect.deleteProperty(run.reach, "previewCommandId");
    }),
  ),
  ...EMBEDDED.flatMap((method) => [
    formatTwoFailure(embeddedWords(method, "undefined"), keptDropped(method)),
    formatTwoFailure(embeddedWords(method, ""), keptAs(method, "")),
  ]),
  recordFailure(previewWords(OPENING_COMMAND, ""), (run) => {
    run.reach.previewCommandId = "";
  }),
  recordFailure(previewWords(OPENING_COMMAND, "command_other"), (run) => {
    run.reach.previewCommandId = "command_other";
  }),
  recordFailure(embeddedWords(SECRET, ""), keptAs(SECRET, "")),
  ...EMBEDDED.map((method) =>
    recordFailure(
      embeddedWords(method, "receipt_other"),
      keptAs(method, "receipt_other"),
    ),
  ),
];

/** The opening's live row with `fields`, or without `commandId`. @param {Fields} fields @returns {World} */
const openingRow = (fields) =>
  itemsChanged(RECEIPTS_KEY, "items", (items) =>
    items.map((item) => {
      if (item.receiptId !== OPENING_RECEIPT) return item;
      const row = { ...item, ...fields };
      if (fields.commandId === undefined)
        Reflect.deleteProperty(row, "commandId");
      return row;
    }),
  );

/** `method`'s live row with `fields`, or without `receiptId`. @param {string} method @param {Fields} fields @returns {World} */
const embeddedRow = (method, fields) =>
  itemsChanged(RECEIPTS_KEY, "items", (items) =>
    items.map((item) => {
      if (item.receiptId !== liveOf(method).id) return item;
      const row = { ...item, ...fields };
      if (fields.receiptId === undefined)
        Reflect.deleteProperty(row, "receiptId");
      return row;
    }),
  );

/** The live receipt rows the verifier matches the IDs to: a command or a receipt ID missing, empty or another. @type {ReadonlyArray<Failure>} */
const liveIdFailures = [
  ...[undefined, ""].map(
    (command) =>
      /** @type {Failure} */ ([
        literally(
          `the piped reach confirmation answered receipt ${OPENING_RECEIPT}, which the Node holds as ${rowShown(OPENING_ROW, { commandId: command })}, ${OPENING_NOT_OWN}`,
        ),
        openingRow({ commandId: command }),
      ]),
  ),
  formatTwoFailure(
    previewWords("command_other", OPENING_COMMAND),
    unchanged,
    openingRow({ commandId: "command_other" }),
  ),
  ...["connection.gateway.create", SECRET].flatMap((method) =>
    [undefined, ""].map(
      (id) =>
        /** @type {Failure} */ ([
          literally(
            `the Node's ${method} receipt of command ${liveOf(method).sent} has no receipt ID`,
          ),
          embeddedRow(method, { receiptId: id }),
        ]),
    ),
  ),
  formatTwoFailure(
    embeddedWords(SECRET, liveOf(SECRET).id, "receipt_other"),
    unchanged,
    embeddedRow(SECRET, { receiptId: "receipt_other" }),
  ),
];

/** The secret write's answer with `fields` over its result. @param {Fields} fields */
const secretAnswer = (fields) => ({
  result: {
    ...answerIn(copied(healthy), "controls", SECRET).result,
    ...fields,
  },
});

/**
 * An embedded receipt replayed, of another method or failed, and a request
 * that sent no command though it carries one, on both sides.
 * @type {ReadonlyArray<Failure>}
 */
const embeddedFailures = [
  answerFailure(
    `loopback answered ${SECRET} with delivery new, replayed true, not a new change`,
    ["controls", SECRET],
    secretAnswer({ replayed: true }),
  ),
  ...[{ receiptMethod: "secret.set.preview" }, { receiptState: "failed" }].map(
    (fields) =>
      answerFailure(
        `loopback answered ${SECRET} with no succeeded receipt of its command listener-secret-1`,
        ["controls", SECRET],
        secretAnswer(fields),
      ),
  ),
  ...["editor.open", "secret.set.preview"].map((method) =>
    recordFailure(`the run recorded no command ID for ${method}`, (run) => {
      Reflect.deleteProperty(answerIn(run, "probes", method), "sent");
      Reflect.deleteProperty(answerIn(run, "controls", method), "sent");
    }),
  ),
];

export {
  embeddedFailures,
  formatFailures,
  formatTwo,
  formatTwoFailure,
  keptAs,
  liveIdFailures,
  liveOf,
  liveTarget,
  openingRow,
  OPERATOR_ACTOR,
  SECRET,
  unchanged,
};
