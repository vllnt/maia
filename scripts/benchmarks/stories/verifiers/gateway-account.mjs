import { readFileSync } from "node:fs";

import { environment, expect, read, unsupported, verify } from "../verify.mjs";

/**
 * What the runner recorded (`MAIA_BENCH_EXPECTED`, a JSON file): what each
 * `maia --json` command printed, scrubbed, with whether either stream held
 * a fake key before the scrub; the stand-in gateway's base URL, the models
 * it served and what it saw of each request; and the planted key. The
 * verifier checks `maia login gateway` refuses seven bad inputs before any
 * request, creates `gw` with a receipt, replays the same command ID,
 * refuses the name under another, and adds a key by variable; that the
 * list and show give the base URL and never the key; that the models read
 * reached the stand-in with the key as a bearer token; that disable and
 * enable advance the revision with receipts while a stale revision is
 * refused; and, reading the list again, that `gw` ends enabled.
 * @typedef {Readonly<{ code?: unknown; keyShown?: unknown; stderr?: unknown; stdout?: unknown }>} Printed
 * @typedef {Readonly<{ keyMatched?: unknown; method?: unknown; path?: unknown; scheme?: unknown }>} Request
 * @typedef {Readonly<Record<string, unknown>>} Fields
 * @typedef {Readonly<{ connection?: Fields & Readonly<{ connectionId?: unknown; gateway?: Fields; revision?: unknown; state?: unknown }>; commandId?: unknown; delivery?: unknown; error?: Fields; items?: unknown; keyCustody?: unknown; models?: unknown; receipt?: Fields & Readonly<{ target?: Fields }> }>} Reading
 * @typedef {"created" | "disabled" | "enabled" | "listed" | "models" | "referenced" | "replayed" | "shown" | "stale" | "taken"} Step
 * @typedef {Readonly<Partial<Record<Step, Printed>> & { baseUrl?: unknown; gateway?: Readonly<{ requests?: unknown; served?: unknown }>; planted?: unknown; refusals?: Readonly<Record<string, Printed | undefined>> }>} Run
 */

/** `EXIT_USAGE` of the CLI's `output.ts`: where `invalid_argument` exits. */
const EXIT_USAGE = 64;
/** `EXIT_SOFTWARE` of the CLI's `output.ts`: where a refusal outside its named sets exits. */
const EXIT_REFUSED = 70;
/** `EXIT_TEMPORARY` of the CLI's `output.ts`: where a retryable error exits. */
const EXIT_TEMPORARY = 75;

/** The command ID the runner gives the first creation of `gw` and its replay. */
const COMMAND_ID = "gateway-account-create-1";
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

/** The recorded run of one command. @param {Printed | undefined} printed @param {string} what @returns {Printed} */
const runOf = (printed, what) => {
  expect(printed !== undefined, `the record holds no run of ${what}`);
  return printed;
};

/** Neither stream held the planted key, before or after the scrub. @param {Printed} printed @param {string} planted @param {string} what */
const expectNoKey = (printed, planted, what) => {
  expect(
    typeof printed.keyShown === "boolean",
    `the record holds no key check of ${what}`,
  );
  expect(
    !printed.keyShown &&
      !String(printed.stdout).includes(planted) &&
      !String(printed.stderr).includes(planted),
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
 * A receipt that names the command, its method, the Connection and the
 * revision it left (`receiptMatches` of the protocol's
 * `connection/result-effect-schema.ts`).
 * @param {Reading} reading @param {Readonly<{ commandId: unknown; method: string; revision: string; what: string }>} expected
 */
const expectReceipt = (reading, { commandId, method, revision, what }) => {
  const { connection, receipt } = reading;
  expect(receipt !== undefined, `${what} answered with no receipt`);
  expect(
    typeof commandId === "string" && reading.commandId === commandId,
    `${what} answered command ${String(reading.commandId)}, not ${String(commandId)}`,
  );
  expect(
    receipt.commandId === commandId,
    `the receipt of ${what} names command ${String(receipt.commandId)}, not ${commandId}`,
  );
  expect(
    receipt.method === method,
    `the receipt of ${what} names method ${String(receipt.method)}, not ${method}`,
  );
  expect(
    receipt.target?.type === "connection" &&
      receipt.target.id === connection?.connectionId,
    `the receipt of ${what} names another target than the Connection`,
  );
  expect(
    receipt.aggregateRevision === revision && connection?.revision === revision,
    `${what} left revision ${String(connection?.revision)} with a receipt at ${String(receipt.aggregateRevision)}, not ${revision}`,
  );
};

/** Each refusal of `maia login gateway`. @param {Run} run @param {string} planted */
const checkRefusals = (run, planted) => {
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
    expectNoKey(printed, planted, what);
  });
};

