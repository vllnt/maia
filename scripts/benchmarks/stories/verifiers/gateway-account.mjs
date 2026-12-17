import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): what each
 * `maia --json` command printed, scrubbed, with whether either stream held
 * a fake key before the scrub; the stand-in gateway's base URL, the models
 * it served and what it saw of each request; the planted key and the other
 * key the replay sent. The verifier checks `maia login gateway` refuses
 * seven bad inputs, six of them naming the stand-in, creates `gw` with a
 * receipt, replays the same command ID sent with another key, refuses the
 * name under another, and adds a key by variable; that the list and show
 * give the same Connection and its base URL and never a key; that the
 * models read was the one request the stand-in saw, with the first key as
 * a bearer token, so no refusal or creation reached it and the replay kept
 * the first key; that disable and enable advance `gw`'s revision with
 * receipts while the Node refuses a stale revision; and, reading the list again,
 * that `gw` ends enabled at the revision the changes left.
 * @typedef {Readonly<{ code?: unknown; keyShown?: unknown; stderr?: unknown; stdout?: unknown }>} Printed
 * @typedef {Readonly<{ keyMatched?: unknown; method?: unknown; path?: unknown; scheme?: unknown }>} Request
 * @typedef {Readonly<Record<string, unknown>>} Fields
 * @typedef {Fields & Readonly<{ connectionId?: unknown; executor?: unknown; gateway?: Fields; name?: unknown; revision?: unknown; state?: unknown }>} Connection
 * @typedef {Readonly<{ connection?: Connection; connectionId?: unknown; commandId?: unknown; delivery?: unknown; error?: Fields; items?: unknown; keyCustody?: unknown; models?: unknown; receipt?: Fields & Readonly<{ target?: Fields }> }>} Reading
 * @typedef {"created" | "disabled" | "enabled" | "listed" | "models" | "referenced" | "replayed" | "shown" | "stale" | "taken"} Step
 * @typedef {Readonly<Partial<Record<Step, Printed>> & { baseUrl?: unknown; gateway?: Readonly<{ requests?: unknown; served?: unknown }>; planted?: unknown; refusals?: Readonly<Record<string, Printed | undefined>>; replayKey?: unknown }>} Run
 * @typedef {ReadonlyArray<string>} Keys the planted key and the replay's, neither of which any command may print
 */

/** `EXIT_USAGE` of the CLI's `output.ts`: where `invalid_argument` exits. */
const EXIT_USAGE = 64;
/** `EXIT_SOFTWARE` of the CLI's `output.ts`: where a refusal outside its named sets exits. */
const EXIT_REFUSED = 70;
/** `EXIT_TEMPORARY` of the CLI's `output.ts`: where a retryable error exits. */
const EXIT_TEMPORARY = 75;

/** The command IDs the runner gives each mutation (`COMMAND_IDS` of the runner). */
const COMMAND_IDS = {
  disabled: "gateway-account-disable-1",
  enabled: "gateway-account-enable-1",
  referenced: "gateway-account-create-3",
  same: "gateway-account-create-1",
};
/** The base URL of the account whose key a variable holds. */
const REMOTE = "https://gateway.example.com";
const CREATE = "connection.gateway.create";
const STATE_SET = "connection.state.set";
/** `INVALID_GATEWAY` of the CLI's `login/gateway.ts`: its start. */
const INVALID =
  "Invalid gateway: '--base-url' must be https, or http to a loopback host";

/**
 * Each refusal the CLI gives before it sends a request (`readGatewayLogin`
 * and `gatewayParameters` of `login/gateway.ts`, reported as
 * `invalid_argument`): its key in the record, how a failure names it and
 * the words its message holds.
 * @type {ReadonlyArray<readonly [string, string, string]>}
 */
const REFUSALS = [
  [
    "versionPath",
    "a base URL that ends in /v1",
    "Leave '/v1' out of '--base-url'",
  ],
  [
    "bothSources",
    "a key on standard input and by variable at once",
    "not both",
  ],
  ["query", "a base URL with a query", INVALID],
  ["remoteHttp", "an http base URL off the loopback", INVALID],
  ["variable", "a key variable outside MAIA_GATEWAY_API_KEY", INVALID],
  ["shortKey", "a key of seven characters", INVALID],
  ["name", "a name with an upper-case letter", INVALID],
];

