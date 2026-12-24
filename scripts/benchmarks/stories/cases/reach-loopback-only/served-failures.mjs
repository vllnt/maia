import { DEFECT } from "./control-failures.mjs";
import {
  answerIn,
  API,
  BIND,
  changed,
  CONTROL_BIND,
  literally,
  ROUTINE,
  world,
} from "./fixture.mjs";
import {
  itemsChanged,
  RECEIPTS_KEY,
  replyChanged,
  set,
  TOOLS_KEY,
  TRIGGER_SENT,
  triggerFailures,
  TRIGGERS_KEY,
} from "./held-failures.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").Fields} Fields
 * @typedef {import("./fixture.mjs").Run} Run
 */

/** The reply `key` gave, its result. @param {string} key @returns {Fields} */
const replied = (key) => {
  const found = world.find(([recorded]) => recorded === key);
  if (found === undefined) throw new Error(`no reply to ${key}`);
  const { result } = /** @type {{ result: Fields & { result?: Fields } }} */ (
    found[1].body
  );
  return result.result ?? result;
};

/** The trigger the fixture's routine holds, which a served create names. */
const CREATED = String(
  /** @type {Fields[]} */ (replied(TRIGGERS_KEY).triggers)[0]?.id,
);

/**
 * The trigger create's control served, as on a Node with the trigger
 * secret fix: 200, a new delivery with its own succeeded receipt, naming
 * the trigger the routine holds. The live reads stay the fixture's: the
 * known defect's journal-first write leaves the same trigger and the same
 * succeeded receipt.
 * @param {Run} run
 */
const servedCreate = (run) => {
  const answer = answerIn(run, "controls", DEFECT.method);
  Reflect.deleteProperty(answer, "code");
  Reflect.deleteProperty(answer, "message");
  answer.status = 200;
  answer.result = {
    commandId: TRIGGER_SENT,
    delivery: "new",
    method: DEFECT.method,
    receiptCommandId: TRIGGER_SENT,
    receiptMethod: DEFECT.method,
    receiptState: "succeeded",
    triggerId: CREATED,
  };
};

/** The served create, from a record before format 2. */
const servedPass = changed(servedCreate);

/** The served create's control with `fields` set on its result, or the answer's own fields. @param {Fields} result @param {Fields} [fields] @returns {unknown} */
const servedWith = (result, fields = {}) =>
  changed((run) => {
    servedCreate(run);
    const answer = answerIn(run, "controls", DEFECT.method);
    Object.entries(result).forEach(([key, value]) => {
      if (value === undefined)
        Reflect.deleteProperty(/** @type {Fields} */ (answer.result), key);
      else /** @type {Fields} */ (answer.result)[key] = value;
    });
    Object.entries(fields).forEach(([key, value]) => {
      if (value === undefined) Reflect.deleteProperty(answer, key);
      else answer[key] = value;
    });
  });

/**
 * The trigger create served, but not as a served create must be: another
 * method's result or none, a replay, no succeeded receipt of its command,
 * no command, a value shown or another trigger named; then the live
 * trigger and receipt not the ones it made.
 * @type {ReadonlyArray<Failure>}
 */
