import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { copied } from "../verifier-cases.mjs";

/**
 * The gateway-account verifier's cases. Its record and world
 * (`scripts/fixtures/bench-stories/gateway-account.json`) come by hand
 * from what the source prints: the CLI's `login/gateway.ts`,
 * `connection/commands.ts` and `command-line/emit/output.ts`, the
 * protocol's connection result schemas, and the Node's
 * `connection/mutations.ts`, `connection/application.ts` and
 * `connection/gateway/models.ts`. No canary run recorded them yet; a
 * `canary-verify` run with recording on replaces them. The failures change
 * the fields the verifier reads and no other, so they hold on whatever a
 * later run records.
 *
 * @typedef {import("../verifier-cases.mjs").Failure} Failure
 * @typedef {import("../verifier-cases.mjs").World} World
 * @typedef {Record<string, unknown>} Printed one command's `{ code, keyShown, stderr, stdout }`
 * @typedef {{ aggregateRevision?: unknown; commandId?: unknown; method?: unknown; target: { id?: unknown; type?: unknown } }} Receipt
 * @typedef {{ connectionId?: unknown; executor?: unknown; gateway: { baseUrl?: unknown; keyEnv?: unknown }; name?: unknown; revision?: unknown; state?: unknown }} Connection
 * @typedef {{ commandId?: unknown; connection: Connection; delivery?: unknown; items: Connection[]; keyCustody?: unknown; models?: unknown; note?: unknown; receipt: Receipt }} Result a command's result, as its body holds it
 * @typedef {{ result: { result: Result } }} Body
 * @typedef {"created" | "disabled" | "enabled" | "listed" | "models" | "referenced" | "replayed" | "shown" | "stale" | "taken"} Step
 * @typedef {Record<Step, Printed> & { baseUrl: unknown; gateway: { requests: Array<Record<string, unknown>>; served?: unknown }; planted: unknown; refusals: Record<string, Printed> }} Run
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
const INVALID =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host";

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
  [
    literally(`${what} printed the key`),
    [],
    replace({ stderr: refused(code, `${words} ${PLANTED}`) }),
  ],
  [literally(`${what} printed the key`), [], replace({ keyShown: true })],
  [
    literally(`the record holds no key check of ${what}`),
    [],
    replace({ keyShown: undefined }),
  ],
  [literally(`the record holds no run of ${what}`), [], remove()],
];

/** What the failures of one refusal say. @param {Refusal} refusal @returns {ReadonlyArray<Failure>} */
const refusalFailures = (refusal) => [
  ...exitFailures(refusal),
  ...bodyFailures(refusal),
];

/** The key planted in a success's output. @param {Step} key */
const leaked = (key) =>
  withResult(key, (result) => {
    result.note = PLANTED;
  });

/** The failures every successful step shares: its exit, its answer, the key, its run. @param {Step} key @param {string} what @returns {ReadonlyArray<Failure>} */
const answerFailures = (key, what) => [
  [literally(`${what} exited 1, not 0`), [], withRun(key, { code: 1 })],
  [
    literally(`${what} printed no answer on standard output (ok is not true)`),
    [],
    withRun(key, { stdout: "" }),
  ],
  [literally(`${what} printed the key`), [], leaked(key)],
  [literally(`${what} printed the key`), [], withRun(key, { keyShown: true })],
  [
    literally(`the record holds no key check of ${what}`),
    [],
    withRun(key, { keyShown: undefined }),
  ],
  [literally(`the record holds no run of ${what}`), [], without(key)],
];

/** The failure of a result's own command ID: another one, or none for a state change. @param {Step} key @param {Readonly<{ commandId: string; fixed: boolean; what: string }>} expected @returns {Failure} */
const commandFailure = (key, { commandId, fixed, what }) =>
  fixed
    ? [
        literally(`${what} answered command other-command, not ${commandId}`),
        [],
        withResult(key, (result) => {
          result.commandId = "other-command";
        }),
      ]
    : [
        literally(`${what} answered command undefined`),
        [],
        withResult(key, (result) =>
          Reflect.deleteProperty(result, "commandId"),
        ),
      ];

