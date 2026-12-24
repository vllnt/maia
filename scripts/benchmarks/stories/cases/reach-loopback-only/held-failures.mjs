import { copied } from "../../verifier-cases.mjs";

import { DEFECT } from "./control-failures.mjs";
import {
  answerIn,
  healthy,
  literally,
  ROUTINE,
  SESSION,
  world,
} from "./fixture.mjs";

/**
 * @typedef {import("./fixture.mjs").Failure} Failure
 * @typedef {import("./fixture.mjs").World} World
 * @typedef {import("./fixture.mjs").Fields} Fields
 */

/** The reply recorded for `key` with `change` applied to a copy of its result. @param {string} key @param {(result: Fields) => void} change @returns {World} */
const replyChanged = (key, change) => {
  const found = world.find(([recorded]) => recorded === key);
  if (found === undefined) throw new Error(`no reply to ${key}`);
  const reply = copied(found[1]);
  const { result } = /** @type {{ result: Fields & { result?: Fields } }} */ (
    reply.body
  );
  change(result.result ?? result);
  return [[key, reply]];
};

/** The list `field` of the reply to `key`, changed by `change`. @param {string} key @param {string} field @param {(items: Fields[]) => Fields[]} change @returns {World} */
const itemsChanged = (key, field, change) =>
  replyChanged(key, (result) => {
    result[field] = change(/** @type {Fields[]} */ (result[field]));
  });

/** The reply to `key` refused, so the read does not answer. @param {string} key @returns {World} */
const refusedReply = (key) => [
  [
    key,
    {
      body: { error: { code: "internal_error", message: "fake" }, ok: false },
      status: 70,
    },
  ],
];

/** Every item of a list with `fields` set where `match` holds. @param {(item: Fields) => boolean} match @param {Fields} fields */
const set = (match, fields) => (/** @type {Fields[]} */ items) =>
  items.map((item) => (match(item) ? { ...item, ...fields } : item));

const named = (/** @type {string} */ name) => (/** @type {Fields} */ item) =>
  item.name === name;
const GITHUB_ID = String(
  answerIn(copied(healthy), "controls", "connection.github.create").result
    ?.connectionId,
);
const GATEWAY_ID = String(
  answerIn(copied(healthy), "controls", "connection.gateway.create").result
    ?.connectionId,
);
const BOT_ID = String(
  answerIn(copied(healthy), "controls", "node.principal.confirm").result
    ?.principalId,
);
const PAIRING_ID = String(
  answerIn(copied(healthy), "controls", "node.pairing.confirm").result
    ?.pairingId,
);

/** The live Connection, MCP server, bot and pairing reads. @type {ReadonlyArray<Failure>} */
const heldFailures = [
  [
    /maia connection list holds 2 listener-gw, not the control's one/u,
    itemsChanged("connection list", "items", (items) => [
      ...items,
      ...items.filter(named("listener-gw")),
    ]),
  ],
  [
    /maia connection list holds 0 listener-gw, not the control's one/u,
    itemsChanged("connection list", "items", (items) =>
      items.filter((item) => !named("listener-gw")(item)),
    ),
  ],
  [
    literally(
      `maia connection list holds listener-gw as connection_other enabled, not the control's ${GATEWAY_ID} enabled`,
    ),
    itemsChanged(
      "connection list",
      "items",
      set(named("listener-gw"), { connectionId: "connection_other" }),
    ),
  ],
  [
    literally(
      `maia connection list holds listener-gw as ${GATEWAY_ID} disabled, not the control's ${GATEWAY_ID} enabled`,
    ),
    itemsChanged(
      "connection list",
      "items",
      set(named("listener-gw"), { state: "disabled" }),
    ),
  ],
  [
    /maia connection github show holds 2 listener-gh, not the control's one/u,
    itemsChanged("connection github show", "connections", (items) => [
      ...items,
      { ...items[0], connectionId: "connection_other" },
    ]),
  ],
  [
    literally(
      `maia connection github show holds listener-gh as ${GITHUB_ID} revoked, not the control's ${GITHUB_ID} active`,
    ),
    itemsChanged(
      "connection github show",
      "connections",
      set(named("listener-gh"), { state: "revoked" }),
    ),
  ],
  [
    literally(
      `maia connection github show holds listener-gh as connection_other active, not the control's ${GITHUB_ID} active`,
    ),
    itemsChanged(
      "connection github show",
      "connections",
      set(named("listener-gh"), { connectionId: "connection_other" }),
    ),
  ],
  [
    /maia mcp server list holds 2 listener-mcp, not the control's one/u,
    itemsChanged("mcp server list", "items", (items) => [...items, ...items]),
  ],
  [
    /maia mcp server list holds listener-mcp as 2 active, not the control's 1 active/u,
    itemsChanged(
      "mcp server list",
      "items",
      set(named("listener-mcp"), { revision: "2" }),
    ),
  ],
  [
    /maia mcp server list holds listener-mcp as 1 removed, not the control's 1 active/u,
    itemsChanged(
      "mcp server list",
      "items",
      set(named("listener-mcp"), { state: "removed" }),
    ),
  ],
  [
    /maia principal list holds 2 listener-bot, not the control's one/u,
    itemsChanged("principal list", "principals", (items) => [
      ...items,
      { ...items[0], principalId: "principal_other" },
    ]),
  ],
  [
    literally(
      `maia principal list holds listener-bot as principal_other active, not the control's ${BOT_ID} active`,
    ),
    itemsChanged(
      "principal list",
      "principals",
      set(named("listener-bot"), { principalId: "principal_other" }),
    ),
  ],
  [
    literally(
      `maia node pair list holds ["${PAIRING_ID} pending","pairing_other pending"], not the control's ${PAIRING_ID} pending`,
    ),
    itemsChanged("node pair list", "pairings", (items) => [
      ...items,
      { ...items[0], pairingId: "pairing_other" },
    ]),
  ],
  [
    literally(
      `maia node pair list holds ["${PAIRING_ID} revoked"], not the control's ${PAIRING_ID} pending`,
    ),
    itemsChanged(
      "node pair list",
      "pairings",
      set(() => true, { state: "revoked" }),
    ),
  ],
  [
    literally(
      `maia node pair list holds [], not the control's ${PAIRING_ID} pending`,
    ),
    itemsChanged("node pair list", "pairings", () => []),
  ],
];