/** The runner's record. @returns {Run} */
const recorded = () => {
  const path = environment("MAIA_BENCH_EXPECTED");
  if (path === undefined) unsupported("the runner recorded no gateway run");
  const run = /** @type {Run} */ (JSON.parse(readFileSync(path, "utf8")));
  return run;
};

/** A CLI body, or nothing when the text holds none. @param {unknown} text @returns {Fields | undefined} */
const bodyOf = (text) => {
  try {
    const body = /** @type {Fields} */ (JSON.parse(String(text)));
    return body;
  } catch {
    return;
  }
};

/** What a CLI body reports, inside the command's own result. @param {Fields | undefined} body @returns {Reading} */
const readingOf = (body) => {
  const outer = /** @type {Fields | undefined} */ (body?.result);
  return /** @type {Reading} */ (outer?.result ?? outer ?? {});
};

/** A string with at least one character. @param {unknown} value @returns {value is string} */
const named = (value) => typeof value === "string" && value !== "";

/** The recorded run of one command. @param {Printed | undefined} printed @param {string} what @returns {Printed} */
const runOf = (printed, what) => {
  expect(printed !== undefined, `the record holds no run of ${what}`);
  return printed;
};

/** Neither stream held a key, before or after the scrub. @param {Printed} printed @param {Keys} keys @param {string} what */
const expectNoKey = (printed, keys, what) => {
  expect(
    typeof printed.keyShown === "boolean",
    `the record holds no key check of ${what}`,
  );
  expect(
    !printed.keyShown &&
      keys.every(
        (key) =>
          !String(printed.stdout).includes(key) &&
          !String(printed.stderr).includes(key),
      ),
    `${what} printed the key`,
  );
};

/** A refusal: its exit, nothing on standard output, ok false, its code and words on standard error. @param {Printed} printed @param {Readonly<{ code: string; exit: number; what: string; words: string }>} refusal */
const expectRefusal = (printed, { code, exit, what, words }) => {
  expect(
    printed.code === exit,
    `${what} exited ${String(printed.code)}, not ${String(exit)}`,
  );
  expect(
    typeof printed.stdout === "string",
    `the record holds no standard output of ${what}`,
  );
  expect(
    printed.stdout === "",
    `${what} printed ${JSON.stringify(printed.stdout)} on standard output, where a refusal prints nothing`,
  );
  const body = bodyOf(printed.stderr);
  expect(
    body?.ok === false,
    `${what} printed no refusal on standard error (ok is not false)`,
  );
  const error = /** @type {Fields | undefined} */ (body.error);
  expect(
    error?.code === code,
    `${what} refused with ${String(error?.code)}, not ${code}`,
  );
  const message = String(error.message);
  expect(
    message.includes(words),
    `${what} refused with "${message}", which does not say "${words}"`,
  );
};

/** A command that succeeded, and what it reports. @param {Printed} printed @param {string} what */
const answered = (printed, what) => {
  expect(printed.code === 0, `${what} exited ${String(printed.code)}, not 0`);
  const body = bodyOf(printed.stdout);
  expect(
    body?.ok === true,
    `${what} printed no answer on standard output (ok is not true)`,
  );
  return readingOf(body);
};

/**
 * A Connection with an ID (the one `id` names, when given), its name and
 * the gateway executor.
 * @param {Connection | undefined} connection @param {Readonly<{ id?: string; name: string; what: string }>} expected
 * @returns {Connection} the Connection checked
 */
const expectConnection = (connection, { id, name, what }) => {
  expect(
    named(connection?.connectionId) &&
      (id === undefined || connection.connectionId === id),
    `${what} answered Connection ${String(connection?.connectionId)}, not ${id ?? "one with an ID"}`,
  );
  expect(
    connection.name === name,
    `${what} answered a Connection named ${String(connection.name)}, not ${name}`,
  );
  expect(
    connection.executor === "gateway",
    `${what} answered a Connection of executor ${String(connection.executor)}, not gateway`,
  );
  return connection;
};

/** A receipt that names the command, as the result does, and succeeded. @param {Reading} reading @param {Readonly<{ commandId: string; what: string }>} expected */
const expectReceiptCommand = (reading, { commandId, what }) => {
  const { receipt } = reading;
  expect(receipt !== undefined, `${what} answered with no receipt`);
  expect(
    reading.commandId === commandId,
    `${what} answered command ${String(reading.commandId)}, not ${commandId}`,
  );
  expect(
    receipt.commandId === commandId,
    `the receipt of ${what} names command ${String(receipt.commandId)}, not ${commandId}`,
  );
  expect(
    receipt.state === "succeeded",
    `the receipt of ${what} is ${String(receipt.state)}, not succeeded`,
  );
};

