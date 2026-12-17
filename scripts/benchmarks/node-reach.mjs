import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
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
import { sessionOnReach } from "./node-reach-session.mjs";
import { at } from "./onboarding-drive.mjs";
import {
  answerOf,
  fileUnder,
  freePort,
  loopbackApi,
  operation,
  pathUnder,
  REACH_ADDRESS,
} from "./reach-probe.mjs";
import { runVerifier, verifiedRuns } from "./verified-story.mjs";

/**
 * The node-reach story (plat.selfhost), on one fresh default Node: where
 * the Node listens, read from the operating system's socket table
 * (`listeningSockets`) at each stage. It listens on loopback alone until a
 * person confirms one private address, through a dry-run preview piped
 * to `--confirm-stdin`; the Node refuses a preview of the other change
 * and one with its digest changed. The Node refuses a wildcard, public,
 * link-local, named, IPv6 or privileged bind, and a preview opens
 * nothing. The confirmed listener refuses a request without the
 * operator's bearer, with a browser Origin or another Host, with the
 * coordinator mark, the panel, `/mcp` and an operation the Node keeps to
 * loopback, and serves a read with the bearer. It re-opens after a
 * restart, which replaces the owner-private bearer file's token; a bind
 * that cannot open leaves the Node on loopback, and disabling it closes
 * it. The listener refuses a Session's own credential too
 * (`sessionOnReach`). The story's verifier then reads the Node and the
 * record of the run (`MAIA_BENCH_EXPECTED`).
 *
 * @typedef {import("./measure-node.mjs").Guarded} Guarded
 * @typedef {import("./measure-node.mjs").RunningNode} RunningNode
 * @typedef {import("./reach-probe.mjs").Sent} Sent
 * @typedef {Readonly<{ argv: ReadonlyArray<string>; code: number | null; error?: unknown; result?: unknown }>} Ran a `maia --json node reach` call: its arguments after `node reach`, its exit code, the error code it printed and its result
 * @typedef {Readonly<{ api: string; name: string; pid: number; reach: unknown; sockets: ReadonlyArray<string> }>} Stage the Node's PID and loopback API at one point of the run, where it listened and what `maia node reach show` said
 * @typedef {Readonly<{ digest: string; mode: number }>} Bearer the bearer file's permission bits, and the first 16 hex digits of its token's SHA-256
 */

const STORY = "node-reach";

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
 * One `maia --json node reach` call, with `input` on its standard input
 * when given: what it did (`ran`), and what it printed, which a dry-run's
 * confirmation reads.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} argv @param {string} [input]
 * @returns {Promise<{ printed: string; ran: Ran }>}
 */
const reachRun = async (fixture, argv, input) => {
  const run = await runProgram(
    fixture,
    ["maia", "--json", "node", "reach", ...argv],
    input === undefined ? {} : { input },
  );
  const error = at(lastJson(run.stderr), ["error", "code"]);
  const result = at(lastJson(run.stdout), ["result", "result"]);
  return {
    printed: run.stdout,
    ran: {
      argv,
      code: run.code,
      ...(error === undefined ? {} : { error }),
      ...(result === undefined ? {} : { result }),
    },
  };
};

/** What one `maia --json node reach` call did (`reachRun`). @param {Guarded} fixture @param {ReadonlyArray<string>} argv @param {string} [input] */
const reachCall = async (fixture, argv, input) => {
  const { ran } = await reachRun(fixture, argv, input);
  return ran;
};

/**
 * A dry-run's printed preview with the last digit of its input digest
 * changed: the preview of a change nobody previewed.
 * @param {string} printed
 */
const changedDigest = (printed) => {
  const envelope =
    /** @type {{ result: { result: Record<string, unknown> } }} */ (
      lastJson(printed)
    );
  const digest = String(at(envelope, ["result", "result", "inputDigest"]));
  envelope.result.result.inputDigest = `${digest.slice(0, -1)}${digest.endsWith("0") ? "1" : "0"}`;
  return JSON.stringify(envelope);
};

/**
 * Where the Node listens now, and what `maia node reach show` says.
 * @param {Guarded} fixture @param {RunningNode} node @param {string} name @returns {Promise<Stage>}
 */
const stageOf = async (fixture, node, name) => ({
  api: await loopbackApi(fixture),
  name,
  pid: node.pid,
  reach: await cli(fixture, ["node", "reach", "show"]),
  sockets: listeningSockets(node.pid),
});

