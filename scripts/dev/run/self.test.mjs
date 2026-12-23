import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  exclusively,
  formatSelfState,
  parseSelfArguments,
  readNodeRecord,
  selfPaths,
  selfState,
  startSelf,
  stopSelf,
  writeNodeRecord,
} from "./self.mjs";

const profile = "dev-fix-login-0a1b2c";
const nodePid = 5151;
const started = "Sun Dec  6 03:00:00 2026";
const origin = "http://127.0.0.1:41234";
const front = "https://127.0.0.1:26005";

/** @type {import("./web.mjs").WebState} */
const webRunning = {
  front,
  logs: "/w/.maia/dev/web.log",
  node: origin,
  pid: 6161,
  port: 26_002,
  state: "running",
  url: "http://127.0.0.1:26002",
};

/**
 * @typedef {Readonly<{
 *   configuredAt?: number;
 *   ignoresTerm?: boolean;
 *   readyAfter?: number;
 *   running?: Readonly<{ pid: number; started: string }>;
 *   unknown?: boolean;
 * }>} HostOptions
 */

/**
 * What the descriptor says of the table's Node: `unknown` until it has been
 * polled `readyAfter` times.
 * @param {Map<number, { ready: boolean; started: string }>} processes @param {HostOptions} options
 * @returns {() => import("./self.mjs").NodeLiveness}
 */
const livenessOf = (processes, { readyAfter = 1, unknown = false }) => {
  const polls = { count: 0 };
  return () => {
    const [entry] = processes;
    if (unknown || entry === undefined) {
      return { state: unknown ? "unknown" : "stopped" };
    }
    const [pid, found] = entry;
    polls.count += 1;
    found.ready ||= polls.count > readyAfter;
    return found.ready ? { pid, state: "running" } : { state: "unknown" };
  };
};

/**
 * A web app that records its calls. @param {string[]} calls
 * @returns {import("./self.mjs").SelfHost["web"]}
 */
const createWeb = (calls) => ({
  start: (node) => {
    calls.push(`web start ${node}`);
    return Promise.resolve(webRunning);
  },
  state: () => webRunning,
  stop: () => {
    calls.push("web stop");
    return Promise.resolve({ ...webRunning, state: "stopped" });
  },
});

/**
 * A process table that holds one Node at most, which publishes its
 * descriptor after `readyAfter` polls, and the signals sent to it.
 * @param {HostOptions} options @param {string[]} calls
 */
const createNodeTable = (options, calls) => {
  const { ignoresTerm, running } = options;
  const processes = new Map(
    running === undefined
      ? []
      : [[running.pid, { ready: true, started: running.started }]],
  );
  const signals = /** @type {Array<[number, string | number]>} */ ([]);
  return {
    /** @param {number} pid */
    identityOf: (pid) =>
      processes.has(pid)
        ? { pgid: pid, started: processes.get(pid)?.started ?? "" }
        : undefined,
    launchNode: () => {
      calls.push("launch");
      processes.set(nodePid, { ready: false, started });
      return nodePid;
    },
    nodeState: livenessOf(processes, options),
    origin: () => (processes.size > 0 ? origin : undefined),
    processes,
    /** @param {number} pid @param {NodeJS.Signals | 0} signal */
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      if (signal === "SIGTERM" && ignoresTerm !== true) processes.delete(pid);
      return processes.has(pid);
    },
    signals,
  };
};

/**
 * A fake host over that table, and a web app that records its calls.
 * @param {HostOptions} [options]
 */
const createHost = (options = {}) => {
  const clock = { time: 0 };
  const calls = /** @type {string[]} */ ([]);
  const { processes, signals, ...table } = createNodeTable(options, calls);
  /** @type {import("./self.mjs").SelfHost} */
  const host = {
    ...table,
    build: () => {
      calls.push("build");
    },
    configure: (named) => {
      calls.push(`configure ${named}`);
      return options.configuredAt ?? 0;
    },
    now: () => clock.time,
    sleep: (milliseconds) => {
      clock.time += milliseconds;
      return Promise.resolve();
    },
    web: createWeb(calls),
  };
  return { calls, host, processes, signals };
};

/**
 * A worktree root and a context over a fake host.
 * @param {import("node:test").TestContext} context @param {HostOptions} [options]
 */