/**
 * A receipt that names the command, its method, the Connection and the
 * revision it left (`receiptMatches` of the protocol's
 * `connection/result-effect-schema.ts`).
 * @param {Reading} reading @param {Readonly<{ commandId: string; method: string; revision: string; what: string }>} expected
 */
const expectReceipt = (reading, { commandId, method, revision, what }) => {
  expectReceiptCommand(reading, { commandId, what });
  const { connection, receipt = {} } = reading;
  expect(
    receipt.method === method,
    `the receipt of ${what} names method ${String(receipt.method)}, not ${method}`,
  );
  expect(
    receipt.target?.type === "connection" &&
      named(receipt.target.id) &&
      receipt.target.id === connection?.connectionId,
    `the receipt of ${what} names another target than the Connection`,
  );
  expect(
    receipt.aggregateRevision === revision && connection?.revision === revision,
    `${what} left revision ${String(connection?.revision)} with a receipt at ${String(receipt.aggregateRevision)}, not ${revision}`,
  );
};

/** Each refusal of `maia login gateway`. @param {Run} run @param {Keys} keys */
const checkRefusals = (run, keys) => {
  expect(run.refusals !== undefined, "the record holds no refusals");
  REFUSALS.forEach(([key, shape, words]) => {
    const what = `maia login gateway with ${shape}`;
    const printed = runOf(run.refusals?.[key], what);
    expectRefusal(printed, {
      code: "invalid_argument",
      exit: EXIT_USAGE,
      what,
      words,
    });
    expectNoKey(printed, keys, what);
  });
};

/** A creation's delivery and key custody. @param {Reading} reading @param {Readonly<{ custody: string; delivery: string; what: string }>} expected */
const expectDelivery = (reading, { custody, delivery, what }) => {
  expect(
    reading.delivery === delivery,
    `${what} answered delivery ${String(reading.delivery)}, not ${delivery}`,
  );
  expect(
    reading.keyCustody === custody,
    `${what} reports key custody ${String(reading.keyCustody)}, not ${custody}`,
  );
};

/** `gw` created with the key on standard input. @param {Run} run @param {Keys} keys @returns {string} its Connection ID */
const checkCreated = (run, keys) => {
  const what = "the first maia login gateway";
  const printed = runOf(run.created, what);
  const reading = answered(printed, what);
  const connection = reading.connection ?? {};
  expectConnection(connection, { name: "gw", what });
  expect(
    connection.gateway?.baseUrl === run.baseUrl,
    `${what} recorded base URL ${String(connection.gateway?.baseUrl)}, not the stand-in's`,
  );
  expect(
    connection.state === "enabled",
    `${what} left gw ${String(connection.state)}, not enabled`,
  );
  expectDelivery(reading, { custody: "stored", delivery: "new", what });
  expectReceipt(reading, {
    commandId: COMMAND_IDS.same,
    method: CREATE,
    revision: "1",
    what,
  });
  expectNoKey(printed, keys, what);
  return String(connection.connectionId);
};

/** The same command with another key replays the first and keeps its key. @param {Run} run @param {Keys} keys @param {string} id */
const checkReplayed = (run, keys, id) => {
  const what = "maia login gateway again with the same command ID";
  const printed = runOf(run.replayed, what);
  const reading = answered(printed, what);
  expectConnection(reading.connection, { id, name: "gw", what });
  expectDelivery(reading, { custody: "kept", delivery: "duplicate", what });
  expectReceipt(reading, {
    commandId: COMMAND_IDS.same,
    method: CREATE,
    revision: "1",
    what,
  });
  expectNoKey(printed, keys, what);
};

/** The Node refuses `gw` under another command ID: a Connection holds the name. @param {Run} run @param {Keys} keys */
const checkTaken = (run, keys) => {
  const what = "maia login gateway for gw under another command ID";
  const printed = runOf(run.taken, what);
  expectRefusal(printed, {
    code: "storage_conflict",
    exit: EXIT_REFUSED,
    what,
    words: "A connection with this name",
  });
  expectNoKey(printed, keys, what);
};

