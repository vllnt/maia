import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";

import { underRun } from "../lab.mjs";
import { planLab } from "../nodes/record.mjs";
import { runStress } from "../scenarios/stress.mjs";

import { fakeNodes, quietSystem, roots } from "./fake-nodes.mjs";

/**
 * A stress run under the lab lock in a process of its own, for the signal
 * tests: `node interrupted-run.mjs <repository>`. It prints `ready` once a
 * create is pending, waits for SIGINT or SIGTERM to abort the run, and ends
 * with one JSON line that says what it saw: the state of the lock and the
 * gateway at every Session stop and along the way, and the signal listeners
 * left behind.
 */

const [root = ""] = process.argv.slice(2);
const lock = join(root, ".cache", "dev", "lab.lock");

/** @type {AbortSignal | undefined} */
let received;
/** @type {Array<string>} */
const trace = [];
/** @type {Array<string>} */
const stops = [];

/** The gateway and the lock as one word, such as `up+held`. Checks the lock before the gateway, so `up+free` means a run released the lock while its gateway still listened. @param {string | undefined} url */
const stateOf = async (url) => {
  const held = existsSync(lock);
  const status = await globalThis.fetch(url ?? "").then(
    (response) => response.status,
    () => "down",
  );
  return `${status === 404 ? "up" : "down"}+${held ? "held" : "free"}`;
};

const fake = fakeNodes({
  answerCreate: "lost",
  beforeAnswer: async () => {
    process.stdout.write("ready\n");
    await new Promise((resolve) => {
      received?.addEventListener("abort", resolve, { once: true });
    });
  },
  onStop: async () => {
    stops.push(await stateOf(fake.urls.get("1")));
  },
});

const poll = setInterval(() => {
  void stateOf(fake.urls.get("1")).then((state) => {
    if (trace.at(-1) !== state) trace.push(state);
  });
}, 2);

const result = await underRun(root, (signal) => {
  received = signal;
  const lab = planLab({ count: 2, root, tmpdir: tmpdir() });
  return runStress({
    cli: fake.cli,
    cliAsync: fake.cliAsync,
    gatewayPort: 0,
    nodes: lab.nodes.map((node, index) => ({
      ...node,
      pid: roots[index] ?? 0,
    })),
    options: { concurrency: 2, inject: {}, turns: 4 },
    root,
    sampleMilliseconds: 5,
    settleMilliseconds: 0,
    signal,
    system: quietSystem(),
  });
});
clearInterval(poll);
trace.push(await stateOf(fake.urls.get("1")));

process.stdout.write(
  `${JSON.stringify({
    failed: result.failed,
    interrupted: result.summary.interrupted,
    listeners: {
      sigint: process.listenerCount("SIGINT"),
      sigterm: process.listenerCount("SIGTERM"),
    },
    sessions: fake.sessions.size,
    stopped: [...fake.sessions.values()].every((session) => session.stopped),
    stops,
    trace,
    unresolved: result.summary.unresolved,
  })}\n`,
);
