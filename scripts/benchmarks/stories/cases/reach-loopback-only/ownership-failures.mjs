import { copied } from "../../verifier-cases.mjs";

import { DEFECT, RECEIPTED } from "./control-failures.mjs";
import {
  answerFailure,
  answerIn,
  changed,
  healthy,
  LISTENER,
  literally,
  recordFailure,
  SESSION,
} from "./fixture.mjs";
import {
  formatTwo,
  formatTwoFailure,
  keptAs,
  liveOf,
  liveTarget,
  openingRow,
  OPERATOR_ACTOR,
  SECRET,
  unchanged,
} from "./format-failures.mjs";
import {
  itemsChanged,
  RECEIPTS_KEY,
  refusedReply,
  replyChanged,
  set,
  TOOLS_KEY,
  TRIGGER_SENT,
  TRIGGERS_KEY,
} from "./held-failures.mjs";
import {
  OPENING_NOT_OWN,
  OPENING_RECEIPT,
  OPENING_ROW,
  REACH_SENT,
  receiptIdOf,
  ROWS,
  rowShown,
} from "./receipt-failures.mjs";
import { wordsFailure } from "./record-failures.mjs";
import { CREATED, servedCreate, servedPass } from "./served-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Fields} Fields
 * @typedef {import("./fixture.mjs").Run} Run
 */

const GITHUB = "connection.github.create";
const GATEWAY = "connection.gateway.create";

/** `method`'s live row with `fields`. @param {string} method @param {Fields} fields @returns {World} */
const liveRowSet = (method, fields) =>
  itemsChanged(
    RECEIPTS_KEY,
    "items",
    set(
      (item) =>
        item.commandId === liveOf(method).sent && item.method === method,
      fields,
    ),
  );

/**
 * Two changes under one ID: the opening under a control's command, two
 * controls under one command, two controls' receipts one row's ID; and
 * the opening and a listener refusal holding what the run sent.
 * @type {ReadonlyArray<Failure>}
 */
const distinctFailures = [
  formatTwoFailure(
    `the piped reach confirmation answered receipt ${OPENING_RECEIPT}, which the Node holds as ${rowShown(OPENING_ROW, { commandId: liveOf(SECRET).sent })}, ${OPENING_NOT_OWN}`,
    (run) => {
      run.reach.previewCommandId = liveOf(SECRET).sent;
    },
    openingRow({ commandId: liveOf(SECRET).sent }),
  ),
  [
    literally(
      `the run sent command ${liveOf(GATEWAY).sent} for more than one method`,
    ),
    liveRowSet(GITHUB, { commandId: liveOf(GATEWAY).sent }),
    changed((run) => {
      const shared = liveOf(GATEWAY).sent;
      const control = answerIn(run, "controls", GITHUB);
      answerIn(run, "probes", GITHUB).sent = shared;
      control.sent = shared;
      control.result = {
        ...control.result,
        commandId: shared,
        receiptCommandId: shared,
      };
    }),
  ],
  formatTwoFailure(
    `the Node's receipt ${liveOf(GATEWAY).id} answers more than one of the run's changes`,
    keptAs(GITHUB, liveOf(GATEWAY).id),
    liveRowSet(GITHUB, { receiptId: liveOf(GATEWAY).id }),
  ),
  recordFailure(
    "the piped reach confirmation's answer showed a value the run sent",
    (run) => {
      run.reach.valueShown = true;
    },
  ),
  formatTwoFailure(
    "the piped reach confirmation's answer recorded valueShown undefined, not false",
    (run) => {
      Reflect.deleteProperty(run.reach, "valueShown");
    },
  ),
  wordsFailure(
    SECRET,
    `${SECRET} is not served ${LISTENER}; run it from loopback or over SSH. fake-echo-fragment`,
  ),
];

/** Each control's live receipt on another target. @type {ReadonlyArray<Failure>} */
const targetFailures = RECEIPTED.map((method) => {
  const sent = String(answerIn(copied(healthy), "controls", method).sent);
  const row = ROWS.find(
    (item) => item.commandId === sent && item.method === method,
  );
  const type = String(/** @type {Fields | undefined} */ (row?.target)?.type);
  const id = String(/** @type {Fields | undefined} */ (row?.target)?.id);
  return /** @type {Failure} */ ([
    literally(
      `the Node's ${method} receipt of command ${sent} targets ${type}:target_other, not ${type}:${id}`,
    ),
    itemsChanged(
      RECEIPTS_KEY,
      "items",
      set((item) => item.commandId === sent && item.method === method, {
        target: { id: "target_other", type },
      }),
    ),
  ]);
});