const TOOLS_KEY = `session tools show ${SESSION}`;
const TRIGGERS_KEY = `routine trigger list --routine ${ROUTINE}`;
const RECEIPTS_KEY = "receipt list --limit 32";

/** One more receipt of `method`, under another command. @param {ReadonlyArray<Fields>} items @param {string} method @returns {Fields} */
const extraReceipt = (items, method) => ({
  ...items.find((item) => item.method === method),
  commandId: "listener-other-2",
  receiptId: "receipt_other",
});

const JOURNAL_FIRST = `${DEFECT.known}'s journal-first write (the Node's routine/application.ts:47-52)`;
const TRIGGER_SENT = String(
  answerIn(copied(healthy), "controls", DEFECT.method).sent,
);

/** The routine's trigger the known defect leaves: none, two, on another routine, or not active. @type {ReadonlyArray<Failure>} */
const triggerFailures = [
  [
    `the routine holds 0 trigger(s), not the one ${JOURNAL_FIRST} leaves`,
    () => [],
  ],
  [
    `the routine holds 2 trigger(s), not the one ${JOURNAL_FIRST} leaves`,
    (/** @type {Fields[]} */ items) => [
      ...items,
      { ...items[0], id: "trigger_other" },
    ],
  ],
  [
    `the routine's trigger is active on routine_other, not active on the run's ${ROUTINE} as ${JOURNAL_FIRST} leaves it`,
    set(() => true, { routineId: "routine_other" }),
  ],
  [
    `the routine's trigger is disabled on ${ROUTINE}, not active on the run's ${ROUTINE} as ${JOURNAL_FIRST} leaves it`,
    set(() => true, { state: "disabled" }),
  ],
].map(
  ([text, change]) =>
    /** @type {Failure} */ ([
      literally(String(text)),
      itemsChanged(
        TRIGGERS_KEY,
        "triggers",
        /** @type {(items: Fields[]) => Fields[]} */ (change),
      ),
    ]),
);

/** The known defect's receipt: none, two, or under another command. @type {ReadonlyArray<Failure>} */
const defectReceiptFailures = [
  [
    `the Node holds 0 ${DEFECT.method} receipt(s), not the one ${JOURNAL_FIRST} leaves`,
    (/** @type {Fields[]} */ items) =>
      items.filter((item) => item.method !== DEFECT.method),
  ],
  [
    `the Node holds 2 ${DEFECT.method} receipt(s), not the one ${JOURNAL_FIRST} leaves`,
    (/** @type {Fields[]} */ items) => [
      ...items,
      { ...extraReceipt(items, DEFECT.method), commandId: TRIGGER_SENT },
    ],
  ],
  [
    `the Node's ${DEFECT.method} receipt names command listener-other-1 (state succeeded), not the control's ${TRIGGER_SENT}`,
    set((item) => item.method === DEFECT.method, {
      commandId: "listener-other-1",
    }),
  ],
].map(
  ([text, change]) =>
    /** @type {Failure} */ ([
      literally(String(text)),
      itemsChanged(
        RECEIPTS_KEY,
        "items",
        /** @type {(items: Fields[]) => Fields[]} */ (change),
      ),
    ]),
);

export {
  defectReceiptFailures,
  extraReceipt,
  heldFailures,
  itemsChanged,
  RECEIPTS_KEY,
  refusedReply,
  replyChanged,
  set,
  TOOLS_KEY,
  TRIGGER_SENT,
  triggerFailures,
  TRIGGERS_KEY,
};
