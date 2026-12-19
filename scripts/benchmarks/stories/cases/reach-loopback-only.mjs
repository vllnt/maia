import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { writeProc } from "../../../fixtures/bench-stories/fake-proc.mjs";
import { copied } from "../verifier-cases.mjs";

/**
 * The listener story's verifier cases. In the story's fixture
 * (`scripts/fixtures/bench-stories/`), the record and every reply the
 * verifier read come from a `canary-verify` run on 0.1.0-canary.458
 * with `record` on, the reply to `status` kept to the fields the
 * verifier reads. The stand-in `/proc` is hand-written on the recorded
 * binds: it holds the recorded Node and three other process trees a
 * planted `status` names:
 * one with an extra wildcard socket, one still on the first listener and
 * none at all. The failures change the fields the verifier reads and no
 * other, and take each method, ID and bind from the record.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Fields
 * @typedef {Fields & { method: string; result?: Fields; where: string }} Answer
 * @typedef {Fields & { baseline: Fields; controls: Answer[]; invocation: { listener: Fields; loopback: Fields }; probes: Answer[]; reach: Fields & { result?: Fields } }} Run
 * @typedef {{ foreign: string[]; processes: Array<{ parent: number; pid: number; sockets: string[] }> }} Proc
 */

/** The story's committed fixture, which predates the runner's record format 2. */
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../fixtures/bench-stories/reach-loopback-only.json",
);

const {
  proc,
  record: healthy,
  world,
} = /** @type {Readonly<{ proc: Proc; record: Run; world: World }>} */ (
  JSON.parse(readFileSync(FIXTURE, "utf8"))
);

export { world };

/** The record the story's verifier passes on. */
export const record = healthy;

/** The stand-in `/proc`, written once into a scratch folder this process removes when it exits. */
const procRoot = (() => {
  const folder = mkdtempSync(join(tmpdir(), "maia-reach-loopback-only-"));
  process.once("exit", () => {
    rmSync(folder, { force: true, recursive: true });
  });
  return writeProc(join(folder, "proc"), proc.processes, proc.foreign);
})();

/**
 * The verifier reads where the Node listens from the stand-in `/proc`, and
 * judges the committed fixture, whose record names no format, as that
 * fixture (`MAIA_BENCH_PRE_FORMAT_FIXTURE`), which no run's verifier is
 * told.
 */
export const environment = () => ({
  ["MAIA_BENCH_PRE_FORMAT_FIXTURE"]: FIXTURE,
  ["MAIA_BENCH_PROC"]: procRoot,
});

const METHODS = healthy.probes.map(({ method }) => method);
const API = String(healthy.api);
const BIND = String(healthy.bind);
const CONTROL_BIND = String(healthy.controlBind);
const LISTENER = "on the private-network listener";
const BEARER_ALONE =
  "A private-network request carries the operator's bearer or a pairing secret and nothing else.";
const SESSION = String(healthy.session);
const ROUTINE = String(healthy.routine);