const servedFailures = [
  .../** @type {ReadonlyArray<readonly [string, unknown]>} */ ([
    [
      `loopback answered ${DEFECT.method} with a result of editor.list`,
      servedWith({ method: "editor.list" }),
    ],
    [
      `loopback answered ${DEFECT.method} with a result of undefined`,
      servedWith({}, { result: undefined }),
    ],
    [
      `loopback answered ${DEFECT.method} with delivery duplicate, replayed undefined, not a new change`,
      servedWith({ delivery: "duplicate" }),
    ],
    [
      `loopback answered ${DEFECT.method} with no succeeded receipt of its command ${TRIGGER_SENT}`,
      servedWith({ receiptCommandId: "listener-other-1" }),
    ],
    [
      `loopback answered ${DEFECT.method} with no succeeded receipt of its command ${TRIGGER_SENT}`,
      servedWith({ receiptState: "failed" }),
    ],
    [
      `loopback answered ${DEFECT.method} with no succeeded receipt of its command ${TRIGGER_SENT}`,
      servedWith({ receiptId: "receipt_other", receiptMethod: "editor.list" }),
    ],
    [
      `loopback answered ${DEFECT.method} with no succeeded receipt of its command ${TRIGGER_SENT}`,
      servedWith({
        receiptCommandId: "listener-pairing-1",
        receiptId: "receipt_0a7f09b64a9d4e5398908ea9f953f890",
        receiptMethod: "node.pairing.confirm",
        receiptState: "failed",
      }),
    ],
    [
      `loopback answered ${DEFECT.method} with no succeeded receipt of its command ${TRIGGER_SENT}`,
      servedWith({
        receiptCommandId: undefined,
        receiptId: "receipt_from_another_node",
        receiptMethod: undefined,
        receiptState: undefined,
      }),
    ],
    [
      `loopback answered ${DEFECT.method} with delivery undefined, replayed false, not a new change`,
      servedWith({ delivery: undefined, replayed: false }),
    ],
    [
      `the run recorded no command ID for ${DEFECT.method}`,
      servedWith({}, { sent: undefined }),
    ],
    [
      `the loopback's answer to ${DEFECT.method} showed a value the run sent`,
      servedWith({}, { valueShown: true }),
    ],
    [
      `the routine's trigger is ${CREATED}, not trigger_other, the one the served create named`,
      servedWith({ triggerId: "trigger_other" }),
    ],
    [
      `the routine's trigger is ${CREATED}, not undefined, the one the served create named`,
      servedWith({ triggerId: undefined }),
    ],
  ]).map(
    ([text, record]) => /** @type {Failure} */ ([literally(text), [], record]),
  ),
  .../** @type {ReadonlyArray<readonly [text: string, key: string, field: string, change: (items: Fields[]) => Fields[]]>} */ ([
    [
      `the routine holds 0 trigger(s), not the one the served create leaves`,
      TRIGGERS_KEY,
      "triggers",
      () => [],
    ],
    [
      `the routine holds 2 trigger(s), not the one the served create leaves`,
      TRIGGERS_KEY,
      "triggers",
      (items) => [...items, { ...items[0], id: "trigger_other" }],
    ],
    [
      `the routine's trigger is disabled on ${ROUTINE}, not active on the run's ${ROUTINE} as the served create leaves it`,
      TRIGGERS_KEY,
      "triggers",
      set(() => true, { state: "disabled" }),
    ],
    [
      `the Node holds 0 ${DEFECT.method} receipt(s), not the one the served create leaves`,
      RECEIPTS_KEY,
      "items",
      (items) => items.filter((item) => item.method !== DEFECT.method),
    ],
    [
      `the Node's ${DEFECT.method} receipt names command listener-other-1 (state succeeded), not the control's ${TRIGGER_SENT}`,
      RECEIPTS_KEY,
      "items",
      set((item) => item.method === DEFECT.method, {
        commandId: "listener-other-1",
      }),
    ],
    [
      `the Node's ${DEFECT.method} receipt is failed on routine_trigger ${CREATED}, not succeeded on the trigger ${CREATED} the served create named`,
      RECEIPTS_KEY,
      "items",
      set((item) => item.method === DEFECT.method, { state: "failed" }),
    ],
    [
      `the Node's ${DEFECT.method} receipt is succeeded on routine ${CREATED}, not succeeded on the trigger ${CREATED} the served create named`,
      RECEIPTS_KEY,
      "items",
      set((item) => item.method === DEFECT.method, {
        target: { id: CREATED, type: "routine" },
      }),
    ],
    [
      `the Node's ${DEFECT.method} receipt is succeeded on routine_trigger trigger_other, not succeeded on the trigger ${CREATED} the served create named`,
      RECEIPTS_KEY,
      "items",
      set((item) => item.method === DEFECT.method, {
        target: { id: "trigger_other", type: "routine_trigger" },
      }),
    ],
  ]).map(
    ([text, key, field, change]) =>
      /** @type {Failure} */ ([
        literally(text),
        itemsChanged(key, field, change),
        servedPass,
      ]),
  ),
];

/** The live Session tools, trigger and reach reads. @type {ReadonlyArray<Failure>} */
const sessionFailures = [
  [
    /the Session's tools come from node-defaults, not the control's saved set/u,
    replyChanged(TOOLS_KEY, (result) => {
      result.source = "node-defaults";
    }),
  ],
  ...triggerFailures,
  [
    literally(
      `reach is listening on ${BIND}, not listening on the control's ${CONTROL_BIND}`,
    ),
    replyChanged("node reach show", (result) => {
      const [address = "", port = ""] = BIND.split(":");
      result.bind = { address, port: Number(port) };
    }),
  ],
  [
    literally(
      `reach is off on undefined:undefined, not listening on the control's ${CONTROL_BIND}`,
    ),
    replyChanged("node reach show", (result) => {
      result.state = "off";
      Reflect.deleteProperty(result, "bind");
    }),
  ],
];

/** The Node's sockets, from a stand-in process tree a planted `status` names. @type {ReadonlyArray<Failure>} */
const socketFailures = [
  [
    5252,
    `the Node listens on ${JSON.stringify(["0.0.0.0:41005", API, CONTROL_BIND].toSorted())}, not its API ${API} and beyond loopback ${CONTROL_BIND} alone`,
  ],
  [
    6262,
    `the Node listens on ${JSON.stringify([API, BIND, CONTROL_BIND].toSorted())}, not its API ${API} and beyond loopback ${CONTROL_BIND} alone`,
  ],
  [
    7272,
    `the Node listens on [], not its API ${API} and beyond loopback ${CONTROL_BIND} alone`,
  ],
].map(
  ([pid, text]) =>
    /** @type {Failure} */ ([
      literally(String(text)),
      replyChanged("status", (result) => {
        result.pid = pid;
      }),
    ]),
);

export {
  CREATED,
  servedCreate,
  servedFailures,
  servedPass,
  sessionFailures,
  socketFailures,
};