/** `gw` created with the key on standard input. @param {Run} run @param {string} planted @returns {string} its Connection ID */
const checkCreated = (run, planted) => {
  const what = "the first maia login gateway";
  const printed = runOf(run.created, what);
  const reading = answered(printed, what);
  const connection = reading.connection ?? {};
  expect(
    connection.executor === "gateway",
    `${what} made a Connection of executor ${String(connection.executor)}, not gateway`,
  );
  expect(
    connection.gateway?.baseUrl === run.baseUrl,
    `${what} recorded base URL ${String(connection.gateway?.baseUrl)}, not the stand-in's`,
  );
  expect(
    reading.keyCustody === "stored",
    `${what} reports key custody ${String(reading.keyCustody)}, not stored`,
  );
  expectReceipt(reading, {
    commandId: COMMAND_ID,
    method: "connection.gateway.create",
    revision: "1",
    what,
  });
  expectNoKey(printed, planted, what);
  return String(connection.connectionId);
};

/** The same command again replays the first, and keeps the stored key. @param {Run} run @param {string} planted @param {string} id */
const checkReplayed = (run, planted, id) => {
  const what = "maia login gateway again with the same command ID";
  const printed = runOf(run.replayed, what);
  const reading = answered(printed, what);
  expect(
    reading.connection?.connectionId === id,
    `${what} answered Connection ${String(reading.connection?.connectionId)}, not the first one's`,
  );
  expect(
    reading.delivery === "duplicate",
    `${what} answered delivery ${String(reading.delivery)}, not duplicate`,
  );
  expect(
    reading.keyCustody === "kept",
    `${what} reports key custody ${String(reading.keyCustody)}, not kept`,
  );
  expectNoKey(printed, planted, what);
};

/** The Node refuses `gw` under another command ID: a Connection holds the name. @param {Run} run @param {string} planted */
const checkTaken = (run, planted) => {
  const what = "maia login gateway for gw under another command ID";
  const printed = runOf(run.taken, what);
  expectRefusal(printed, {
    code: "storage_conflict",
    exit: EXIT_REFUSED,
    what,
    words: "A connection with this name",
  });
  expectNoKey(printed, planted, what);
};

/** The account whose key a Node variable holds shows the variable's name alone. @param {Run} run @param {string} planted */
const checkReferenced = (run, planted) => {
  const what = "maia login gateway with --api-key-env";
  const printed = runOf(run.referenced, what);
  const reading = answered(printed, what);
  const keyEnvironment = reading.connection?.gateway?.keyEnv;
  expect(
    keyEnvironment === "MAIA_GATEWAY_API_KEY_TEAM_B",
    `${what} shows key variable ${String(keyEnvironment)}, not MAIA_GATEWAY_API_KEY_TEAM_B`,
  );
  expect(
    reading.keyCustody === "referenced",
    `${what} reports key custody ${String(reading.keyCustody)}, not referenced`,
  );
  expectNoKey(printed, planted, what);
};

/** The Connections named `name` a list holds. @param {Reading} reading @param {string} name @returns {ReadonlyArray<NonNullable<Reading["connection"]>>} */
const named = (reading, name) => {
  const items =
    /** @type {ReadonlyArray<NonNullable<Reading["connection"]>>} */ (
      Array.isArray(reading.items) ? reading.items : []
    );
  return items.filter((item) => item.name === name);
};

/** The list holds one `gw` with the stand-in's base URL, and `team-b` by variable. @param {Run} run @param {string} planted @param {string} id */
const checkListed = (run, planted, id) => {
  const what = "maia connection list";
  const printed = runOf(run.listed, what);
  const reading = answered(printed, what);
  const gw = named(reading, "gw");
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
  const teamB = named(reading, "team-b")[0]?.gateway?.keyEnv;
  expect(
    teamB === "MAIA_GATEWAY_API_KEY_TEAM_B",
    `${what} shows team-b's key variable as ${String(teamB)}`,
  );
  expectNoKey(printed, planted, what);
};