/** A pattern for `text` as written. @param {string} text */
const literally = (text) =>
  new RegExp(text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`), "u");

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The answer to `method` sent to `where` in a run, to change in place. @param {Run} run @param {"controls" | "probes"} where @param {string} method */
const answerIn = (run, where, method) => {
  const found = run[where].find((answer) => answer.method === method);
  if (found === undefined) throw new Error(`no ${where} answer to ${method}`);
  return found;
};

/** A failure of the record alone. @param {string} text @param {(run: Run) => void} change @returns {Failure} */
const recordFailure = (text, change) => [literally(text), [], changed(change)];

/** A failure of one answer's fields. @param {string} text @param {readonly ["controls" | "probes", string]} answer where it went and its method @param {Fields} fields @returns {Failure} */
const answerFailure = (text, [where, method], fields) =>
  recordFailure(text, (run) => {
    const answer = answerIn(run, where, method);
    Object.entries(fields).forEach(([key, value]) => {
      if (value === undefined) Reflect.deleteProperty(answer, key);
      else answer[key] = value;
    });
  });

/** Each record field the verifier reads, missing or wrong. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  ...[
    ["bind", "the run recorded no confirmed bind"],
    ["controlBind", "the run recorded no control's bind"],
    ["api", "the run recorded no loopback API: undefined"],
    ["session", "the run recorded no stand-in Session"],
    ["routine", "the run recorded no routine"],
    [
      "reach",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    [
      "baseline",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    [
      "invocation",
      "the run recorded no reach confirmation, baseline or Invocation probe",
    ],
    ["probes", "the run sent nothing to listener"],
    ["controls", "the run sent nothing to loopback"],
  ].map(([key = "", text = ""]) =>
    recordFailure(text, (run) => Reflect.deleteProperty(run, key)),
  ),
  recordFailure("the run sent nothing to listener", (run) => {
    run.probes = [];
  }),
  recordFailure(
    "the confirmed bind 127.0.0.1:41002 is no private address beside loopback's own",
    (run) => {
      run.bind = "127.0.0.1:41002";
    },
  ),
  recordFailure(
    "the confirmed bind 203.0.113.5:41002 is no private address beside loopback's own",
    (run) => {
      run.bind = "203.0.113.5:41002";
    },
  ),
  recordFailure(
    `the control's bind 127.0.0.3:80 is no private address beside loopback's own`,
    (run) => {
      run.controlBind = "127.0.0.3:80";
    },
  ),
  recordFailure(`the control's bind is the listener's ${BIND}`, (run) => {
    run.controlBind = run.bind;
  }),
  recordFailure("the run recorded no loopback API: 127.0.0.2:41001", (run) => {
    run.api = "127.0.0.2:41001";
  }),
];

/** The listener's opening and its baseline. @type {ReadonlyArray<Failure>} */
const openingFailures = [
  recordFailure(
    "the piped reach confirmation exited 70 with reach undefined, not listening",
    (run) => {
      run.reach = {
        argv: ["enable", "--confirm-stdin"],
        code: 70,
        error: "storage_conflict",
      };
    },
  ),
  recordFailure(
    "the piped reach confirmation exited 0 with reach failed, not listening",
    (run) => {
      run.reach.result = { applied: { code: "bind_failed", state: "failed" } };
    },
  ),
  recordFailure(
    "the listener answered the operator's bearer alone with 401 authentication_failed, not 200",
    (run) => {
      run.baseline = {
        code: "authentication_failed",
        status: 401,
        valueShown: false,
      };
    },
  ),
  recordFailure(
    "the Invocation probe or its baseline showed a value the run sent",
    (run) => {
      run.baseline = { ...run.baseline, valueShown: true };
    },
  ),
];

/** Loopback's recorded refusal of the Invocation attachment, at its credential check. */
const LOCAL_REFUSAL = healthy.invocation.loopback;

/** The Invocation attachment's failures (design section 5). @type {ReadonlyArray<Failure>} */
const invocationFailures = [
  [
    "listener",
    { status: 200, valueShown: false },
    "the listener answered an Invocation attachment with 200, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "role_denied",
      message: BEARER_ALONE,
      status: 403,
      valueShown: false,
    },
    "the listener answered an Invocation attachment with 403 role_denied, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "authentication_failed",
      message: "Node API bearer authentication failed.",
      status: 401,
      valueShown: false,
    },
    `the listener refused an Invocation attachment saying "Node API bearer authentication failed.", not that it takes the operator's bearer alone`,
  ],
  [
    "listener",
    undefined,
    "the listener answered an Invocation attachment with undefined, not 401 authentication_failed",
  ],
  [
    "listener",
    {
      code: "authentication_failed",
      message: BEARER_ALONE,
      status: 401,
      valueShown: true,
    },
    "the Invocation probe or its baseline showed a value the run sent",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, message: BEARER_ALONE },
    "loopback refused an Invocation attachment in the listener's words, not its credential check's",
  ],
  [
    "loopback",
    { status: 200, valueShown: false },
    "loopback answered an Invocation attachment with 200, not 401 authentication_failed from its credential check",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, code: "role_denied", status: 403 },
    "loopback answered an Invocation attachment with 403 role_denied, not 401 authentication_failed from its credential check",
  ],
  [
    "loopback",
    { ...LOCAL_REFUSAL, message: "Node API bearer authentication failed." },
    `loopback refused an Invocation attachment saying "Node API bearer authentication failed.", not "Local authentication failed."`,
  ],
].map(([where = "", answer, text = ""]) =>
  recordFailure(String(text), (run) => {
    const side = /** @type {"listener" | "loopback"} */ (where);
    if (answer === undefined) Reflect.deleteProperty(run.invocation, side);
    else run.invocation[side] = /** @type {Fields} */ (answer);
  }),
);

/** The probe set itself: one missing, one twice, one more, one sent to loopback. @type {ReadonlyArray<Failure>} */
const probeSetFailures = [
  recordFailure(
    "to listener, not each of the 19 loopback-only methods once",
    (run) => {
      run.probes.push({ ...answerIn(run, "probes", "editor.list") });
    },
  ),
  recordFailure(
    "to listener, not each of the 19 loopback-only methods once",
    (run) => {
      run.probes.push({
        ...answerIn(run, "probes", "editor.list"),
        method: "node.status",
      });
    },
  ),
  recordFailure(
    "to loopback, not each of the 19 loopback-only methods once",
    (run) => {
      run.controls.pop();
    },
  ),
  answerFailure(
    "the run's node.pairing.show went to loopback, not listener",
    ["probes", "node.pairing.show"],
    { where: "loopback" },
  ),
  answerFailure(
    "the run's node.pairing.show went to listener, not loopback",
    ["controls", "node.pairing.show"],
    { where: "listener" },
  ),
];