const stage = (context, options) => {
  const root = mkdtempSync(join(tmpdir(), "maia-dev-self-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const fake = createHost(options);
  /** @type {import("./self.mjs").SelfContext} */
  const selfContext = {
    front,
    head: "wt/fix-login@0123456",
    host: fake.host,
    isolation: {
      maiaHome: join(root, ".cache", "dev", "maia-home"),
      name: "fix-login",
      portSlot: 60,
      profile,
      schemaVersion: 1,
    },
    root,
  };
  return { ...fake, context: selfContext, root };
};

void test("parses the three commands and --json, and refuses anything else", () => {
  assert.deepEqual(parseSelfArguments(["start"]), {
    command: "start",
    json: false,
  });
  assert.deepEqual(parseSelfArguments(["stop", "--json"]), {
    command: "stop",
    json: true,
  });
  [
    [],
    ["restart"],
    ["start", "--desktop"],
    ["status", "--json", "--json"],
  ].forEach((wrong) => {
    assert.throws(() => parseSelfArguments(wrong), /Usage: pnpm dev:self/u);
  });
});

void test("start builds and starts the Node, waits for it, then starts the web app for its origin", async (context) => {
  const {
    calls,
    context: selfContext,
    root,
  } = stage(context, {
    readyAfter: 3,
  });
  const state = await startSelf(selfContext);
  assert.deepEqual(calls, [
    `configure ${front}`,
    "build",
    "launch",
    `web start ${origin}`,
  ]);
  assert.equal(readNodeRecord(root, profile)?.pid, nodePid);
  assert.deepEqual(state.node, {
    log: selfPaths(root).log,
    origin,
    owned: true,
    pid: nodePid,
    state: "running",
  });
  assert.equal(state.signIn, `pnpm maia panel open --origin ${front}`);
  assert.equal(state.head, "wt/fix-login@0123456");
});

void test("start uses a Node that already runs with the same panel_origin, and never stops it", async (context) => {
  const running = { pid: 7171, started };
  const { calls, context: selfContext, signals } = stage(context, { running });
  const state = await startSelf(selfContext);
  assert.deepEqual(calls, [`configure ${front}`, `web start ${origin}`]);
  assert.equal(state.node.owned, false);
  assert.match(
    formatSelfState(state, false),
    /not started by dev:self: stop it where it runs/u,
  );
  await stopSelf(selfContext);
  assert.deepEqual(signals, []);
});

void test("start refuses a running Node that started before its panel_origin, and a Node between states", async (context) => {
  const configured = stage(context, {
    configuredAt: Date.parse(`${started} UTC`) + 1000,
    running: { pid: 7171, started },
  });
  await assert.rejects(
    startSelf(configured.context),
    /pid 7171\) started before its config\.toml last changed/u,
  );
  await assert.rejects(startSelf(configured.context), /last changed/u);
  const unknown = stage(context, { unknown: true });
  await assert.rejects(
    startSelf(unknown.context),
    /is starting or did not stop cleanly/u,
  );
  assert.equal(configured.calls.includes("launch"), false);
  assert.equal(unknown.calls.includes("launch"), false);
});

void test("start uses a Node that started in the same second as the last config change", async (context) => {
  const { calls, context: selfContext } = stage(context, {
    configuredAt: Date.parse(`${started} UTC`) + 999,
    running: { pid: 7171, started },
  });
  await startSelf(selfContext);
  assert.deepEqual(calls.at(-1), `web start ${origin}`);
});

void test("a web app that fails after the Node started says the Node keeps running", async (context) => {
  const { context: base } = stage(context);
  const host = {
    ...base.host,
    web: {
      ...base.host.web,
      start: () =>
        Promise.reject(new Error("Port 26005 is in use by pid 777.")),
    },
  };
  await assert.rejects(
    startSelf({ ...base, host }),
    /in use by pid 777\.\nThe dev Node keeps running; pnpm dev:self stop ends it\./u,
  );
});

void test("a second start or stop in the same worktree refuses while one runs, and the lock goes after", async (context) => {
  const { root } = stage(context);
  const first = exclusively(root, () => delay(20).then(() => "first"));
  await assert.rejects(
    exclusively(root, () => Promise.resolve("second")),
    /Another pnpm dev:self start or stop runs in this worktree/u,
  );
  assert.equal(await first, "first");
  assert.equal(await exclusively(root, () => Promise.resolve("next")), "next");
});

void test("a Node that never gets ready is stopped and the start fails", async (context) => {
  const { context: selfContext, signals } = stage(context, {
    readyAfter: Number.POSITIVE_INFINITY,
  });
  await assert.rejects(startSelf(selfContext), /did not get ready in time/u);
  assert.deepEqual(signals, [[nodePid, "SIGTERM"]]);
});

void test("stop ends the web app, then the recorded Node by its PID alone, and clears the record", async (context) => {
  const { calls, context: selfContext, root, signals } = stage(context);
  await startSelf(selfContext);
  const state = await stopSelf(selfContext);
  assert.deepEqual(calls.slice(-1), ["web stop"]);
  assert.deepEqual(signals.slice(0, 2), [
    [nodePid, "SIGTERM"],
    [nodePid, 0],
  ]);
  assert.equal(existsSync(selfPaths(root).record), false);
  assert.equal(state.node.state, "stopped");
});

void test("stop signals nothing to a recycled PID, and says when the Node outlives the wait", async (context) => {
  const recycled = stage(context, {
    running: { pid: nodePid, started: "Mon Dec  7 09:00:00 2026" },
  });
  writeNodeRecord(recycled.root, { pid: nodePid, profile, started });
  await stopSelf(recycled.context);
  assert.deepEqual(recycled.signals, []);

  const stubborn = stage(context, {
    ignoresTerm: true,
    running: { pid: nodePid, started },
  });
  writeNodeRecord(stubborn.root, { pid: nodePid, profile, started });
  await assert.rejects(stopSelf(stubborn.context), /did not stop within 60 s/u);
  assert.equal(
    stubborn.signals.some(([, signal]) => signal === "SIGKILL"),
    false,
  );
});

void test("status reads without starting or stopping anything, and prints the sign-in once both run", (context) => {
  const {
    calls,
    context: selfContext,
    signals,
  } = stage(context, {
    running: { pid: 7171, started },
  });
  const state = selfState(selfContext);
  assert.deepEqual(calls, []);
  assert.deepEqual(signals, []);
  const text = formatSelfState(state, false);
  assert.match(text, /^profile: {3}dev-fix-login-0a1b2c$/mu);
  assert.match(text, /^HEAD: {6}wt\/fix-login@0123456$/mu);
  assert.match(text, /^web app: {3}running, https:\/\/127\.0\.0\.1:26005/mu);
  assert.match(text, /^sign in: {3}pnpm maia panel open --origin/mu);
  assert.deepEqual(JSON.parse(formatSelfState(state, true)), state);
});