/** `connection show gw` shows the stand-in's base URL. @param {Run} run @param {string} planted */
const checkShown = (run, planted) => {
  const what = "maia connection show gw";
  const printed = runOf(run.shown, what);
  const connection = answered(printed, what).connection;
  expect(
    connection?.name === "gw",
    `${what} showed ${String(connection?.name)}, not gw`,
  );
  expect(
    connection.gateway?.baseUrl === run.baseUrl,
    `${what} shows the base URL as ${String(connection.gateway?.baseUrl)}, not the stand-in's`,
  );
  expectNoKey(printed, planted, what);
};

/** The models read printed the stand-in's models. @param {Run} run @param {string} planted */
const checkModels = (run, planted) => {
  const what = "maia connection models list --connection gw";
  const served = run.gateway?.served;
  expect(
    Array.isArray(served) && served.length > 0,
    "the record names no models the stand-in gateway served",
  );
  const printed = runOf(run.models, what);
  const listed = answered(printed, what).models;
  const ids = Array.isArray(listed)
    ? /** @type {ReadonlyArray<Fields>} */ (listed).map((model) => model.id)
    : [];
  expect(
    JSON.stringify(ids) === JSON.stringify(served),
    `${what} listed ${JSON.stringify(ids)}, not the stand-in's ${JSON.stringify(served)}`,
  );
  expectNoKey(printed, planted, what);
};

/** The stand-in saw `GET /v1/models` with the planted key as a bearer token. @param {Run} run */
const checkBearer = (run) => {
  const requests = run.gateway?.requests;
  expect(
    Array.isArray(requests) && requests.length > 0,
    "the stand-in gateway recorded no request",
  );
  expect(
    requests.some((request) => {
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

/** One state change: its new state, revision and receipt. @param {Printed | undefined} recordedRun @param {Readonly<{ planted: string; revision: string; state: string; what: string }>} expected */
const checkState = (recordedRun, { planted, revision, state, what }) => {
  const printed = runOf(recordedRun, what);
  const reading = answered(printed, what);
  expect(
    reading.connection?.state === state,
    `${what} left gw ${String(reading.connection?.state)}, not ${state}`,
  );
  expectReceipt(reading, {
    commandId: reading.commandId,
    method: "connection.state.set",
    revision,
    what,
  });
  expectNoKey(printed, planted, what);
};

/** Disable at revision 1, a stale disable refused, enable at revision 2. @param {Run} run @param {string} planted */
const checkStates = (run, planted) => {
  checkState(run.disabled, {
    planted,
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
  expectNoKey(stale, planted, what);
  checkState(run.enabled, {
    planted,
    revision: "3",
    state: "enabled",
    what: "maia connection enable gw --expected-revision 2",
  });
};

/** The list read now: `gw` enabled, the key nowhere. @param {string} planted */
const checkFinal = (planted) => {
  const reading = /** @type {Reading} */ (read("connection", "list"));
  const gw = named(reading, "gw");
  expect(
    gw.length === 1 && gw[0]?.state === "enabled",
    "maia connection list shows no enabled gw at the end of the run",
  );
  expect(
    !JSON.stringify(reading).includes(planted),
    "maia connection list shows the key at the end of the run",
  );
};

verify(import.meta.url, () => {
  const run = recorded();
  const { baseUrl, planted } = run;
  expect(
    typeof planted === "string" && planted !== "",
    "the record names no planted key",
  );
  expect(
    typeof baseUrl === "string" && /^http:\/\/127\.0\.0\.1:\d+$/u.test(baseUrl),
    "the record names no stand-in gateway on 127.0.0.1",
  );
  checkRefusals(run, planted);
  const id = checkCreated(run, planted);
  checkReplayed(run, planted, id);
  checkTaken(run, planted);
  checkReferenced(run, planted);
  checkListed(run, planted, id);
  checkShown(run, planted);
  checkModels(run, planted);
  checkBearer(run);
  checkStates(run, planted);
  checkFinal(planted);
});
