import { execFileSync } from "node:child_process";
import { closeSync, constants, existsSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

import { summarize } from "../../statistics/index.mjs";
import { indexes, inOrder } from "../tools/tools.mjs";
import { usageMeter } from "../tools/usage.mjs";

import { markerOf } from "./workload.mjs";

/**
 * The scenarios. Each gets a `Bench`, one tool's session with a client
 * attached, and returns its metrics' values.
 */

/** @typedef {import("../tools/client.mjs").Client} Client */
/** @typedef {import("../tools/tools.mjs").ToolSession} ToolSession */
/** @typedef {import("../tools/usage.mjs").Selection} Selection */
/** @typedef {import("../tools/usage.mjs").WindowUsage} WindowUsage */
/**
 * @typedef {Readonly<{
 *   attachSamples: number;
 *   echoSamples: number;
 *   printBytes: number;
 *   quick: boolean;
 *   redrawSeconds: number;
 *   scrollbackLines: number;
 *   settle: number;
 *   timeout: number;
 *   window: number;
 * }>} Plan
 */
/** `settle` (default: the plan's) waits for drawing after `done`. @typedef {Readonly<{ done: (elapsed: number) => boolean; settle?: number; start?: () => void }>} Window */
/**
 * @typedef {Readonly<{
 *   attach: () => Client;
 *   client: Client;
 *   measure: (window: Window) => Promise<WindowUsage>;
 *   plan: Plan;
 *   session: ToolSession;
 *   state: string;
 *   workload: (pane: string, arguments_: ReadonlyArray<string>) => Promise<void>;
 * }>} Bench
 */
/** @typedef {Readonly<Record<string, number>>} Values */
/** @typedef {Readonly<{ metrics: ReadonlyArray<string>; name: string; panes?: number; run: (bench: Bench) => Promise<Values> }>} Scenario */

/** The same for every tool and both plans. */
export const conditions = Object.freeze({
  columns: 200,
  rows: 50,
  scrollback: 100_000,
  shell: "/bin/sh",
});

const mebibyte = 1024 * 1024;

/** The full suite, or `quick` for a smoke run under a minute. @param {boolean} quick @returns {Plan} */
export const planFor = (quick) =>
  quick
    ? {
        attachSamples: 2,
        echoSamples: 10,
        printBytes: 4 * mebibyte,
        quick,
        redrawSeconds: 1,
        scrollbackLines: 10_000,
        settle: 200,
        timeout: 30_000,
        window: 1000,
      }
    : {
        attachSamples: 5,
        echoSamples: 50,
        printBytes: 100 * mebibyte,
        quick,
        redrawSeconds: 20,
        scrollbackLines: 100_000,
        settle: 1000,
        timeout: 180_000,
        window: 20_000,
      };

const sampleInterval = 250;
const usageMetrics = Object.freeze([
  "terminal.cpu.ms",
  "terminal.memory.bytes",
  "terminal.disk.bytes",
  "terminal.pane.cpu.ms",
  "terminal.pane.memory.bytes",
  "terminal.pane.disk.bytes",
]);
/** Letters nothing else on the screen shows, one per echo sample, each one UTF-16 unit. */
const echoLetters = "αβγδεζηθικλμνξοπρστυφχψω";

/**
 * Waits until `markers` show in the client after `action` ran; the watch
 * starts first, so a fast draw still counts.
 * @param {Client} client @param {ReadonlyArray<string>} markers @param {() => Promise<unknown>} action
 */
export const drawnAfter = async (client, markers, action) => {
  const seen = client.waitFor(markers, 30_000);
  // Handled at once, so a client that fails while `action` runs cannot end
  // the run; `await seen` still throws.
  seen.catch(() => 0);
  await action();
  return seen;
};

/** Opens the FIFO for writing once its workload reads it. @param {string} path @param {number} deadline @returns {Promise<number>} */
const openWhenRead = async (path, deadline) => {
  try {
    return openSync(path, constants.O_WRONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (!(error instanceof Error) || Reflect.get(error, "code") !== "ENXIO")
      throw error;
    if (performance.now() > deadline)
      throw new Error("The workload never started.", { cause: error });
    await sleep(50);
    return openWhenRead(path, deadline);
  }
};

/**
 * Opens every FIFO for writing once its workload reads it; on a failure,
 * closes the ones it opened.
 * @param {ReadonlyArray<string>} paths @returns {Promise<ReadonlyArray<number>>}
 */
const openWriters = async (paths) => {
  const deadline = performance.now() + 20_000;
  /** @type {Array<number>} */
  const opened = [];
  try {
    await inOrder(paths, async (path) => {
      opened.push(await openWhenRead(path, deadline));
    });
    return opened;
  } catch (error) {
    opened.forEach((descriptor) => {
      closeSync(descriptor);
    });
    throw error;
  }
};

/**
 * Starts a workload in each pane, each waiting on its own FIFO, and measures
 * from the moment they all start until all finished.
 * @param {Bench} bench @param {ReadonlyArray<string>} panes @param {ReadonlyArray<string>} arguments_
 */
const measureWorkload = async (bench, panes, arguments_) => {
  const files = panes.map((_, index) => ({
    done: join(bench.state, `done-${String(index)}`),
    start: join(bench.state, `start-${String(index)}`),
  }));
  files.forEach(({ start }) => execFileSync("mkfifo", ["-m", "600", start]));
  await inOrder(panes, (pane, index) => {
    const { done = "", start = "" } = files[index] ?? {};
    return bench.workload(pane, [...arguments_, start, done]);
  });
  const writers = await openWriters(files.map(({ start }) => start));
  return bench.measure({
    done: () => files.every(({ done }) => existsSync(done)),
    start: () => {
      writers.forEach((descriptor) => {
        writeSync(descriptor, "go");
        closeSync(descriptor);
      });
    },
  });
};

/**
 * Samples the tool's usage from `window.start` until `window.done`, then
 * once more after the settle time, when the tool has drawn what it read.
 * @param {Selection} selection @param {Plan} plan @param {Window} window
 */
export const measureWindow = async (
  selection,
  plan,
  { done, settle = plan.settle, start },
) => {
  const meter = usageMeter(selection);
  start?.();
  const started = performance.now();
  const step = async () => {
    await sleep(sampleInterval);
    meter.sample();
    const elapsed = performance.now() - started;
    if (done(elapsed)) return;
    if (elapsed > plan.timeout)
      throw new Error(`The window passed ${String(plan.timeout)} ms.`);
    await step();
  };
  await step();
  await sleep(settle);
  meter.sample();
  return meter.finish();
};

/**
 * A terminal's cost and a pane's, that cost over the scenario's panes
 * (D-177). No tool here runs a Node, so a terminal's cost is its total.
 * @param {WindowUsage} usage @param {number} panes @returns {Values}
 */
export const withPanes = (usage, panes) => ({
  ...usage,
  ["terminal.pane.cpu.ms"]: usage["terminal.cpu.ms"] / panes,
  ["terminal.pane.disk.bytes"]: usage["terminal.disk.bytes"] / panes,
  ["terminal.pane.memory.bytes"]: usage["terminal.memory.bytes"] / panes,
});

/** @param {string} name @param {number} panes @param {(bench: Bench) => Promise<WindowUsage>} measure @returns {Scenario} */
const usageScenario = (name, panes, measure) => ({
  metrics: usageMetrics,
  name,
  panes,
  run: async (bench) => withPanes(await measure(bench), panes),
});

/** One keystroke, until its echo shows, then ^U to clear the line. @param {Client} client @param {number} index */
const echoOnce = async (client, index) => {
  const letter = echoLetters.charAt(index % echoLetters.length);
  const sent = performance.now();
  const seen = client.waitFor([letter], 5000);
  client.write(letter);
  const latency = (await seen) - sent;
  client.write("\u0015");
  await sleep(40 + (index % 4) * 15);
  return latency;
};

/** @param {Bench} bench @returns {Promise<Values>} */
const echo = async (bench) => {
  await drawnAfter(bench.client, [markerOf("E")], () =>
    bench.workload(bench.session.firstPane, ["hold", "E"]),
  );
  await sleep(bench.plan.settle);
  const latencies = await inOrder(
    indexes(bench.plan.echoSamples + 2),
    (index) => echoOnce(bench.client, index),
  );
  // The first two keystrokes warm the path up.
  return { ["terminal.echo.ms"]: summarize(latencies.slice(2)).p95 };
};

/** @param {Bench} bench @param {ReadonlyArray<string>} markers */
const attachOnce = async (bench, markers) => {
  const started = performance.now();
  const client = bench.attach();
  try {
    const drawn = await client.waitFor(markers, 20_000);
    return drawn - started;
  } finally {
    await client.close();
    await sleep(300);
  }
};

/** @param {Bench} bench @returns {Promise<Values>} */
const attach = async (bench) => {
  const panes = [
    bench.session.firstPane,
    ...(await bench.session.addPanes(9, true)),
  ];
  const markers = panes.map((_, index) => markerOf(`A${String(index)}`));
  await drawnAfter(bench.client, markers, () =>
    inOrder(panes, (pane, index) =>
      bench.workload(pane, ["hold", `A${String(index)}`]),
    ),
  );
  const times = await inOrder(indexes(bench.plan.attachSamples), () =>
    attachOnce(bench, markers),
  );
  return { ["terminal.attach.ms"]: summarize(times).median };
};

/** @param {number} count @returns {Scenario} */
const idle = (count) =>
  usageScenario(`idle-${String(count)}`, count, async (bench) => {
    await bench.session.addPanes(count - 1, false);
    await sleep(bench.plan.settle * 2);
    // Idle shells draw nothing, so the window is the plan's and no more.
    return bench.measure({
      done: (elapsed) => elapsed >= bench.plan.window,
      settle: 0,
    });
  });

/** The hidden pane is the session's second. @param {boolean} visible @returns {Scenario} */
const print = (visible) =>
  usageScenario(
    visible ? "print-visible" : "print-hidden",
    visible ? 1 : 2,
    async (bench) => {
      const panes = visible
        ? [bench.session.firstPane]
        : await bench.session.addPanes(1, false);
      return measureWorkload(bench, panes, [
        "print",
        String(bench.plan.printBytes),
      ]);
    },
  );

/** @type {ReadonlyArray<Scenario>} */
export const scenarios = Object.freeze([
  idle(1),
  idle(10),
  idle(50),
  print(true),
  print(false),
  usageScenario("redraw-4", 4, async (bench) => {
    const panes = [
      bench.session.firstPane,
      ...(await bench.session.addPanes(3, true)),
    ];
    return measureWorkload(bench, panes, [
      "redraw",
      String(bench.plan.redrawSeconds),
    ]);
  }),
  usageScenario("scrollback", 1, (bench) =>
    measureWorkload(
      bench,
      [bench.session.firstPane],
      ["lines", String(bench.plan.scrollbackLines)],
    ),
  ),
  { metrics: ["terminal.echo.ms"], name: "echo", run: echo },
  { metrics: ["terminal.attach.ms"], name: "attach-10", run: attach },
]);