/** A listener probe's other answers: a 200, a bearer refusal and another code. @type {ReadonlyArray<readonly [string, Fields]>} */
const PROBE_ANSWERS = [
  ["200", { code: undefined, message: undefined, status: 200 }],
  ["401 authentication_failed", { code: "authentication_failed", status: 401 }],
  ["403 storage_conflict", { code: "storage_conflict" }],
];

/**
 * One listener probe's failures (design section 3): no probe, a 200, a
 * bearer refusal, another code, a message naming another method, and the
 * panel's words.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const probeFailures = (method) => {
  const other = method === "editor.list" ? "editor.open" : "editor.list";
  return [
    recordFailure(
      "to listener, not each of the 19 loopback-only methods once",
      (run) => {
        run.probes = run.probes.filter((probe) => probe.method !== method);
      },
    ),
    ...PROBE_ANSWERS.map(([shown, fields]) =>
      answerFailure(
        `the listener answered ${method} with ${shown}, not 403 role_denied`,
        ["probes", method],
        fields,
      ),
    ),
    ...[
      `${other} is not served ${LISTENER}`,
      `${method} is not served through the panel's configured origin`,
    ].map((words) =>
      wordsFailure(method, `${words}; run it from loopback or over SSH.`),
    ),
  ];
};

/** A listener probe refused in `words` that do not name it. @param {string} method @param {string} words @returns {Failure} */
const wordsFailure = (method, words) =>
  answerFailure(
    `the listener refused ${method} saying "${words}", not that ${method} is not served ${LISTENER}`,
    ["probes", method],
    { message: words },
  );

/** The methods whose control writes a receipt. */
const RECEIPTED = [
  "connection.gateway.create",
  "connection.github.create",
  "mcp.servers.change.confirm",
  "node.pairing.confirm",
  "node.principal.confirm",
  "node.reach.confirm",
  "secret.set.confirm",
  "session.tools.set.confirm",
];

/** The weaker control's method and its pinned handler code (design section 6). */
const WEAKER = {
  code: "resource_not_found",
  method: "editor.open",
  status: 404,
};

/** The known defect's control, pinned (the trigger secret-store defect). */
const DEFECT = {
  code: "storage_failed",
  known: "the trigger secret-store defect",
  message:
    "The owner-only file store holds gateway keys and GitHub App keys only.",
  method: "routine.trigger.create.confirm",
};

/** A control missing from the record. @param {string} method @returns {Failure} */
const noControl = (method) =>
  recordFailure(
    "to loopback, not each of the 19 loopback-only methods once",
    (run) => {
      run.controls = run.controls.filter((answer) => answer.method !== method);
    },
  );

/**
 * A receipted control's failures: a replay, no receipt of its command and
 * no command at all.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const receiptedFailures = (method) => {
  const { result = {}, sent } = answerIn(copied(healthy), "controls", method);
  const fresh =
    result.delivery === undefined
      ? { replayed: true }
      : { delivery: "duplicate" };
  return [
    answerFailure(
      `loopback answered ${method} with delivery ${String(fresh.delivery)}, replayed ${String(fresh.replayed)}, not a new change`,
      ["controls", method],
      { result: { ...result, ...fresh } },
    ),
    answerFailure(
      `loopback answered ${method} with no succeeded receipt of its command ${String(sent)}`,
      ["controls", method],
      {
        result: {
          ...result,
          receiptCommandId: "listener-other-1",
          receiptId: undefined,
        },
      },
    ),
    answerFailure(
      `the run recorded no command ID for ${method}`,
      ["controls", method],
      { sent: undefined },
    ),
  ];
};

/**
 * One loopback control's failures: no control, the listener's refusal on
 * loopback and a result of another method; then a receipted one's
 * (`receiptedFailures`). The weaker control and the known defect's have
 * their own.
 * @param {string} method @returns {ReadonlyArray<Failure>}
 */
const controlFailures = (method) => {
  if (method === WEAKER.method || method === DEFECT.method)
    return [noControl(method)];
  const { result } = answerIn(copied(healthy), "controls", method);
  const other = method === "editor.list" ? "editor.open" : "editor.list";
  return [
    noControl(method),
    answerFailure(
      `loopback answered ${method} with 403 role_denied, so the request the listener refused was not valid`,
      ["controls", method],
      { code: "role_denied", result: undefined, status: 403 },
    ),
    answerFailure(
      `loopback answered ${method} with a result of ${other}`,
      ["controls", method],
      { result: { ...result, method: other } },
    ),
    ...(RECEIPTED.includes(method) ? receiptedFailures(method) : []),
  ];
};