/** The account whose key a Node variable holds shows the variable's name alone. @param {Run} run @param {Keys} keys */
const checkReferenced = (run, keys) => {
  const what = "maia login gateway with --api-key-env";
  const printed = runOf(run.referenced, what);
  const reading = answered(printed, what);
  const connection = expectConnection(reading.connection, {
    name: "team-b",
    what,
  });
  expect(
    connection.gateway?.baseUrl === REMOTE,
    `${what} recorded base URL ${String(connection.gateway?.baseUrl)}, not ${REMOTE}`,
  );
  const keyEnvironment = connection.gateway.keyEnv;
  expect(
    keyEnvironment === "MAIA_GATEWAY_API_KEY_TEAM_B",
    `${what} shows key variable ${String(keyEnvironment)}, not MAIA_GATEWAY_API_KEY_TEAM_B`,
  );
  expectDelivery(reading, { custody: "referenced", delivery: "new", what });
  expectReceipt(reading, {
    commandId: COMMAND_IDS.referenced,
    method: CREATE,
    revision: "1",
    what,
  });
  expectNoKey(printed, keys, what);
};

/** The Connections named `name` a list holds. @param {Reading} reading @param {string} name @returns {ReadonlyArray<Connection>} */
const itemsNamed = (reading, name) => {
  const items = /** @type {ReadonlyArray<Connection>} */ (
    Array.isArray(reading.items) ? reading.items : []
  );
  return items.filter((item) => item.name === name);
};

/** The list holds one `gw` with the stand-in's base URL, and `team-b` by variable. @param {Run} run @param {Keys} keys @param {string} id */
const checkListed = (run, keys, id) => {
  const what = "maia connection list";
  const printed = runOf(run.listed, what);
  const reading = answered(printed, what);
  const gw = itemsNamed(reading, "gw");
  expect(
    gw.length === 1,
    `${what} holds ${String(gw.length)} Connections named gw, not one`,
  );
  expect(
    gw[0]?.connectionId === id,
    `${what} holds gw as another Connection than the one created`,
  );
  expect(
    gw[0]?.gateway?.baseUrl === run.baseUrl,
    `${what} shows gw's base URL as ${String(gw[0]?.gateway?.baseUrl)}, not the stand-in's`,
  );
  const teamB = itemsNamed(reading, "team-b")[0]?.gateway?.keyEnv;
  expect(
    teamB === "MAIA_GATEWAY_API_KEY_TEAM_B",
    `${what} shows team-b's key variable as ${String(teamB)}`,
  );
  expectNoKey(printed, keys, what);
};

/** `connection show gw` shows the Connection created, with the stand-in's base URL. @param {Run} run @param {Keys} keys @param {string} id */
const checkShown = (run, keys, id) => {
  const what = "maia connection show gw";
  const printed = runOf(run.shown, what);
  const connection = expectConnection(answered(printed, what).connection, {
    id,
    name: "gw",
    what,
  });
  expect(
    connection.gateway?.baseUrl === run.baseUrl,
    `${what} shows the base URL as ${String(connection.gateway?.baseUrl)}, not the stand-in's`,
  );
  expectNoKey(printed, keys, what);
};

/** Each model the stand-in served, each with an ID. @param {Run} run @returns {ReadonlyArray<string>} */
const servedOf = (run) => {
  const served = run.gateway?.served;
  expect(
    Array.isArray(served) && served.length > 0 && served.every(named),
    "the record names no models the stand-in gateway served",
  );
  return served;
};

/** The models read of `gw` printed the stand-in's models. @param {Run} run @param {Keys} keys @param {string} id */
const checkModels = (run, keys, id) => {
  const what = "maia connection models list --connection gw";
  const served = servedOf(run);
  const printed = runOf(run.models, what);
  const reading = answered(printed, what);
  expect(
    reading.connectionId === id,
    `${what} listed the models of Connection ${String(reading.connectionId)}, not gw's`,
  );
  const { models } = reading;
  const ids = Array.isArray(models)
    ? /** @type {ReadonlyArray<Fields>} */ (models).map((model) => model.id)
    : [];
  expect(
    ids.every(named) && JSON.stringify(ids) === JSON.stringify(served),
    `${what} listed ${JSON.stringify(ids)}, not the stand-in's ${JSON.stringify(served)}`,
  );
  expectNoKey(printed, keys, what);
};