/**
 * The failures of a receipt's fields. A creation names its command ID;
 * a state change's comes from the CLI, so its own failure is a result
 * that names none.
 * @param {Step} key @param {Readonly<{ commandId: string; fixed: boolean; method: string; revision: string; what: string }>} expected @returns {ReadonlyArray<Failure>}
 */
const receiptIdFailures = (key, { commandId, fixed, what }) => [
  [
    literally(`${what} answered with no receipt`),
    [],
    withResult(key, (result) => Reflect.deleteProperty(result, "receipt")),
  ],
  commandFailure(key, { commandId, fixed, what }),
  [
    literally(
      `the receipt of ${what} names command other-command, not ${commandId}`,
    ),
    [],
    withResult(key, (result) => {
      result.receipt.commandId = "other-command";
    }),
  ],
];

/** The failures of a receipt's method, target and revision. @param {Step} key @param {Readonly<{ method: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const receiptFieldFailures = (key, { method, what }) => [
  [
    literally(
      `the receipt of ${what} names method connection.create, not ${method}`,
    ),
    [],
    withResult(key, (result) => {
      result.receipt.method = "connection.create";
    }),
  ],
  [
    literally(`the receipt of ${what} names another target`),
    [],
    withResult(key, (result) => {
      result.receipt.target.type = "session";
    }),
  ],
  [
    literally(`the receipt of ${what} names another target`),
    [],
    withResult(key, (result) => {
      result.receipt.target.id = "connection_other";
    }),
  ],
];

/** The failures of the revision a receipt and its result name. @param {Step} key @param {Readonly<{ revision: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const revisionFailures = (key, { revision, what }) => [
  [
    literally(
      `${what} left revision ${revision} with a receipt at 9, not ${revision}`,
    ),
    [],
    withResult(key, (result) => {
      result.receipt.aggregateRevision = "9";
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

/** Every failure of a receipt. @param {Step} key @param {Readonly<{ commandId: string; fixed: boolean; method: string; revision: string; what: string }>} expected @returns {ReadonlyArray<Failure>} */
const receiptFailures = (key, expected) => [
  ...receiptIdFailures(key, expected),
  ...receiptFieldFailures(key, expected),
  ...revisionFailures(key, expected),
];

const CREATED = "the first maia login gateway";
const REPLAYED = "maia login gateway again with the same command ID";
const REFERENCED = "maia login gateway with --api-key-env";

/** The creations' failures. @type {ReadonlyArray<Failure>} */
const creationFailures = [
  ...answerFailures("created", CREATED),
  [
    literally(`${CREATED} made a Connection of executor codex, not gateway`),
    [],
    withResult("created", (result) => {
      result.connection.executor = "codex";
    }),
  ],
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
    literally(`${CREATED} reports key custody kept, not stored`),
    [],
    withResult("created", (result) => {
      result.keyCustody = "kept";
    }),
  ],
  ...receiptFailures("created", {
    commandId: "gateway-account-create-1",
    fixed: true,
    method: "connection.gateway.create",
    revision: "1",
    what: CREATED,
  }),
  ...answerFailures("replayed", REPLAYED),
  [
    literally(
      `${REPLAYED} answered Connection connection_other, not the first one's`,
    ),
    [],
    withResult("replayed", (result) => {
      result.connection.connectionId = "connection_other";
    }),
  ],
  [
    literally(`${REPLAYED} answered delivery new, not duplicate`),
    [],
    withResult("replayed", (result) => {
      result.delivery = "new";
    }),
  ],
  [
    literally(`${REPLAYED} reports key custody stored, not kept`),
    [],
    withResult("replayed", (result) => {
      result.keyCustody = "stored";
    }),
  ],
  ...answerFailures("referenced", REFERENCED),
  [
    literally(
      `${REFERENCED} shows key variable undefined, not MAIA_GATEWAY_API_KEY_TEAM_B`,
    ),
    [],
    withResult("referenced", (result) =>
      Reflect.deleteProperty(result.connection.gateway, "keyEnv"),
    ),
  ],
  [
    literally(`${REFERENCED} reports key custody stored, not referenced`),
    [],
    withResult("referenced", (result) => {
      result.keyCustody = "stored";
    }),
  ],
];

