import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The gateway-account verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/gateway-account.json`) are what a
 * `canary-verify` run with recording on took from a published canary.
 * The failures change the fields the verifier reads and no other, and
 * take the Connection ID and command IDs from the record, so they hold on
 * whatever a later run records.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, keyShown, stderr, stdout }`
 * @typedef {{ aggregateRevision?: unknown; commandId?: unknown; method?: unknown; state?: unknown; target: { id?: unknown; type?: unknown } }} Receipt
 * @typedef {{ connectionId?: unknown; executor?: unknown; gateway: { baseUrl?: unknown; keyEnv?: unknown }; name?: unknown; revision?: unknown; state?: unknown }} Connection
 * @typedef {{ commandId?: unknown; connection: Connection; connectionId?: unknown; delivery?: unknown; items: Connection[]; keyCustody?: unknown; models?: unknown; note?: unknown; receipt?: Receipt }} Result a command's result, as its body holds it
 * @typedef {{ result: { result: Result } }} Body
 * @typedef {"created" | "disabled" | "enabled" | "listed" | "models" | "referenced" | "replayed" | "shown" | "stale" | "taken"} Step
 * @typedef {Record<Step, Printed> & { baseUrl: unknown; gateway: { requests: Array<Record<string, unknown>>; served?: unknown }; planted: unknown; refusals: Record<string, Printed>; replayKey?: unknown }} Run
 */

const { record: healthy, world } =
  /** @type {Readonly<{ record: Run; world: World }>} */ (
    JSON.parse(
      readFileSync(
        join(
          dirname(fileURLToPath(import.meta.url)),
          "../../../fixtures/bench-stories/gateway-account.json",
        ),
        "utf8",
      ),
    )
  );

export { world };

/** The record the gateway-account verifier passes on. */
export const record = healthy;

const PLANTED = String(healthy.planted);
const REPLAY_KEY = String(healthy.replayKey);
const INVALID =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host";

/** What a recorded step's result holds. @param {Step} key @returns {Result} */
const resultOf = (key) => {
  const body = /** @type {Body} */ (JSON.parse(String(healthy[key].stdout)));
  return body.result.result;
};

/** The Connection ID of `gw`, as its creation answered. */
const ID = String(resultOf("created").connection.connectionId);

/** The record with `change` applied to a copy. @param {(run: Run) => void} change */
const changed = (change) => {
  const run = copied(healthy);
  change(run);
  return run;
};

/** The record with a run's fields replaced. @param {Step} key @param {Printed} fields */
const withRun = (key, fields) =>
  changed((run) => {
    run[key] = { ...run[key], ...fields };
  });

/** The record with a refusal's fields replaced. @param {string} key @param {Printed} fields */
const withRefusal = (key, fields) =>
  changed((run) => {
    run.refusals[key] = { ...run.refusals[key], ...fields };
  });