/**
 * The stand-in saw one request, the models read: `GET /v1/models` with the
 * planted key as a bearer token. A refusal or creation that reached it, or
 * a replay that replaced the key, fails.
 * @param {Run} run
 */
const checkBearer = (run) => {
  const requests = run.gateway?.requests;
  expect(
    Array.isArray(requests) && requests.length > 0,
    "the stand-in gateway recorded no request",
  );
  expect(
    requests.length === 1,
    `the stand-in gateway saw ${String(requests.length)} requests, where the models read is the one it may see`,
  );
  expect(
    requests.every((request) => {
      const { keyMatched, method, path, scheme } = /** @type {Request} */ (
        request
      );
      return (
        method === "GET" &&
        path === "/v1/models" &&
        scheme === "Bearer" &&
        keyMatched === true
      );
    }),
    "the stand-in gateway saw no GET /v1/models with the key as a bearer token",
  );
};

/** One state change of `gw`: its new state, revision and receipt. @param {Printed | undefined} recordedRun @param {Readonly<{ commandId: string; id: string; keys: Keys; revision: string; state: string; what: string }>} expected */
const checkState = (
  recordedRun,
  { commandId, id, keys, revision, state, what },
) => {
  const printed = runOf(recordedRun, what);
  const reading = answered(printed, what);
  expectConnection(reading.connection, { id, name: "gw", what });
  expect(
    reading.connection?.state === state,
    `${what} left gw ${String(reading.connection?.state)}, not ${state}`,
  );
  expectReceipt(reading, { commandId, method: STATE_SET, revision, what });
  expectNoKey(printed, keys, what);
};

/** Disable at revision 1, a stale disable refused, enable at revision 2. @param {Run} run @param {Keys} keys @param {string} id */
const checkStates = (run, keys, id) => {
  checkState(run.disabled, {
    commandId: COMMAND_IDS.disabled,
    id,
    keys,
    revision: "2",
    state: "disabled",
    what: "maia connection disable gw --expected-revision 1",
  });
  const what = "maia connection disable gw again at the stale revision 1";
  const stale = runOf(run.stale, what);
  expectRefusal(stale, {
    code: "storage_conflict",
    exit: EXIT_TEMPORARY,
    what,
    words: "changed since the expected revision",
  });
  expectNoKey(stale, keys, what);
  checkState(run.enabled, {
    commandId: COMMAND_IDS.enabled,
    id,
    keys,
    revision: "3",
    state: "enabled",
    what: "maia connection enable gw --expected-revision 2",
  });
};

/** The list read now: the `gw` created, enabled at revision 3, no key. @param {Keys} keys @param {string} id */
const checkFinal = (keys, id) => {
  const reading = /** @type {Reading} */ (read("connection", "list"));
  const gw = itemsNamed(reading, "gw");
  expect(
    gw.length === 1 && gw[0]?.state === "enabled",
    "maia connection list shows no enabled gw at the end of the run",
  );
  expect(
    gw[0]?.connectionId === id && gw[0].revision === "3",
    `maia connection list shows gw as ${String(gw[0]?.connectionId)} at revision ${String(gw[0]?.revision)} at the end of the run, not the one created at revision 3`,
  );
  expect(
    keys.every((key) => !JSON.stringify(reading).includes(key)),
    "maia connection list shows the key at the end of the run",
  );
};

/** The keys the record names: the planted one and the replay's, which differ. @param {Run} run @returns {Keys} */
const keysOf = ({ planted, replayKey }) => {
  expect(named(planted), "the record names no planted key");
  expect(
    named(replayKey) && replayKey !== planted,
    "the record names no other key the replay sent",
  );
  return [planted, replayKey];
};

verify(import.meta.url, () => {
  const run = recorded();
  const keys = keysOf(run);
  expect(
    typeof run.baseUrl === "string" &&
      /^http:\/\/127\.0\.0\.1:\d+$/u.test(run.baseUrl),
    "the record names no stand-in gateway on 127.0.0.1",
  );
  checkRefusals(run, keys);
  const id = checkCreated(run, keys);
  checkReplayed(run, keys, id);
  checkTaken(run, keys);
  checkReferenced(run, keys);
  checkListed(run, keys, id);
  checkShown(run, keys, id);
  checkModels(run, keys, id);
  checkBearer(run);
  checkStates(run, keys, id);
  checkFinal(keys, id);
});
