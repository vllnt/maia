import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

import {
  configure,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  startDocumented,
  tearDown,
  TEST_MODE,
} from "../harness/measure-node.mjs";
import { runVerifier, verifiedRuns } from "../harness/verified-story.mjs";

import { scrubbed } from "./codex-version.mjs";

/**
 * The gateway-account story's runner, for row setup.providers: a person
 * adds a gateway account with an API key and checks that it answers. On a
 * default Node it starts a stand-in gateway on `127.0.0.1`, then runs
 * `maia login gateway` with inputs the CLI refuses, creates `gw` with a
 * plainly fake key on standard input, runs that command again (a replay),
 * runs it under another command ID (a taken name), adds a second account
 * whose key a Node variable holds, lists and shows the accounts, lists
 * `gw`'s models through the stand-in, then disables `gw`, disables it
 * again at the old revision and enables it. The story's verifier judges
 * the record (`MAIA_BENCH_EXPECTED`) and reads the list again.
 *
 * @typedef {import("../harness/measure-node.mjs").Guarded} Guarded
 * @typedef {Readonly<{ code: number | null; keyShown: boolean; stderr: string; stdout: string }>} Printed what one command printed, each stream scrubbed, and whether either stream held a key before the scrub
 * @typedef {Readonly<{ keyMatched: boolean; method: string; path: string; scheme: string }>} Request what the stand-in gateway saw of one request: never the header's value
 * @typedef {Readonly<{ baseUrl: string; close: () => Promise<void>; requests: ReadonlyArray<Request> }>} Gateway
 */

const STORY = "gateway-account";
/** A plainly fake key, made of fixed words, that the run gives `gw`. */
export const PLANTED = ["fake", "gateway", "key", "0123"].join("-");
/**
 * A second plainly fake key the replay sends: the Node leaves the key out of
 * a creation's request digest and keeps the first one it stored, so the
 * models read still carries `PLANTED`.
 */
export const REPLAY_KEY = ["fake", "replay", "key", "4567"].join("-");
/** A plainly fake key one character under the protocol's eight. */
export const SHORT_KEY = ["fake", "12"].join("-");
/** The command IDs of the creations, of the second account and of each state change. */
export const COMMAND_IDS = {
  disabled: "gateway-account-disable-1",
  enabled: "gateway-account-enable-1",
  referenced: "gateway-account-create-3",
  same: "gateway-account-create-1",
  stale: "gateway-account-disable-2",
  taken: "gateway-account-create-2",
};
/** The one path the Node reads a gateway's models at (`request` of the Node's `models.ts`). */
export const MODELS_PATH = "/v1/models";
/** The models the stand-in gateway serves. */
export const MODELS = ["fake-model-a", "fake-model-b"];
/** The longest a command the runner starts may run before the runner ends it. */
const COMMAND_MS = 60_000;

/**
 * The stand-in's answer to one request and what it records of it: the
 * method, path, the Authorization header's scheme and whether the header
 * equals `Bearer <key>`, never the header's value. `GET /v1/models` with
 * that bearer gets `MODELS`, any request without it 401, anything else 404.
 * @param {string} key @param {import("node:http").IncomingMessage} request
 * @returns {{ body: string; seen: Request; status: number }}
 */
const answer = (key, request) => {
  const authorization = request.headers.authorization ?? "";
  const keyMatched = authorization === `Bearer ${key}`;
  const { method = "", url: path = "" } = request;
  const scheme = authorization.split(" ")[0] ?? "";
  const found = method === "GET" && path === MODELS_PATH;
  const status = keyMatched ? (found ? 200 : 404) : 401;
  const listed = {
    data: MODELS.map((id) => ({ id, object: "model" })),
    object: "list",
  };
  const refused = {
    error: { message: status === 401 ? "unauthorized" : "not found" },
  };
  return {
    body: JSON.stringify(status === 200 ? listed : refused),
    seen: { keyMatched, method, path, scheme },
    status,
  };
};

/**
 * A stand-in gateway on `127.0.0.1` at a port of the system's choosing,
 * answering each request as `answer` says and keeping what it saw.
 * @param {string} key @returns {Promise<Gateway>}
 */