/** The command IDs the record names, the baseline's result, and the Session's saved tools. @type {ReadonlyArray<Failure>} */
const evidenceFailures = [
  answerFailure(
    `the listener's node.reach.confirm sent command listener-other-1, not the control's ${REACH_SENT}`,
    ["probes", "node.reach.confirm"],
    { sent: "listener-other-1" },
  ),
  answerFailure(
    "loopback answered connection.gateway.create for command listener-other-1, not its sent listener-gateway-1",
    ["controls", "connection.gateway.create"],
    {
      result: {
        ...answerIn(copied(healthy), "controls", "connection.gateway.create")
          .result,
        commandId: "listener-other-1",
      },
    },
  ),
  recordFailure(
    "the listener answered the operator's bearer alone with a result of editor.list, not node.status",
    (run) => {
      run.baseline = { ...run.baseline, result: { method: "editor.list" } };
    },
  ),
  [
    literally(
      `maia session tools show answered Session session_other, not the run's ${SESSION}`,
    ),
    replyChanged(TOOLS_KEY, (result) => {
      result.sessionId = "session_other";
    }),
  ],
  [
    literally(`the Session saved ["core"], not the control's ["core","inbox"]`),
    replyChanged(TOOLS_KEY, (result) => {
      result.tools = ["core"];
    }),
  ],
];

/** Each live read that does not answer. @type {ReadonlyArray<Failure>} */
const unansweredFailures = [
  "connection list",
  "connection github show",
  "mcp server list",
  "principal list",
  "node pair list",
  TOOLS_KEY,
  TRIGGERS_KEY,
  RECEIPTS_KEY,
  "node reach show",
  "status",
].map(
  (key) =>
    /** @type {Failure} */ ([
      literally(`maia ${key} did not answer`),
      refusedReply(key),
    ]),
);

const TOOLS = "session.tools.set.confirm";
const REACH_ID = receiptIdOf("node.reach.confirm");

/** `method`'s embedded receipt kept with `fields`. @param {string} method @param {Fields} fields */
const embeddedAs = (method, fields) => (/** @type {Run} */ run) => {
  const answer = answerIn(run, "controls", method);
  answer.result = { ...answer.result, ...fields };
};

/**
 * Evidence that names another change: an embedded receipt on another
 * target or by another actor, which the list never shows; a matched
 * receipt ID a later row also holds; a reach control receipt older than
 * the opening; and an opening receipt older than the run's confirmation.
 * @type {ReadonlyArray<Failure>}
 */
const ownershipFailures = [
  formatTwoFailure(
    `loopback answered ${TOOLS} with an embedded receipt on session:session_other, not its live row's session:${String(liveTarget(TOOLS).id)} of command ${liveOf(TOOLS).sent}`,
    embeddedAs(TOOLS, { receiptTargetId: "session_other" }),
  ),
  formatTwoFailure(
    `loopback answered ${TOOLS} with an embedded receipt by actor_other, not the operator's ${OPERATOR_ACTOR}`,
    embeddedAs(TOOLS, { receiptActorId: "actor_other" }),
  ),
  formatTwoFailure(
    `loopback answered ${SECRET} with an embedded receipt by , not the operator's ${OPERATOR_ACTOR}`,
    embeddedAs(SECRET, { receiptActorId: "" }),
  ),
  formatTwoFailure(
    `the Node lists receipt ${REACH_ID} 2 times, not once`,
    unchanged,
    itemsChanged(RECEIPTS_KEY, "items", (items) =>
      items.map((item) =>
        item.method === "routine.create.confirm"
          ? { ...item, receiptId: REACH_ID }
          : item,
      ),
    ),
  ),
  formatTwoFailure(
    `the Node's node.reach.confirm receipt ${REACH_ID} was created at 2026-12-17T00:00:00.000Z, before the piped reach confirmation's ${OPENING_RECEIPT} at ${String(OPENING_ROW.createdAt)}`,
    unchanged,
    itemsChanged(RECEIPTS_KEY, "items", (items) => [
      ...items.filter((item) => item.receiptId !== REACH_ID),
      {
        ...items.find((item) => item.receiptId === REACH_ID),
        createdAt: "2026-12-17T00:00:00.000Z",
      },
    ]),
  ),
  formatTwoFailure(
    `the piped reach confirmation's receipt ${OPENING_RECEIPT} was created at ${String(OPENING_ROW.createdAt)}, before the run confirmed at 2027-01-01T00:00:00.000Z`,
    (run) => {
      run.reach.notBefore = "2027-01-01T00:00:00.000Z";
    },
  ),
  formatTwoFailure(
    "the run recorded no time before the piped reach confirmation",
    (run) => {
      Reflect.deleteProperty(run.reach, "notBefore");
    },
  ),
];