/** The record with `change` applied to a run's result on standard output. @param {Step} key @param {(result: Result) => void} change */
const withResult = (key, change) =>
  changed((run) => {
    const body = /** @type {Body} */ (JSON.parse(String(run[key].stdout)));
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

/** The CLI's error body. @param {string} code @param {string} message */
const refused = (code, message) =>
  JSON.stringify({ error: { code, message, retryable: false }, ok: false });

/**
 * Each refused command: how a failure names it, its code, exit and words,
 * and where the record holds it.
 * @typedef {Readonly<{ code: string; exit: number; replace: (fields: Printed) => Run; remove: () => Run; what: string; words: string }>} Refusal
 */

/** A refusal of `maia login gateway` in the record's `refusals`. @param {string} key @param {string} shape @param {string} words @returns {Refusal} */
const loginRefusal = (key, shape, words) => ({
  code: "invalid_argument",
  exit: 64,
  remove: () =>
    changed((run) => {
      Reflect.deleteProperty(run.refusals, key);
    }),
  replace: (fields) => withRefusal(key, fields),
  what: `maia login gateway with ${shape}`,
  words,
});

/** A refused step of the record. @param {Step} key @param {Omit<Refusal, "remove" | "replace">} refusal @returns {Refusal} */
const stepRefusal = (key, refusal) => ({
  ...refusal,
  remove: () => without(key),
  replace: (fields) => withRun(key, fields),
});

/** @type {ReadonlyArray<Refusal>} */
const REFUSALS = [
  loginRefusal(
    "versionPath",
    "a base URL that ends in /v1",
    "Leave '/v1' out of '--base-url'",
  ),
  loginRefusal(
    "bothSources",
    "a key on standard input and by variable at once",
    "not both",
  ),
  loginRefusal("query", "a base URL with a query", INVALID),
  loginRefusal("remoteHttp", "an http base URL off the loopback", INVALID),
  loginRefusal(
    "variable",
    "a key variable outside MAIA_GATEWAY_API_KEY",
    INVALID,
  ),
  loginRefusal("shortKey", "a key of seven characters", INVALID),
  loginRefusal("name", "a name with an upper-case letter", INVALID),
  stepRefusal("taken", {
    code: "storage_conflict",
    exit: 70,
    what: "maia login gateway for gw under another command ID",
    words: "A connection with this name",
  }),
  stepRefusal("stale", {
    code: "storage_conflict",
    exit: 75,
    what: "maia connection disable gw again at the stale revision 1",
    words: "changed since the expected revision",
  }),
];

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

const CREATE = "connection.gateway.create";
const CREATED = "the first maia login gateway";
const REPLAYED = "maia login gateway again with the same command ID";
const REFERENCED = "maia login gateway with --api-key-env";
const CREATE_ID = String(resultOf("created").commandId);

/** The first creation's failures. @type {ReadonlyArray<Failure>} */
const createdFailures = [
  ...answerFailures("created", CREATED),
  ...identityFailures("created", { name: "gw", what: CREATED }),
  [
    literally(
      `${CREATED} recorded base URL https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("created", (result) => {
      result.connection.gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
  [
    literally(`${CREATED} left gw disabled, not enabled`),
    [],
    withResult("created", (result) => {
      result.connection.state = "disabled";
    }),
  ],
  ...deliveryFailures("created", {
    custody: "stored",
    delivery: "new",
    what: CREATED,
  }),
  ...receiptFailures("created", {
    commandId: CREATE_ID,
    method: CREATE,
    revision: "1",
    what: CREATED,
  }),
];

/** The replay's failures. @type {ReadonlyArray<Failure>} */
const replayedFailures = [
  ...answerFailures("replayed", REPLAYED),
  ...identityFailures("replayed", { id: ID, name: "gw", what: REPLAYED }),
  ...deliveryFailures("replayed", {
    custody: "kept",
    delivery: "duplicate",
    what: REPLAYED,
  }),
  ...receiptFailures("replayed", {
    commandId: CREATE_ID,
    method: CREATE,
    revision: "1",
    what: REPLAYED,
  }),
];

/** The second account's failures. @type {ReadonlyArray<Failure>} */
const referencedFailures = [
  ...answerFailures("referenced", REFERENCED),
  ...identityFailures("referenced", { name: "team-b", what: REFERENCED }),
  [
    literally(
      `${REFERENCED} recorded base URL http://other.example.com, not https://gateway.example.com`,
    ),
    [],
    withResult("referenced", (result) => {
      result.connection.gateway.baseUrl = "http://other.example.com";
    }),
  ],
  [
    literally(
      `${REFERENCED} shows key variable undefined, not MAIA_GATEWAY_API_KEY_TEAM_B`,
    ),
    [],
    withResult("referenced", (result) =>
      Reflect.deleteProperty(result.connection.gateway, "keyEnv"),
    ),
  ],
  ...deliveryFailures("referenced", {
    custody: "referenced",
    delivery: "new",
    what: REFERENCED,
  }),
  ...receiptFailures("referenced", {
    commandId: String(resultOf("referenced").commandId),
    method: CREATE,
    revision: "1",
    what: REFERENCED,
  }),
];

const LISTED = "maia connection list";
const SHOWN = "maia connection show gw";
const MODELS = "maia connection models list --connection gw";

/** The item named `name` in a list result. @param {Result} result @param {string} name @returns {Connection} */
const item = (result, name) =>
  result.items.find((each) => each.name === name) ?? { gateway: {} };

/** The list's failures. @type {ReadonlyArray<Failure>} */
const listedFailures = [
  ...answerFailures("listed", LISTED),
  [
    literally(`${LISTED} holds 0 Connections named gw, not one`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").name = "other";
    }),
  ],
  [
    literally(`${LISTED} holds 2 Connections named gw, not one`),
    [],
    withResult("listed", (result) => {
      item(result, "team-b").name = "gw";
    }),
  ],
  [
    literally(`${LISTED} holds gw as another Connection than the one created`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").connectionId = "connection_other";
    }),
  ],
  [
    literally(`${LISTED} holds gw as another Connection than the one created`),
    [],
    withResult("listed", (result) => {
      item(result, "gw").connectionId = "";
    }),
  ],
  [
    literally(
      `${LISTED} shows gw's base URL as https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("listed", (result) => {
      item(result, "gw").gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
  [
    literally(`${LISTED} shows team-b's key variable as undefined`),
    [],
    withResult("listed", (result) =>
      Reflect.deleteProperty(item(result, "team-b").gateway, "keyEnv"),
    ),
  ],
];

/** The show's failures. @type {ReadonlyArray<Failure>} */
const shownFailures = [
  ...answerFailures("shown", SHOWN),
  ...identityFailures("shown", { id: ID, name: "gw", what: SHOWN }),
  [
    literally(
      `${SHOWN} shows the base URL as https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("shown", (result) => {
      result.connection.gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
];

const NO_MODELS = "the record names no models the stand-in gateway served";

/** The record with the models the stand-in served replaced. @param {unknown} served */
const withServed = (served) =>
  changed((run) => {
    run.gateway.served = served;
  });

/** The models read's failures. @type {ReadonlyArray<Failure>} */
const modelsFailures = [
  ...answerFailures("models", MODELS),
  [
    literally(
      `${MODELS} listed the models of Connection connection_other, not gw's`,
    ),
    [],
    withResult("models", (result) => {
      result.connectionId = "connection_other";
    }),
  ],
  [
    literally(`${MODELS} listed ["fake-model-a"], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [{ id: "fake-model-a" }];
    }),
  ],
  [
    literally(`${MODELS} listed [], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [];
    }),
  ],
  [
    literally(`${MODELS} listed [null,null], not the stand-in's`),
    [],
    withResult("models", (result) => {
      result.models = [{}, {}];
    }),
  ],
  [literally(NO_MODELS), [], withServed([])],
  [literally(NO_MODELS), [], withServed([undefined])],
  [literally(NO_MODELS), [], withServed([""])],
  [
    literally(NO_MODELS),
    [],
    changed((run) => Reflect.deleteProperty(run.gateway, "served")),
  ],
];