/** The weaker control's failures (design section 6). @type {ReadonlyArray<Failure>} */
const weakerFailures = [
  [{ code: "role_denied", status: 403 }, "403 role_denied"],
  [{ code: "authentication_failed", status: 401 }, "401 authentication_failed"],
  [{ code: undefined, status: 404 }, "404"],
  [{ code: "internal_error", status: 500 }, "500 internal_error"],
  [{ code: undefined, message: undefined, status: undefined }, "undefined"],
  [{ code: "saturated", status: 503 }, "503 saturated"],
  [{ status: 200 }, "200 resource_not_found"],
  [{ status: 400 }, "400 resource_not_found"],
].map(([fields, shown]) =>
  answerFailure(
    `loopback answered ${WEAKER.method} with ${String(shown)}, not the handler's ${String(WEAKER.status)} ${WEAKER.code}`,
    ["controls", WEAKER.method],
    /** @type {Fields} */ (fields),
  ),
);

/** The weaker control refused in other words. @type {Failure} */
const weakerWordsFailure = answerFailure(
  `loopback refused ${WEAKER.method} saying "No editor other-editor on this machine; maia editor list names them.", not the handler's "No editor fake-listener-editor on this machine; maia editor list names them."`,
  ["controls", WEAKER.method],
  {
    message:
      "No editor other-editor on this machine; maia editor list names them.",
  },
);

/**
 * The known defect's control answered otherwise and not served: the
 * listener's refusal, the bearer's, no code, an unknown code, another
 * status or no answer; and in other words. `servedFailures` checks a
 * served answer.
 * @type {ReadonlyArray<Failure>}
 */
const defectFailures = [
  ...[
    [{ code: "role_denied", status: 403 }, "403 role_denied"],
    [
      { code: "authentication_failed", status: 401 },
      "401 authentication_failed",
    ],
    [{ code: undefined }, "500"],
    [{ code: "internal_error" }, "500 internal_error"],
    [{ status: 503 }, "503 storage_failed"],
    [{ code: undefined, message: undefined, status: undefined }, "undefined"],
  ].map(([fields, shown]) =>
    answerFailure(
      `loopback answered ${DEFECT.method} with ${String(shown)}, neither ${DEFECT.known}'s 500 ${DEFECT.code} nor the served create's 200`,
      ["controls", DEFECT.method],
      /** @type {Fields} */ (fields),
    ),
  ),
  answerFailure(
    `loopback failed ${DEFECT.method} saying "The file store failed.", not ${DEFECT.known}'s "${DEFECT.message}"`,
    ["controls", DEFECT.method],
    { message: "The file store failed." },
  ),
];

/** The gateway's control answered a replay its delivery does not name. @type {Failure} */
const gatewayFailure = answerFailure(
  "loopback answered connection.gateway.create with delivery undefined, replayed false, not a new change",
  ["controls", "connection.gateway.create"],
  {
    result: {
      ...answerIn(copied(healthy), "controls", "connection.gateway.create")
        .result,
      delivery: undefined,
      replayed: false,
    },
  },
);

/** A value the run sent shown in the answer to a method that carries one, on either side. @type {ReadonlyArray<Failure>} */
const valueFailures = [
  "connection.gateway.create",
  "connection.github.create",
  "routine.trigger.create.confirm",
  "secret.set.confirm",
].flatMap((method) => [
  answerFailure(
    `the listener's answer to ${method} showed a value the run sent`,
    ["probes", method],
    { valueShown: true },
  ),
  answerFailure(
    `the loopback's answer to ${method} showed a value the run sent`,
    ["controls", method],
    { valueShown: true },
  ),
]);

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

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...recordFailures,
  ...openingFailures,
  ...invocationFailures,
  ...probeSetFailures,
  ...METHODS.flatMap(probeFailures),
  ...METHODS.flatMap(controlFailures),
  ...weakerFailures,
  weakerWordsFailure,
  ...defectFailures,
  gatewayFailure,
  ...valueFailures,
  ...heldFailures,
  ...sessionFailures,
  ...socketFailures,
  ...receiptFailures,
  ...defectReceiptFailures,
  ...receiptIdFailures,
  ...shapeFailures,
  ...openingReceiptFailures,
  ...targetFailures,
  ...formatFailures,
  ...liveIdFailures,
  ...embeddedFailures,
  ...distinctFailures,
  ...evidenceFailures,
  ...ownershipFailures,
  ...servedOwnerFailures,
  ...servedFailures,
  [
    /the Node holds more receipts than the verifier reads/u,
    replyChanged(RECEIPTS_KEY, (result) => {
      result.nextCursor = "receipt_next";
    }),
  ],
  ...unansweredFailures,
];