const LISTED = "maia connection list";
const SHOWN = "maia connection show gw";
const MODELS = "maia connection models list --connection gw";

/** The item named `name` in a list result. @param {Result} result @param {string} name @returns {Connection} */
const item = (result, name) =>
  result.items.find((each) => each.name === name) ?? { gateway: {} };

/** The reads' failures. @type {ReadonlyArray<Failure>} */
const readFailures = [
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
  ...answerFailures("shown", SHOWN),
  [
    literally(`${SHOWN} showed team-b, not gw`),
    [],
    withResult("shown", (result) => {
      result.connection.name = "team-b";
    }),
  ],
  [
    literally(
      `${SHOWN} shows the base URL as https://gateway.example.com, not the stand-in's`,
    ),
    [],
    withResult("shown", (result) => {
      result.connection.gateway.baseUrl = "https://gateway.example.com";
    }),
  ],
  ...answerFailures("models", MODELS),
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
    literally("the record names no models the stand-in gateway served"),
    [],
    changed((run) => {
      run.gateway.served = [];
    }),
  ],
  [
    literally("the record names no models the stand-in gateway served"),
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

/** The stand-in's log failures. @type {ReadonlyArray<Failure>} */
const bearerFailures = [
  [literally(NO_BEARER), [], withRequest({ keyMatched: false })],
  [literally(NO_BEARER), [], withRequest({ scheme: "Basic" })],
  [literally(NO_BEARER), [], withRequest({ path: "/models" })],
  [literally(NO_BEARER), [], withRequest({ method: "POST" })],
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

/** The command ID the CLI gave a recorded state change. @param {Step} key */
const commandIdOf = (key) => {
  const body = /** @type {Body} */ (JSON.parse(String(healthy[key].stdout)));
  return String(body.result.result.commandId);
};

const DISABLED = "maia connection disable gw --expected-revision 1";
const ENABLED = "maia connection enable gw --expected-revision 2";

/** The state changes' failures. @type {ReadonlyArray<Failure>} */
const stateFailures = [
  ...answerFailures("disabled", DISABLED),
  [
    literally(`${DISABLED} left gw enabled, not disabled`),
    [],
    withResult("disabled", (result) => {
      result.connection.state = "enabled";
    }),
  ],
  ...receiptFailures("disabled", {
    commandId: commandIdOf("disabled"),
    fixed: false,
    method: "connection.state.set",
    revision: "2",
    what: DISABLED,
  }),
  ...answerFailures("enabled", ENABLED),
  [
    literally(`${ENABLED} left gw disabled, not enabled`),
    [],
    withResult("enabled", (result) => {
      result.connection.state = "disabled";
    }),
  ],
  ...receiptFailures("enabled", {
    commandId: commandIdOf("enabled"),
    fixed: false,
    method: "connection.state.set",
    revision: "3",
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

/** The final read's and the record's own failures. @type {ReadonlyArray<Failure>} */
const endFailures = [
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
    literally("maia connection list shows the key at the end of the run"),
    listedNow((result) => {
      result.note = PLANTED;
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
  [
    literally("the record names no planted key"),
    [],
    changed((run) => {
      run.planted = "";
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
  ...creationFailures,
  ...readFailures,
  ...bearerFailures,
  ...stateFailures,
  ...endFailures,
];