const NO_BEARER =
  "the stand-in gateway saw no GET /v1/models with the key as a bearer token";

/** The stand-in's request log with its one request's fields replaced. @param {Record<string, unknown>} fields */
const withRequest = (fields) =>
  changed((run) => {
    run.gateway.requests = run.gateway.requests.map((each) => ({
      ...each,
      ...fields,
    }));
  });

/** The stand-in's log with `requests` before its own. @param {ReadonlyArray<Record<string, unknown>>} requests */
const withEarlier = (requests) =>
  changed((run) => {
    run.gateway.requests = [...requests, ...run.gateway.requests];
  });

/** The stand-in's log failures. @type {ReadonlyArray<Failure>} */
const bearerFailures = [
  [literally(NO_BEARER), [], withRequest({ keyMatched: false })],
  [literally(NO_BEARER), [], withRequest({ scheme: "Basic" })],
  [literally(NO_BEARER), [], withRequest({ path: "/models" })],
  [literally(NO_BEARER), [], withRequest({ method: "POST" })],
  [
    literally(
      "the stand-in gateway saw 3 requests, where the models read is the one it may see",
    ),
    [],
    withEarlier([
      { keyMatched: false, method: "POST", path: "/v1/models", scheme: "" },
      { keyMatched: false, method: "GET", path: "/v1/models", scheme: "Basic" },
    ]),
  ],
  [
    literally(
      "the stand-in gateway saw 2 requests, where the models read is the one it may see",
    ),
    [],
    withEarlier([
      { keyMatched: true, method: "GET", path: "/v1/models", scheme: "Bearer" },
    ]),
  ],
  [
    literally("the stand-in gateway recorded no request"),
    [],
    changed((run) => {
      run.gateway.requests = [];
    }),
  ],
  [
    literally("the stand-in gateway recorded no request"),
    [],
    changed((run) => Reflect.deleteProperty(run.gateway, "requests")),
  ],
];