/** A file's permission bits. @param {string} path */
const modeOf = async (path) => {
  const { mode } = await stat(path);
  return mode & 0o777;
};

/** The bearer file now (`Bearer`); its token never leaves the run. @param {Guarded} fixture @returns {Promise<Bearer>} */
const bearerFile = async (fixture) => ({
  digest: createHash("sha256")
    .update(await fileUnder(fixture, "auth.token"))
    .digest("hex")
    .slice(0, 16),
  mode: await modeOf(pathUnder(fixture, "auth.token")),
});

/**
 * What the probes send with the operator's bearer `token`: its header,
 * that header with the coordinator mark, a request to `/mcp`, the read the
 * Node keeps to loopback and a read it serves anywhere.
 * @param {string} token
 */
const sendsOf = (token) => {
  const bearer = { authorization: `Bearer ${token}` };
  return {
    bearer,
    coordinator: { ...bearer, ["x-maia-principal"]: "coordinator" },
    mcp: { body: "{}", headers: bearer, path: "/mcp" },
    owner: operation("node.principal.show"),
    read: operation("node.status"),
  };
};

/**
 * What the confirmed listener at `origin` answers: a read without a
 * bearer, with a wrong one and with the operator's; with a browser Origin,
 * with another Host and with the coordinator mark; the panel; `/mcp`; a
 * read the Node keeps to loopback. On loopback, where the Node serves
 * them, the coordinator's read, `/mcp` and the read it keeps there.
 * @param {Readonly<{ api: string; origin: string; token: string }>} at
 * @returns {ReadonlyArray<readonly [string, string, Sent]>} each probe's name, where it goes and what it sends
 */
const probeList = ({ api, origin, token }) => {
  const { bearer, coordinator, mcp, owner, read } = sendsOf(token);
  return [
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
    ["the coordinator mark", origin, { body: read, headers: coordinator }],
    [
      "the coordinator mark on loopback",
      api,
      { body: read, headers: coordinator },
    ],
    ["the panel", origin, { headers: bearer, method: "GET", path: "/panel/" }],
    ["/mcp", origin, mcp],
    ["/mcp on loopback", api, mcp],
    ["a loopback-only read", origin, { body: owner, headers: bearer }],
    ["a loopback-only read on loopback", api, { body: owner, headers: bearer }],
  ];
};

/** What each probe of `probeList` got. @param {Readonly<{ api: string; origin: string; token: string }>} at */
const probes = (at) =>
  Promise.all(
    probeList(at).map(async ([what, to, sent]) => ({
      ...(await answerOf(to, sent)),
      what,
    })),
  );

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
 * The confirmations piped to `--confirm-stdin`: the bind's dry-run piped
 * to `disable` and, with its digest changed, to `enable`, both refused;
 * the stage after them; then that dry-run piped to `enable`. Resolves
 * with what each did, and the stage.
 * @param {Guarded} fixture @param {RunningNode} node @param {string} bind
 */
const pipedConfirmations = async (fixture, node, bind) => {
  const preview = await reachRun(fixture, ["enable", bind, "--dry-run"]);
  const otherLeaf = await reachCall(
    fixture,
    ["disable", "--confirm-stdin"],
    preview.printed,
  );
  const another = await reachRun(fixture, ["enable", bind, "--dry-run"]);
  const changed = await reachCall(
    fixture,
    ["enable", "--confirm-stdin"],
    changedDigest(another.printed),
  );
  const afterPreview = await stageOf(fixture, node, "previewed");
  const confirmed = await reachCall(
    fixture,
    ["enable", "--confirm-stdin"],
    preview.printed,
  );
  return {
    afterPreview,
    changed,
    confirmed,
    otherLeaf,
    previewed: preview.ran,
  };
};

/**
 * The bearer across a restart: the file before and after, and what the
 * restarted Node's loopback answers the old token and the new one.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state @param {Readonly<{ before: Bearer; token: string }>} held
 */
const restartedBearer = async (fixture, state, { before, token }) => {
  state.node = await restarted(
    fixture,
    /** @type {RunningNode} */ (state.node),
  );
  const api = await loopbackApi(fixture);
  const read = operation("node.status");
  const fresh = await fileUnder(fixture, "auth.token");
  return {
    bearer: {
      after: await bearerFile(fixture),
      before,
      current: await answerOf(api, {
        body: read,
        headers: { authorization: `Bearer ${fresh}` },
      }),
      old: await answerOf(api, {
        body: read,
        headers: { authorization: `Bearer ${token}` },
      }),
    },
    stage: await stageOf(fixture, state.node, "restarted"),
  };
};

