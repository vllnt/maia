import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  developmentDistribution,
  formatWebState,
  isWebRunning,
  parsePublicOrigin,
  parseWebArguments,
  readWebRecord,
  runWeb,
  serverEnvironment,
  signalGroup,
  startWeb,
  stopWeb,
  webPaths,
  webState,
  writeWebRecord,
} from "./web.mjs";

const blockPort = 26_002;
const serverPid = 4242;
const started = "Wed Nov 25 21:00:00 2026";
const recycled = "Thu Nov 26 09:00:00 2026";

/**
 * @typedef {Readonly<{
 *   answering?: boolean;
 *   exitsWhenProbed?: boolean;
 *   ignoresTerm?: boolean;
 *   owner?: import("./web.mjs").PortOwner;
 *   processes?: ReadonlyArray<readonly [number, import("./web.mjs").Identity]>;
 * }>} HostOptions
 */

/**
 * A process table over a map, and the signals sent to it. SIGTERM ends a
 * group unless the options say it ignores SIGTERM; SIGKILL always does; signal
 * 0 asks whether the group exists.
 * @param {HostOptions} options
 */
const createTable = (options) => {
  const processes = new Map(options.processes ?? []);
  const signals = /** @type {Array<[number, string | number]>} */ ([]);
  /** @param {number} pgid @param {string | number} name */
  const signal = (pgid, name) => {
    signals.push([pgid, name]);
    const members = [...processes].filter(
      ([, identity]) => identity.pgid === pgid,
    );
    const ends = name === "SIGKILL" || (name !== 0 && !options.ignoresTerm);
    if (ends) members.forEach(([pid]) => processes.delete(pid));
    return members.length > 0;
  };
  return { processes, signal, signals };
};

/**
 * What a launch leaves behind: a process of its own group and a log.
 * @param {string} root @param {Map<number, import("./web.mjs").Identity>} processes
 */
const fakeLaunch = (root, processes) => {
  processes.set(serverPid, { pgid: serverPid, started });
  mkdirSync(webPaths(root).directory, { recursive: true });
  writeFileSync(webPaths(root).log, "ready\nboom-line\n");
  return serverPid;
};

/**
 * A host with no real process. The clock advances when something sleeps, so
 * each timeout ends at once.
 * @param {string} root @param {HostOptions} [options]
 */
const createHost = (root, options = {}) => {
  const table = createTable(options);
  const launches = /** @type {Array<Record<string, unknown>>} */ ([]);
  const clock = { time: 0 };
  /** @type {import("./web.mjs").WebHost} */
  const host = {
    answers: () => {
      if (options.exitsWhenProbed === true) table.processes.clear();
      return Promise.resolve(options.answering ?? true);
    },
    identityOf: (pid) => table.processes.get(pid),
    launch: (launch) => {
      launches.push({ ...launch });
      return fakeLaunch(root, table.processes);
    },
    now: () => clock.time,
    ownerOfPort: () => Promise.resolve(options.owner),
    signal: table.signal,
    sleep: (milliseconds) => {
      clock.time += milliseconds;
      return Promise.resolve();
    },
  };
  return { host, launches, processes: table.processes, signals: table.signals };
};

/**
 * One worktree root and a context over a fake host.
 * @param {import("node:test").TestContext} context @param {HostOptions} [options]
 */