const DISABLED = "maia connection disable gw --expected-revision 1";
const ENABLED = "maia connection enable gw --expected-revision 2";

/** One state change's failures. @param {Step} key @param {Readonly<{ other: string; revision: string; state: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const stateChangeFailures = (key, { other, revision, state, what }) => [
  ...answerFailures(key, what),
  ...identityFailures(key, { id: ID, name: "gw", what }),
  [
    literally(`${what} left gw ${other}, not ${state}`),
    [],
    withResult(key, (result) => {
      result.connection.state = other;
    }),
  ],
  ...receiptFailures(key, {
    commandId: String(resultOf(key).commandId),
    method: "connection.state.set",
    revision,
    what,
  }),
];

/** The state changes' failures. @type {ReadonlyArray<Failure>} */
const stateFailures = [
  ...stateChangeFailures("disabled", {
    other: "enabled",
    revision: "2",
    state: "disabled",
    what: DISABLED,
  }),
  ...stateChangeFailures("enabled", {
    other: "disabled",
    revision: "3",
    state: "enabled",
    what: ENABLED,
  }),
];

/** The world's list with `change` applied to a copy of its result. @param {(result: Result) => void} change @returns {World} */
const listedNow = (change) => {
  const [[, listed] = ["", { body: {} }]] = world;
  const reply = copied(listed);
  change(/** @type {Body} */ (reply.body).result.result);
  return [["connection list", reply]];
};

const FINAL_OTHER = "at the end of the run, not the one created at revision 3";

/** The final read's failures. @type {ReadonlyArray<Failure>} */
const finalFailures = [
  [
    literally("maia connection list shows no enabled gw at the end of the run"),
    listedNow((result) => {
      item(result, "gw").state = "disabled";
    }),
  ],
  [
    literally("maia connection list shows no enabled gw at the end of the run"),
    listedNow((result) => {
      item(result, "gw").name = "other";
    }),
  ],
  [
    literally(
      `maia connection list shows gw as ${ID} at revision 1 ${FINAL_OTHER}`,
    ),
    listedNow((result) => {
      item(result, "gw").revision = "1";
    }),
  ],
  [
    literally(
      `maia connection list shows gw as connection_other at revision 3 ${FINAL_OTHER}`,
    ),
    listedNow((result) => {
      item(result, "gw").connectionId = "connection_other";
    }),
  ],
  [
    literally("maia connection list shows the key at the end of the run"),
    listedNow((result) => {
      result.note = PLANTED;
    }),
  ],
  [
    literally("maia connection list shows the key at the end of the run"),
    listedNow((result) => {
      result.note = REPLAY_KEY;
    }),
  ],
  [
    literally("maia connection list did not answer"),
    [
      [
        "connection list",
        { body: { error: { code: "internal_error" }, ok: false }, status: 70 },
      ],
    ],
  ],
];

const NO_REPLAY_KEY = "the record names no other key the replay sent";

/** The record's own failures. @type {ReadonlyArray<Failure>} */
const recordFailures = [
  [
    literally("the record names no planted key"),
    [],
    changed((run) => {
      run.planted = "";
    }),
  ],
  [literally(NO_REPLAY_KEY), [], without("replayKey")],
  [
    literally(NO_REPLAY_KEY),
    [],
    changed((run) => {
      run.replayKey = run.planted;
    }),
  ],
  [
    literally("the record names no stand-in gateway on 127.0.0.1"),
    [],
    without("baseUrl"),
  ],
  [
    literally("the record names no stand-in gateway on 127.0.0.1"),
    [],
    changed((run) => {
      run.baseUrl = "https://gateway.example.com";
    }),
  ],
  [literally("the record holds no refusals"), [], without("refusals")],
];

/** Each change that must fail the verifier, with the reason it must give. @type {ReadonlyArray<Failure>} */
export const failures = [
  ...REFUSALS.flatMap(refusalFailures),
  ...createdFailures,
  ...replayedFailures,
  ...referencedFailures,
  ...listedFailures,
  ...shownFailures,
  ...modelsFailures,
  ...bearerFailures,
  ...stateFailures,
  ...finalFailures,
  ...recordFailures,
];