/**
 * The confirmed listener: the dry-run, the piped confirmations, the probes
 * and a restart. Resolves with what they did and its three stages; the
 * running Node stays in `state`.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state @param {Readonly<{ api: string; bind: string }>} where
 */
const confirmedListener = async (fixture, state, { api, bind }) => {
  const node = /** @type {RunningNode} */ (state.node);
  const piped = await pipedConfirmations(fixture, node, bind);
  const listening = await stageOf(fixture, node, "listening");
  const token = await fileUnder(fixture, "auth.token");
  const answered = await probes({ api, origin: bind, token });
  const before = await bearerFile(fixture);
  const restart = await restartedBearer(fixture, state, { before, token });
  return {
    answered,
    bearer: restart.bearer,
    piped,
    stages: [piped.afterPreview, listening, restart.stage],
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

/** Disables reach through its dry-run piped to `--confirm-stdin`. @param {Guarded} fixture */
const pipedDisable = async (fixture) => {
  const { printed } = await reachRun(fixture, ["disable", "--dry-run"]);
  return reachCall(fixture, ["disable", "--confirm-stdin"], printed);
};

/**
 * The end of a run: a confirmed bind on a busy port (`busyBind`), then a
 * piped disable (`pipedDisable`), each with the stage after it.
 * @param {Guarded} fixture @param {RunningNode} node
 */
const closing = async (fixture, node) => {
  const busy = await busyBind(fixture, node, await freePort(REACH_ADDRESS));
  const disabled = await pipedDisable(fixture);
  return { busy, disabled, last: await stageOf(fixture, node, "disabled") };
};

/**
 * The steps of one run on the default Node (see the module comment).
 * Resolves with what the verifier reads of them, keeping the running Node
 * in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 */
const reachSteps = async (fixture, state) => {
  state.node = await startDocumented(fixture);
  const api = await loopbackApi(fixture);
  const first = await stageOf(fixture, state.node, "default");
  const port = await freePort(REACH_ADDRESS);
  const bind = `${REACH_ADDRESS}:${String(port)}`;
  const refused = await refusals(fixture, port);
  const afterRefusals = await stageOf(fixture, state.node, "refused");
  const listener = await confirmedListener(fixture, state, { api, bind });
  const { busy, disabled, last } = await closing(
    fixture,
    /** @type {RunningNode} */ (state.node),
  );
  const { changed, confirmed, otherLeaf, previewed } = listener.piped;
  return {
    bearer: listener.bearer,
    bind,
    busy: { confirmed: busy.confirmed, loopback: busy.loopback },
    confirmed,
    disabled,
    piped: { changed, otherLeaf },
    previewed,
    probes: listener.answered,
    refused,
    stages: [first, afterRefusals, ...listener.stages, busy.stage, last],
  };
};

/**
 * One run on a fresh root (`reachSteps`), the Session part on its own
 * root (`sessionOnReach`), then the verifier. The published packages run
 * a default Node, the runtime folder aside; this checkout's build keeps
 * the fixture's settings. Resolves with the milliseconds from the first
 * start to the verifier's pass.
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
    const run = await reachSteps(fixture, state);
    const session = await sessionOnReach(product);
    const record = join(fixture.root, "node-reach-run.json");
    await writeFile(record, JSON.stringify({ ...run, session }));
    await runVerifier(fixture, STORY, { ["MAIA_BENCH_EXPECTED"]: record });
    return { ms: Date.now() - began, settings };
  } finally {
    await tearDown(fixture, state.node);
  }
};

/** The node-reach KPI: `runs` runs, each on its own fresh root (`reachOnce`). */
export const nodeReach = verifiedRuns(
  {
    note: "each run is a fresh root's default Node; where it listens is read from /proc at each stage; six wildcard, public, link-local, named, IPv6 and privileged binds must be refused, a dry-run opens nothing, the bind is confirmed by piping its dry-run to --confirm-stdin after a preview of the other change and one with a changed digest are refused, the confirmed listener on 127.0.0.2 (a loopback-range private address, so one host serves) answers twelve probes, re-opens after a restart that replaces the bearer, a busy port leaves the Node on loopback and a piped disable closes it; a Session's credential is then sent to the listener of a set-up Node on its own root; the clock runs from the first maia node start to the verifier's pass",
    series: "reach",
    story: STORY,
  },
  reachOnce,
);
