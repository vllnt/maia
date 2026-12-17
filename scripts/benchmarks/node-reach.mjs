import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { listeningSockets } from "./listening.mjs";
import {
  cli,
  configure,
  forget,
  HOST_AUTHORITY,
  LOAD_LIMIT_OFF,
  runProgram,
  sandboxFixture,
  signalNode,
  startDocumented,
  tearDown,
  TEST_MODE,
} from "./measure-node.mjs";
import { at, StoryFailure } from "./onboarding-drive.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The node-reach story (plat.selfhost), on one fresh default Node: where
 * the Node listens, read from the operating system's socket table
 * (`listeningSockets`) at each stage. It listens on loopback alone until a
 * person confirms one private address; the Node refuses a wildcard,
 * public, link-local, named, IPv6 or privileged bind, and a preview
 * opens nothing. The confirmed listener refuses a request without the
 * operator's bearer, with a browser Origin or another Host, the panel and
 * an operation the Node keeps to loopback, and serves a read with the bearer. It
 * re-opens after a restart, a bind that cannot open leaves the Node on
 * loopback, and disabling it closes it. The story's verifier then reads
 * the Node and the record of the run (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {Readonly<{ code: number | null; error?: unknown; result?: unknown }>} Ran a `maia --json` call: its exit code, the error code it printed and its result
 * @typedef {Readonly<{ body?: string; headers?: Readonly<Record<string, string>>; method?: string; path?: string }>} Sent one request: its body, the headers beyond the content type and Host, its method and its path
 * @typedef {Readonly<{ api: string; name: string; pid: number; reach: unknown; sockets: ReadonlyArray<string> }>} Stage the Node's PID and loopback API at one point of the run, where it listened and what `maia node reach show` said
 */

const STORY = "node-reach";
/** The confirmed listener's address: a loopback-range private address, so the story runs on one host. */
export const REACH_ADDRESS = "127.0.0.2";
/** The protocol version of an operation request (`packages/protocol/src/envelope/policy.ts`). */
const PROTOCOL = "maia.protocol/v1alpha1";

/**
 * The hosts the Node must refuse to listen on, one of each kind the reach
 * policy names (`packages/protocol/src/reach/address.ts`): wildcard,
 * public, link-local, a name and IPv6. They sit in a fixture, which the
 * private-data policy reads as made-up addresses.
 * @type {{ refused: ReadonlyArray<string> }}
 */
const BINDS = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../fixtures/bench-stories/node-reach-binds.json",
    ),
    "utf8",
  ),
);

/**
 * Binds the Node must refuse: each refused host with `port` free, and the
 * reach address on a privileged port.
 * @param {number} port
 */
export const refusedBinds = (port) => [
  ...BINDS.refused.map((host) => `${host}:${String(port)}`),
  `${REACH_ADDRESS}:80`,
];

/** A free port on `address`. @param {string} address @returns {Promise<number>} */
const freePort = (address) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, address, () => {
      const bound = server.address();
      server.close(() => {
        resolve(typeof bound === "object" && bound !== null ? bound.port : 0);
      });
    });
  });

/** The JSON object on the last line of `text` that holds one, if any. @param {string} text @returns {unknown} */
const lastJson = (text) => {
  const line = text
    .trim()
    .split("\n")
    .findLast((each) => each.trim().startsWith("{"));
  try {
    return line === undefined ? undefined : JSON.parse(line);
  } catch {
    return;
  }
};

/**
 * One `maia --json node reach` call: its exit code, the error code it
 * printed and its result.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} arguments_ @returns {Promise<Ran>}
 */
const reachCall = async (fixture, arguments_) => {
  const run = await runProgram(fixture, [
    "maia",
    "--json",
    "node",
    "reach",
    ...arguments_,
  ]);
  const error = at(lastJson(run.stderr), ["error", "code"]);
  const result = at(lastJson(run.stdout), ["result", "result"]);
  return {
    code: run.code,
    ...(error === undefined ? {} : { error }),
    ...(result === undefined ? {} : { result }),
  };
};

/** The one file named `name` under the fixture's root. @param {Guarded} fixture @param {string} name */
const fileUnder = async (fixture, name) => {
  const found = readdirSync(fixture.root, {
    recursive: true,
    withFileTypes: true,
  }).find((entry) => entry.isFile() && entry.name === name);
  if (found === undefined)
    throw new StoryFailure(`the Node wrote no ${name} under its root`);
  const text = await readFile(join(found.parentPath, found.name), "utf8");
  return text.trim();
};