const stage = (context, options) => {
  const root = mkdtempSync(join(tmpdir(), "maia-dev-web-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const fake = createHost(root, options);
  const printed = /** @type {string[]} */ ([]);
  /** @type {import("./web.mjs").WebContext} */
  const webContext = {
    defaultPort: () => blockPort,
    host: fake.host,
    out: (text) => {
      printed.push(text);
    },
    root,
  };
  return { ...fake, context: webContext, printed, root };
};

/** @param {string} root @param {number} pid @param {string} [at] */
const record = (root, pid, at = started) => {
  writeWebRecord(root, {
    pid,
    port: blockPort,
    schemaVersion: 1,
    started: at,
  });
};

/** The signals that end something, without the probes. @param {Array<[number, string | number]>} signals */
const endings = (signals) => signals.filter(([, signal]) => signal !== 0);

const noOptions = { follow: false, json: false };
const startOptions = { ...noOptions, command: /** @type {const} */ ("start") };
const blockUrl = `http://127.0.0.1:${String(blockPort)}`;

void test("parses start with each flag", () => {
  assert.deepEqual(parseWebArguments(["start"]), {
    command: "start",
    ...noOptions,
  });
  assert.deepEqual(
    parseWebArguments([
      "start",
      "--json",
      "--port",
      "4390",
      "--public",
      "https://host.example:4177/",
    ]),
    {
      command: "start",
      follow: false,
      json: true,
      port: 4390,
      publicOrigin: "https://host.example:4177",
    },
  );
});

void test("parses a flag joined by = and the other commands", () => {
  assert.deepEqual(
    parseWebArguments([
      "start",
      "--port=4390",
      "--public=https://host.example",
    ]),
    {
      command: "start",
      ...noOptions,
      port: 4390,
      publicOrigin: "https://host.example",
    },
  );
  assert.equal(parseWebArguments(["logs", "-f"]).follow, true);
  assert.equal(parseWebArguments(["status", "--json"]).json, true);
  assert.equal(parseWebArguments(["stop"]).command, "stop");
});

void test("refuses an unknown command and a stray flag", () => {
  [
    [],
    ["restart"],
    ["status", "--port", "1"],
    ["start", "--nope"],
    ["logs", "--json"],
    ["start", "extra"],
  ].forEach((arguments_) => {
    assert.throws(() => parseWebArguments(arguments_), /Usage: pnpm dev:web/u);
  });
});

void test("refuses a port that is no port", () => {
  ["0", "65536", "abc", "-1", "4390.5"].forEach((port) => {
    assert.throws(
      () => parseWebArguments(["start", "--port", port]),
      /--port takes a port/u,
    );
  });
  assert.throws(
    () => parseWebArguments(["start", "--port"]),
    /--port needs a value/u,
  );
});

void test("refuses a public origin that is not a bare https origin", () => {
  [
    "http://host.example:4177",
    "host.example:4177",
    "https://host.example/path",
    "https://user@host.example",
    "https://host.example?x=1",
    "https://host.example#top",
  ].forEach((origin) => {
    assert.throws(
      () => parseWebArguments(["start", "--public", origin]),
      /--public takes an https origin/u,
    );
  });
});

void test("normalizes the public origin to scheme, host and port", () => {
  assert.equal(
    parsePublicOrigin("https://Host.Example:443/"),
    "https://host.example",
  );
  assert.equal(
    parsePublicOrigin("https://host.example:4177"),
    "https://host.example:4177",
  );
});

void test("gives the server the proxy's origin and its own dist directory, and nothing inherited", () => {
  const inherited = {
    ["MAIA_WEB_PUBLIC_ORIGIN"]: "https://old.example:1",
    ["NODE_ENV"]: "production",
    ["PATH"]: "/usr/bin",
  };
  assert.deepEqual(serverEnvironment(inherited), {
    ["MAIA_WEB_DIST_DIR"]: developmentDistribution,
    ["NEXT_TELEMETRY_DISABLED"]: "1",
    ["PATH"]: "/usr/bin",
  });
  assert.deepEqual(serverEnvironment(inherited, "https://new.example:2"), {
    ["MAIA_WEB_DIST_DIR"]: ".next-dev",
    ["MAIA_WEB_PUBLIC_ORIGIN"]: "https://new.example:2",
    ["NEXT_TELEMETRY_DISABLED"]: "1",
    ["PATH"]: "/usr/bin",
  });
});

void test("keeps one record per worktree under .maia/dev and writes it whole", (context) => {
  const { root } = stage(context);
  const written = {
    pid: serverPid,
    port: 4390,
    publicUrl: "https://host.example",
    schemaVersion: /** @type {const} */ (1),
    started,
  };
  assert.equal(readWebRecord(root), undefined);
  writeWebRecord(root, written);
  assert.deepEqual(readWebRecord(root), {
    ...written,
    root: realpathSync(root),
  });
  assert.equal(webPaths(root).record, join(root, ".maia", "dev", "web.json"));
  assert.deepEqual(readdirSync(webPaths(root).directory), ["web.json"]);
});

void test("reads a torn record, or one of the wrong shape, as none", (context) => {
  const { root } = stage(context);
  mkdirSync(webPaths(root).directory, { recursive: true });
  writeFileSync(webPaths(root).record, "{ half");
  assert.equal(readWebRecord(root), undefined, "a torn record reads as none");
  writeFileSync(
    webPaths(root).record,
    JSON.stringify({ pid: "4242", port: 4390, schemaVersion: 1, started }),
  );
  assert.equal(readWebRecord(root), undefined, "the wrong shape reads as none");
});

void test("reads a record naming PID 1 as none, so stop never signals group -1", (context) => {
  const { root } = stage(context);
  mkdirSync(webPaths(root).directory, { recursive: true });
  writeFileSync(
    webPaths(root).record,
    JSON.stringify({
      pid: 1,
      port: 4390,
      root: realpathSync(root),
      schemaVersion: 1,
      started,
    }),
  );
  assert.equal(readWebRecord(root), undefined);
});

void test("reads a record another checkout wrote as none", (context) => {
  const { root } = stage(context);
  const other = stage(context).root;
  writeWebRecord(other, {
    pid: serverPid,
    port: 4390,
    schemaVersion: 1,
    started,
  });
  mkdirSync(webPaths(root).directory, { recursive: true });
  writeFileSync(
    webPaths(root).record,
    readFileSync(webPaths(other).record, "utf8"),
  );
  assert.equal(readWebRecord(root), undefined, "a copied record reads as none");
  assert.equal(readWebRecord(other)?.pid, serverPid);
});

void test("signals the server's process group, as a negative PID", () => {
  /** @type {Array<[number, string | number]>} */
  const sent = [];
  const kill = (
    /** @type {number} */ pid,
    /** @type {string | number} */ signal,
  ) => {
    sent.push([pid, signal]);
  };
  assert.equal(signalGroup(serverPid, "SIGTERM", kill), true);
  assert.deepEqual(sent, [[-serverPid, "SIGTERM"]]);
});

void test("refuses to signal group 1 or 0, which reach the whole account or the caller", () => {
  /** @type {Array<[number, string | number]>} */
  const sent = [];
  const kill = (
    /** @type {number} */ pid,
    /** @type {string | number} */ signal,
  ) => {
    sent.push([pid, signal]);
  };
  assert.throws(
    () => signalGroup(1, "SIGTERM", kill),
    /Refusing to signal process group 1/u,
  );
  assert.throws(
    () => signalGroup(0, "SIGKILL", kill),
    /Refusing to signal process group 0/u,
  );
  assert.deepEqual(sent, []);
});

void test("tells stopped from running", (context) => {
  const { context: webContext, processes, root } = stage(context);
  assert.deepEqual(webState(webContext), {
    logs: webPaths(root).log,
    port: blockPort,
    state: "stopped",
    url: blockUrl,
  });
  record(root, serverPid);
  processes.set(serverPid, { pgid: serverPid, started });
  assert.deepEqual(webState(webContext), {
    logs: webPaths(root).log,
    pid: serverPid,
    port: blockPort,
    publicUrl: undefined,
    state: "running",
    url: blockUrl,
  });
  assert.equal(isWebRunning(root, webContext.host), true);
});

void test("tells stale from running: a gone process, a recycled PID, a non-leader", (context) => {
  const { context: webContext, processes, root } = stage(context);
  record(root, serverPid);
  assert.equal(webState(webContext).state, "stale", "its process is gone");
  processes.set(serverPid, { pgid: serverPid, started: recycled });
  assert.equal(webState(webContext).state, "stale", "the PID was recycled");
  assert.equal(isWebRunning(root, webContext.host), false);
  processes.set(serverPid, { pgid: 1, started });
  assert.equal(webState(webContext).state, "stale", "not a group leader");
});

void test("starts the server once on the block port and returns when it answers", async (context) => {
  const { context: webContext, launches, root } = stage(context);
  const running = await startWeb(webContext, startOptions);
  assert.deepEqual(launches, [
    { port: blockPort, publicOrigin: undefined, root },
  ]);
  assert.equal(running.state, "running");
  assert.equal(running.pid, serverPid);
  assert.equal(running.url, blockUrl);
  assert.deepEqual(readWebRecord(root), {
    pid: serverPid,
    port: blockPort,
    root: realpathSync(root),
    schemaVersion: 1,
    started,
  });
});

void test("a second start starts nothing and prints the same state", async (context) => {
  const { context: webContext, launches } = stage(context);
  const first = await startWeb(webContext, startOptions);
  const second = await startWeb(webContext, startOptions);
  const named = await startWeb(webContext, {
    ...startOptions,
    port: blockPort,
  });
  assert.deepEqual(second, first);
  assert.deepEqual(named, first);
  assert.equal(launches.length, 1);
});

void test("a start that asks for another port or proxy than the running server's refuses", async (context) => {
  const { context: webContext, launches } = stage(context);
  await startWeb(webContext, {
    ...startOptions,
    publicOrigin: "https://host.example:4177",
  });
  await assert.rejects(
    startWeb(webContext, { ...startOptions, port: 4390 }),
    /already runs at http:\/\/127\.0\.0\.1:26002 for https:\/\/host\.example:4177 \(pid 4242\).*stop first/su,
  );
  await assert.rejects(
    startWeb(webContext, {
      ...startOptions,
      publicOrigin: "https://other.example",
    }),
    /already runs/u,
  );
  assert.equal(launches.length, 1);
});

void test("passes --port and --public to the server and records the proxy", async (context) => {
  const { context: webContext, launches, root } = stage(context);
  const running = await startWeb(webContext, {
    ...startOptions,
    port: 4390,
    publicOrigin: "https://host.example:4177",
  });
  assert.deepEqual(launches, [
    { port: 4390, publicOrigin: "https://host.example:4177", root },
  ]);
  assert.equal(running.port, 4390);
  assert.equal(running.publicUrl, "https://host.example:4177");
  assert.equal(readWebRecord(root)?.publicUrl, "https://host.example:4177");
});

void test("parses --node, and refuses a non-loopback origin or --node with --port or --public", () => {
  assert.deepEqual(
    parseWebArguments(["start", "--node", "http://127.0.0.1:41234"]),
    { command: "start", ...noOptions, node: "http://127.0.0.1:41234" },
  );
  assert.throws(
    () => parseWebArguments(["start", "--node", "http://example.com:41234"]),
    /--node takes a Node's loopback origin/u,
  );
  assert.throws(
    () =>
      parseWebArguments([
        "start",
        "--node=http://127.0.0.1:41234",
        "--port=4390",
      ]),
    /leave out --port and --public/u,
  );
});

void test("with --node, launches the app with its front for that Node and records both", async (context) => {
  const { context: base, launches, root } = stage(context);
  const webContext = { ...base, frontPort: () => blockPort + 3 };
  const node = "http://127.0.0.1:41234";
  const running = await startWeb(webContext, { ...startOptions, node });
  assert.deepEqual(launches, [
    { node, port: blockPort, publicOrigin: undefined, root },
  ]);
  assert.equal(running.front, `https://127.0.0.1:${String(blockPort + 3)}`);
  assert.equal(running.node, node);
  assert.equal(readWebRecord(root)?.node, node);
  assert.deepEqual(await startWeb(webContext, startOptions), running);
  await assert.rejects(
    startWeb(webContext, { ...startOptions, node: "http://127.0.0.1:41235" }),
    /already runs at .* on http:\/\/127\.0\.0\.1:41234 .*stop first/su,
  );
  assert.equal(launches.length, 1);
});

void test("with --node, refuses a front port another process owns", async (context) => {
  const { context: base, launches } = stage(context);
  const front = blockPort + 3;
  const host = {
    ...base.host,
    /** @param {number} port */
    ownerOfPort: (port) =>
      Promise.resolve(
        port === front ? { command: "other", pid: 777 } : undefined,
      ),
  };
  await assert.rejects(
    startWeb(
      { ...base, frontPort: () => front, host },
      { ...startOptions, node: "http://127.0.0.1:41234" },
    ),
    /Port 26005 is in use by pid 777/u,
  );
  assert.equal(launches.length, 0);
});

void test("refuses a port another process owns, and names that process", async (context) => {
  const {
    context: webContext,
    launches,
    root,
  } = stage(context, {
    owner: { command: "node server.js", pid: 777 },
  });
  await assert.rejects(
    startWeb(webContext, startOptions),
    /Port 26002 is in use by pid 777 \(node server\.js\)\. Stop it, or choose another port with --port/u,
  );
  assert.equal(launches.length, 0);
  assert.equal(existsSync(webPaths(root).record), false);
});

void test("refuses a port owned by a process this user cannot see", async (context) => {
  const hidden = stage(context, { owner: {} });
  await assert.rejects(
    startWeb(hidden.context, startOptions),
    /in use by a process this user cannot see/u,
  );
});

void test("replaces a stale record when it starts", async (context) => {
  const { context: webContext, launches, root } = stage(context);
  record(root, 999);
  assert.equal(webState(webContext).state, "stale");
  const running = await startWeb(webContext, startOptions);
  assert.equal(launches.length, 1);
  assert.equal(running.pid, serverPid);
  assert.equal(readWebRecord(root)?.pid, serverPid);
});

void test("a server that exits before it answers fails with the log, and leaves no record", async (context) => {
  const { context: webContext, root } = stage(context, {
    answering: false,
    exitsWhenProbed: true,
  });
  await assert.rejects(
    startWeb(webContext, startOptions),
    /exited; the last log lines of .*web\.log:\nready\nboom-line/u,
  );
  assert.equal(readWebRecord(root), undefined);
});

void test("a server that never answers is ended, not left behind", async (context) => {
  const {
    context: webContext,
    processes,
    root,
    signals,
  } = stage(context, {
    answering: false,
  });
  await assert.rejects(
    startWeb(webContext, startOptions),
    /did not answer in time/u,
  );
  assert.deepEqual(endings(signals), [[serverPid, "SIGTERM"]]);
  assert.equal(processes.size, 0);
  assert.equal(readWebRecord(root), undefined);
});

void test("stop signals the recorded process group and no other, then clears the record", async (context) => {
  const {
    context: webContext,
    processes,
    root,
    signals,
  } = stage(context, {
    processes: [
      [serverPid, { pgid: serverPid, started }],
      [4243, { pgid: serverPid, started: "child" }],
      [5000, { pgid: 5000, started: "someone else's" }],
    ],
  });
  record(root, serverPid);
  const stopped = await stopWeb(webContext);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(endings(signals), [[serverPid, "SIGTERM"]]);
  assert.deepEqual([...processes.keys()], [5000], "the recorded group ended");
  assert.equal(existsSync(webPaths(root).record), false);
});

void test("stop falls back to SIGKILL when the group ignores SIGTERM", async (context) => {
  const {
    context: webContext,
    processes,
    root,
    signals,
  } = stage(context, {
    ignoresTerm: true,
    processes: [[serverPid, { pgid: serverPid, started }]],
  });
  record(root, serverPid);
  await stopWeb(webContext);
  assert.deepEqual(endings(signals), [
    [serverPid, "SIGTERM"],
    [serverPid, "SIGKILL"],
  ]);
  assert.equal(processes.size, 0);
  assert.equal(existsSync(webPaths(root).record), false);
});

void test("stop sends nothing to a stale record or a recycled PID, and clears the record", async (context) => {
  const {
    context: webContext,
    processes,
    root,
    signals,
  } = stage(context, {
    processes: [[serverPid, { pgid: serverPid, started: recycled }]],
  });
  record(root, serverPid);
  const stopped = await stopWeb(webContext);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(signals, []);
  assert.deepEqual([...processes.keys()], [serverPid], "the other lives on");
  assert.equal(existsSync(webPaths(root).record), false);
});

void test("stop with nothing running is no error and signals nothing", async (context) => {
  const { context: webContext, signals } = stage(context);
  const first = await stopWeb(webContext);
  const second = await stopWeb(webContext);
  assert.equal(first.state, "stopped");
  assert.equal(second.state, "stopped");
  assert.deepEqual(signals, []);
});

void test("prints a stopped state as text, and no log before the first start", async (context) => {
  const { context: webContext, printed, root } = stage(context);
  assert.equal(await runWeb(["status"], webContext), 0);
  assert.equal(
    printed[0],
    `web app: stopped\nurl:     ${blockUrl}\nlogs:    ${webPaths(root).log}`,
  );
  await assert.rejects(
    runWeb(["logs"], webContext),
    /No log at .*web\.log; start/u,
  );
});

void test("prints a start as one JSON object", async (context) => {
  const { context: webContext, printed, root } = stage(context);
  const code = await runWeb(
    ["start", "--json", "--public", "https://host.example:4177"],
    webContext,
  );
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(printed[0] ?? ""), {
    logs: webPaths(root).log,
    pid: serverPid,
    port: blockPort,
    publicUrl: "https://host.example:4177",
    state: "running",
    url: blockUrl,
  });
});

void test("prints a running state as text, then the log", async (context) => {
  const { context: webContext, printed, root } = stage(context);
  await runWeb(["start", "--public", "https://host.example:4177"], webContext);
  assert.equal(await runWeb(["status"], webContext), 0);
  assert.match(
    printed[1] ?? "",
    /^web app: running\nurl: {5}http:\/\/127\.0\.0\.1:26002\npublic: {2}https:\/\/host\.example:4177\npid: {5}4242\n/u,
  );
  assert.equal(await runWeb(["logs"], webContext), 0);
  assert.equal(printed[2], readFileSync(webPaths(root).log, "utf8").trimEnd());
});

void test("prints a stop as JSON, and formats a state as compact JSON", async (context) => {
  const { context: webContext, printed } = stage(context);
  await runWeb(["start"], webContext);
  await runWeb(["stop", "--json"], webContext);
  const stopped = /** @type {{ state: string }} */ (
    JSON.parse(printed[1] ?? "")
  );
  assert.equal(stopped.state, "stopped");
  assert.equal(
    formatWebState({ logs: "/log", port: 1, state: "stopped", url: "u" }, true),
    '{"logs":"/log","port":1,"state":"stopped","url":"u"}',
  );
});