export const startGateway = async (key) => {
  /** @type {Request[]} */
  const requests = [];
  const server = createServer((request, response) => {
    const { body, seen, status } = answer(key, request);
    requests.push(seen);
    response.writeHead(status, { ["content-type"]: "application/json" });
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port =
    typeof address === "object" && address !== null ? address.port : 0;
  /** @type {() => Promise<void>} */
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  return { baseUrl: `http://127.0.0.1:${String(port)}`, close, requests };
};

/**
 * What one command printed as the record holds it: each stream scrubbed
 * (`scrubbed`), and whether either stream held a fake key before the
 * scrub, which could hide one under a credential's name.
 * @param {Readonly<{ code: number | null; stderr: string; stdout: string }>} exit @returns {Printed}
 */
export const printedOf = ({ code, stderr, stdout }) => ({
  code,
  keyShown: [PLANTED, REPLAY_KEY, SHORT_KEY].some(
    (key) => stdout.includes(key) || stderr.includes(key),
  ),
  stderr: scrubbed(stderr),
  stdout: scrubbed(stdout),
});

/**
 * `maia --json <arguments>` with `input` on standard input, as recorded.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 */
const maia = async (fixture, arguments_, input) =>
  printedOf(
    await runProgram(fixture, ["maia", "--json", ...arguments_], {
      deadline: COMMAND_MS,
      ...(input === undefined ? {} : { input }),
    }),
  );

/** `login gateway --name <name> --base-url <url>` and `options`. @param {string} name @param {string} url @param {ReadonlyArray<string>} options */
const gateway = (name, url, options) => [
  "login",
  "gateway",
  "--name",
  name,
  "--base-url",
  url,
  ...options,
];

const REMOTE = "https://gateway.example.com";
const STDIN = ["--api-key-stdin"];

/**
 * Each refused `maia login gateway`: its arguments and standard input. Each
 * but the one off the loopback names the stand-in, so a request it sent
 * before refusing would reach the stand-in's log.
 * @param {string} baseUrl the stand-in's
 * @returns {Readonly<Record<string, readonly [ReadonlyArray<string>, string]>>}
 */
export const refusalsAt = (baseUrl) => ({
  bothSources: [
    gateway("gw", baseUrl, [...STDIN, "--api-key-env", "MAIA_GATEWAY_API_KEY"]),
    `${PLANTED}\n`,
  ],
  name: [gateway("Gw", baseUrl, STDIN), `${PLANTED}\n`],
  query: [gateway("gw", `${baseUrl}?region=one`, STDIN), `${PLANTED}\n`],
  remoteHttp: [
    gateway("gw", "http://gateway.example.com", STDIN),
    `${PLANTED}\n`,
  ],
  shortKey: [gateway("gw", baseUrl, STDIN), `${SHORT_KEY}\n`],
  variable: [
    gateway("gw", baseUrl, ["--api-key-env", "MAIA_GATEWAY_KEY"]),
    `${PLANTED}\n`,
  ],
  versionPath: [gateway("gw", `${baseUrl}/v1`, STDIN), `${PLANTED}\n`],
});

/** Each refusal in turn, one after the other. @param {Guarded} fixture @param {string} baseUrl */
const refusals = (fixture, baseUrl) =>
  Object.entries(refusalsAt(baseUrl)).reduce(
    async (earlier, [name, [arguments_, input]]) => {
      const done = await earlier;
      return { ...done, [name]: await maia(fixture, arguments_, input) };
    },
    /** @type {Promise<Record<string, Printed>>} */ (Promise.resolve({})),
  );

/**
 * `gw` created with the key on standard input, the same command again with
 * another key (`REPLAY_KEY`), `gw` under another command ID, and a second
 * account whose key the Node's environment holds, which the Node never
 * reads to create it.
 * @param {Guarded} fixture @param {string} baseUrl
 */
const creations = async (fixture, baseUrl) => {
  /** @param {string} commandId @param {string} key */
  const createGw = (commandId, key) =>
    maia(
      fixture,
      gateway("gw", baseUrl, [...STDIN, "--command-id", commandId]),
      `${key}\n`,
    );
  const created = await createGw(COMMAND_IDS.same, PLANTED);
  const replayed = await createGw(COMMAND_IDS.same, REPLAY_KEY);
  const taken = await createGw(COMMAND_IDS.taken, PLANTED);
  const referenced = await maia(
    fixture,
    gateway("team-b", REMOTE, [
      "--api-key-env",
      "MAIA_GATEWAY_API_KEY_TEAM_B",
      "--command-id",
      COMMAND_IDS.referenced,
    ]),
  );
  return { created, referenced, replayed, taken };
};

/**
 * The reads, then the state changes. The Node lists an enabled account's
 * models alone, so the models read comes first. A gateway record starts
 * at revision 1 and each state change advances it by one (`gatewayRecord`
 * and `revisedRecord` of the Node's `connection/store/prepare.ts`), so the
 * second disable names a revision the first one passed.
 * @param {Guarded} fixture
 */
const readsAndStates = async (fixture) => {
  /** @param {"disable" | "enable"} change @param {string} revision @param {string} commandId */
  const changed = (change, revision, commandId) =>
    maia(fixture, [
      "connection",
      change,
      "gw",
      "--expected-revision",
      revision,
      "--command-id",
      commandId,
    ]);
  const listed = await maia(fixture, ["connection", "list"]);
  const shown = await maia(fixture, ["connection", "show", "gw"]);
  const models = await maia(fixture, [
    "connection",
    "models",
    "list",
    "--connection",
    "gw",
  ]);
  const disabled = await changed("disable", "1", COMMAND_IDS.disabled);
  const stale = await changed("disable", "1", COMMAND_IDS.stale);
  const enabled = await changed("enable", "2", COMMAND_IDS.enabled);
  return { disabled, enabled, listed, models, shown, stale };
};

/** The steps of one run: the Node started, then each command against the stand-in gateway. @param {Guarded} fixture */
const steps = async (fixture) => {
  const stand = await startGateway(PLANTED);
  try {
    await startDocumented(fixture);
    const refused = await refusals(fixture, stand.baseUrl);
    const created = await creations(fixture, stand.baseUrl);
    const read = await readsAndStates(fixture);
    return {
      ...created,
      ...read,
      baseUrl: stand.baseUrl,
      gateway: { requests: [...stand.requests], served: MODELS },
      planted: PLANTED,
      refusals: refused,
      replayKey: REPLAY_KEY,
    };
  } finally {
    await stand.close();
  }
};

/**
 * One run on a fresh root (`steps`), then the verifier. The published
 * packages run a default Node, the runtime folder aside; this checkout's
 * build keeps the fixture's settings. Resolves with the milliseconds from
 * the stand-in's start to the verifier's pass, and each setting the Node
 * ran with beyond a user's default.
 * @param {import("../measure.mjs").Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const oneRun = async (product) => {
  const fixture = await sandboxFixture(product);
  try {
    const settings =
      product === undefined
        ? [LOAD_LIMIT_OFF, HOST_AUTHORITY, TEST_MODE]
        : await configure(fixture, true, {
            hostAuthority: false,
            loadLimitOff: false,
            wide: false,
          });
    const began = Date.now();
    const run = await steps(fixture);
    const record = join(fixture.root, `${STORY}-run.json`);
    await writeFile(record, JSON.stringify(run));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture);
  }
};

/** The gateway-account KPI: `runs` runs, each on its own fresh root (`oneRun`). */
export const gatewayAccount = verifiedRuns(
  {
    note: "each run is a fresh root's default Node and a stand-in gateway on 127.0.0.1 that the run starts; maia login gateway must refuse seven bad inputs with exit 64 before the stand-in sees any request, create gw with a plainly fake key on standard input with a receipt, replay the same command ID sent with another key and keep the first, refuse the name under another command ID and add a second account by key variable; connection list and show show the base URL and never the key, connection models list is the one request the stand-in sees, with the first key as a bearer token, and disable and enable advance the revision while a stale revision is refused; the clock runs from the stand-in's start to the verifier's pass",
    series: STORY,
    story: STORY,
  },
  oneRun,
);