/**
 * Where the Node listens now, and what `maia node reach show` says.
 * @param {Guarded} fixture @param {RunningNode} node @param {string} name @returns {Promise<Stage>}
 */
const stageOf = async (fixture, node, name) => ({
  api: `127.0.0.1:${await fileUnder(fixture, "loopback-port")}`,
  name,
  pid: node.pid,
  reach: await cli(fixture, ["node", "reach", "show"]),
  sockets: listeningSockets(node.pid),
});

/**
 * The HTTP status of one request to `origin`.
 * @param {string} origin `<address>:<port>`
 * @param {Sent} sent
 * @returns {Promise<number>}
 */
const statusOf = (
  origin,
  { body, headers = {}, method = "POST", path = "/api/v1/operations" },
) =>
  new Promise((resolve, reject) => {
    const [host = "", port = ""] = origin.split(":");
    const sent = request(
      {
        headers: {
          ["content-type"]: "application/json",
          host: origin,
          ...headers,
        },
        host,
        method,
        path,
        port: Number(port),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    sent.once("error", reject);
    sent.end(body);
  });

/** An operation request for `method` with no parameters. @param {string} method */
const operation = (method) =>
  JSON.stringify({
    kind: "request",
    messageId: `node-reach-${method.replaceAll(".", "-")}`,
    payload: { method, parameters: {} },
    protocolVersion: PROTOCOL,
  });

/**
 * What the confirmed listener at `origin` answers: a read without a
 * bearer, with a wrong one and with the operator's; with a browser Origin
 * and with another Host; the panel; a read the Node keeps to loopback; and
 * that read on loopback, where the Node serves it.
 * @param {Readonly<{ api: string; origin: string; token: string }>} at
 */
const probes = async ({ api, origin, token }) => {
  const bearer = { authorization: `Bearer ${token}` };
  const read = operation("node.status");
  const owner = operation("node.principal.show");
  /** @type {ReadonlyArray<readonly [string, string, Sent]>} */
  const tries = [
    ["no bearer", origin, { body: read }],
    [
      "a wrong bearer",
      origin,
      { body: read, headers: { authorization: `Bearer ${"0".repeat(43)}` } },
    ],
    ["the operator's bearer", origin, { body: read, headers: bearer }],
    [
      "a browser Origin",
      origin,
      { body: read, headers: { ...bearer, origin: "http://example.com" } },
    ],
    ["another Host", origin, { body: read, headers: { ...bearer, host: api } }],
    ["the panel", origin, { headers: bearer, method: "GET", path: "/panel/" }],
    ["a loopback-only read", origin, { body: owner, headers: bearer }],
    ["a loopback-only read on loopback", api, { body: owner, headers: bearer }],
  ];
  return Promise.all(
    tries.map(async ([what, to, sent]) => ({
      status: await statusOf(to, sent),
      what,
    })),
  );
};

/**
 * Stops the Node with SIGTERM, forgets it and starts it again.
 * @param {Guarded} fixture @param {RunningNode} node @returns {Promise<RunningNode>}
 */
const restarted = async (fixture, node) => {
  await signalNode(node, "SIGTERM");
  forget(fixture, node.pid);
  return startDocumented(fixture);
};

/**
 * Enables reach on `bind` while another program holds it: the Node's
 * listener cannot open. Resolves with the confirmation, the stage after it
 * and whether `maia status` still answers on loopback.
 * @param {Guarded} fixture @param {RunningNode} node @param {number} port
 */
const busyBind = async (fixture, node, port) => {
  const holder = createServer();
  holder.listen(port, REACH_ADDRESS);
  await once(holder, "listening");
  try {
    const confirmed = await reachCall(fixture, [
      "enable",
      `${REACH_ADDRESS}:${String(port)}`,
      "--yes",
    ]);
    const stage = await stageOf(fixture, node, "busy");
    const status = await runProgram(fixture, ["maia", "--json", "status"]);
    return { confirmed, loopback: status.code, stage };
  } finally {
    holder.close();
    await once(holder, "close");
  }
};

/**
 * The confirmed listener: the dry-run, the confirmation, the probes and a
 * restart. Resolves with what they did and its three stages; the running
 * Node stays in `state`.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state @param {Readonly<{ api: string; bind: string }>} where
 */
const confirmedListener = async (fixture, state, { api, bind }) => {
  const node = /** @type {RunningNode} */ (state.node);
  const previewed = await reachCall(fixture, ["enable", bind, "--dry-run"]);
  const afterPreview = await stageOf(fixture, node, "previewed");
  const confirmed = await reachCall(fixture, ["enable", bind, "--yes"]);
  const listening = await stageOf(fixture, node, "listening");
  const token = await fileUnder(fixture, "auth.token");
  const answered = await probes({ api, origin: bind, token });
  state.node = await restarted(fixture, node);
  const afterRestart = await stageOf(fixture, state.node, "restarted");
  return {
    answered,
    confirmed,
    previewed,
    stages: [afterPreview, listening, afterRestart],
  };
};

/**
 * Asks the Node for each bind it must refuse (`refusedBinds`), one after
 * another.
 * @param {Guarded} fixture @param {number} port
 * @returns {Promise<Array<Ran & { bind: string }>>}
 */
const refusals = (fixture, port) =>
  refusedBinds(port).reduce(
    async (
      /** @type {Promise<Array<Ran & { bind: string }>>} */ previous,
      bind,
    ) => [
      ...(await previous),
      { bind, ...(await reachCall(fixture, ["enable", bind, "--yes"])) },
    ],
    Promise.resolve([]),
  );

/** Writes the run's record under the fixture's root; resolves with its path. @param {Guarded} fixture @param {unknown} run */
const written = async (fixture, run) => {
  const record = join(fixture.root, "node-reach-run.json");
  await writeFile(record, JSON.stringify(run));
  return record;
};

/**
 * The steps of one run (see the module comment). Resolves with the
 * record the verifier reads, keeping the running Node in `state` so a
 * failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const reachSteps = async (fixture, state) => {
  state.node = await startDocumented(fixture);
  const api = `127.0.0.1:${await fileUnder(fixture, "loopback-port")}`;
  const first = await stageOf(fixture, state.node, "default");
  const port = await freePort(REACH_ADDRESS);
  const bind = `${REACH_ADDRESS}:${String(port)}`;
  const refused = await refusals(fixture, port);
  const afterRefusals = await stageOf(fixture, state.node, "refused");
  const listener = await confirmedListener(fixture, state, { api, bind });
  const node = /** @type {RunningNode} */ (state.node);
  const busy = await busyBind(fixture, node, await freePort(REACH_ADDRESS));
  const disabled = await reachCall(fixture, ["disable", "--yes"]);
  const last = await stageOf(fixture, node, "disabled");
  const { answered, confirmed, previewed, stages } = listener;
  return written(fixture, {
    bind,
    busy: { confirmed: busy.confirmed, loopback: busy.loopback },
    confirmed,
    disabled,
    previewed,
    probes: answered,
    refused,
    stages: [first, afterRefusals, ...stages, busy.stage, last],
  });
};

/**
 * One run on a fresh root (`reachSteps`), then the verifier. The published
 * packages run a default Node, the runtime folder aside; this checkout's
 * build keeps the fixture's settings. Resolves with the milliseconds from
 * the first start to the verifier's pass.
 * @param {import("./measure.mjs").Options["product"]} product
 * @returns {Promise<{ ms: number; settings: ReadonlyArray<string> }>}
 */
const reachOnce = async (product) => {
  const fixture = await sandboxFixture(product);
  /** @type {{ node?: RunningNode }} */
  const state = {};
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
    const record = await reachSteps(fixture, state);
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture, state.node);
  }
};

/** The node-reach KPI: `runs` runs, each on its own fresh root (`reachOnce`). */
export const nodeReach = verifiedRuns(
  {
    note: "each run is a fresh root's default Node; where it listens is read from /proc at each stage; six wildcard, public, link-local, named, IPv6 and privileged binds must be refused, a dry-run opens nothing, the confirmed listener on 127.0.0.2 (a loopback-range private address, so one host serves) answers eight probes, re-opens after a restart, a busy port leaves the Node on loopback and disable closes it; the clock runs from the first maia node start to the verifier's pass",
    series: "reach",
    story: STORY,
  },
  reachOnce,
);