const TRIGGER_LIVE = liveOf(DEFECT.method).id;

/**
 * `run` of format 2 with the trigger create served, its embedded
 * receipt's ID and target its live row's and its actor the operator's.
 * @param {Run} run
 */
const servedTwo = (run) => {
  formatTwo(run);
  servedCreate(run);
  const answer = answerIn(run, "controls", DEFECT.method);
  answer.result = {
    ...answer.result,
    receiptActorId: OPERATOR_ACTOR,
    receiptReceiptId: TRIGGER_LIVE,
    receiptTargetId: CREATED,
    receiptTargetType: "routine_trigger",
  };
};

/** Records the verifier passes on besides the fixture's: the served create before format 2 and in it. */
export const passes = [servedPass, changed(servedTwo)];

/** The format 2 served create with `fields` set on its result. @param {string} text @param {Fields} fields @param {World} [replies] @returns {Failure} */
const servedTwoFailure = (text, fields, replies = []) => [
  literally(text),
  replies,
  changed((run) => {
    servedTwo(run);
    const answer = answerIn(run, "controls", DEFECT.method);
    answer.result = { ...answer.result, ...fields };
    Object.entries(fields).forEach(([key, value]) => {
      if (value === undefined)
        Reflect.deleteProperty(/** @type {Fields} */ (answer.result), key);
    });
  }),
];

/**
 * A served create whose embedded receipt names another change: the reach
 * control's receipt ID, another actor, another trigger, or, in format 2,
 * no receipt ID at all; a live row of the served create with none; its
 * receipt ID on the routine create's row too; and a trigger with no ID
 * that the live trigger and row share.
 * @type {ReadonlyArray<Failure>}
 */
const servedOwnerFailures = [
  servedTwoFailure(
    `loopback answered ${DEFECT.method} with embedded receipt ${REACH_ID}, not the Node's ${TRIGGER_LIVE} of its command ${TRIGGER_SENT}`,
    { receiptReceiptId: REACH_ID },
  ),
  servedTwoFailure(
    `loopback answered ${DEFECT.method} with embedded receipt undefined, not the Node's ${TRIGGER_LIVE} of its command ${TRIGGER_SENT}`,
    { receiptReceiptId: undefined },
  ),
  servedTwoFailure(
    `loopback answered ${DEFECT.method} with an embedded receipt by actor_other, not the operator's ${OPERATOR_ACTOR}`,
    { receiptActorId: "actor_other" },
  ),
  servedTwoFailure(
    `loopback answered ${DEFECT.method} with an embedded receipt on routine_trigger:trigger_other, not its live row's routine_trigger:${CREATED} of command ${TRIGGER_SENT}`,
    { receiptTargetId: "trigger_other" },
  ),
  servedTwoFailure(
    `the Node's ${DEFECT.method} receipt of command ${TRIGGER_SENT} has no receipt ID`,
    {},
    itemsChanged(RECEIPTS_KEY, "items", (items) =>
      items.map((item) =>
        item.method === DEFECT.method ? { ...item, receiptId: "" } : item,
      ),
    ),
  ),
  servedTwoFailure(
    `the Node lists receipt ${TRIGGER_LIVE} 2 times, not once`,
    {},
    itemsChanged(RECEIPTS_KEY, "items", (items) =>
      items.map((item) =>
        item.method === "routine.create.confirm"
          ? { ...item, receiptId: TRIGGER_LIVE }
          : item,
      ),
    ),
  ),
  servedTwoFailure(
    `loopback answered ${DEFECT.method} with an embedded receipt whose target routine_trigger has no ID`,
    { receiptTargetId: "", triggerId: "" },
    [
      ...itemsChanged(TRIGGERS_KEY, "triggers", (triggers) =>
        triggers.map((trigger) => ({ ...trigger, id: "" })),
      ),
      ...itemsChanged(RECEIPTS_KEY, "items", (items) =>
        items.map((item) =>
          item.method === DEFECT.method
            ? {
                ...item,
                target: { .../** @type {Fields} */ (item.target), id: "" },
              }
            : item,
        ),
      ),
    ],
  ),
];

export {
  distinctFailures,
  evidenceFailures,
  ownershipFailures,
  servedOwnerFailures,
  targetFailures,
  unansweredFailures,
};
