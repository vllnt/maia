import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, homedir, loadavg, release, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { isDirectRun, repositoryRoot } from "../../dev/environment.mjs";

import {
  conditions,
  drawnAfter,
  measureWindow,
  planFor,
  scenarios,
} from "./scenarios/scenarios.mjs";
import { markerOf, workloadLine } from "./scenarios/workload.mjs";
import { startClient } from "./tools/client.mjs";
import { footprintLines } from "./tools/footprint.mjs";
import { builtInTools, inOrder, loadTool } from "./tools/tools.mjs";
import { markedProcesses, markerVariable, readUsage } from "./tools/usage.mjs";

/**
 * Runs every scenario on each tool and prints one JSON sample per line; an
 * external tool's samples go to a file outside the repository instead.
 */

/** @typedef {import("./scenarios/scenarios.mjs").Bench} Bench */
/** @typedef {import("./scenarios/scenarios.mjs").Plan} Plan */
/** @typedef {import("./scenarios/scenarios.mjs").Scenario} Scenario */
/** @typedef {import("./tools/tools.mjs").Tool} Tool */
/** @typedef {import("./tools/tools.mjs").ToolSession} ToolSession */
/** @typedef {import("../collect/suites/runtime.mjs").Sample} Sample */

/** The variables a person may set; each one is optional. */
const variables = Object.freeze({
  adapter: "MAIA_TERMINAL_ADAPTER",
  cache: "XDG_CACHE_HOME",
  results: "MAIA_TERMINAL_RESULTS",
});

/** @param {string} line */
const progress = (line) => {
  process.stderr.write(`terminal: ${line}\n`);
};

/** @param {unknown} error */
const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

/**
 * On disk, so the tools' writes reach write_bytes (writes to tmpfs never
 * do), and short, so a socket path inside it fits in 108 bytes.
 */
const stateRoot = () =>
  join(
    process.env[variables.cache] ?? join(homedir(), ".cache"),
    "maia-os",
    "terminal",
  );

/** The minimal environment every tool starts with. @param {string} state @param {string} marker */
const toolEnvironment = (state, marker) => ({
  ["HOME"]: state,
  ["LANG"]: "C.UTF-8",
  ["LC_ALL"]: "C.UTF-8",
  ["LOGNAME"]: process.env.LOGNAME ?? "",
  [markerVariable]: marker,
  ["PATH"]: "/usr/local/bin:/usr/bin:/bin",
  ["SHELL"]: conditions.shell,
  ["TERM"]: "xterm-256color",
  ["TMPDIR"]: state,
  ["USER"]: process.env.USER ?? "",
});

/** @param {ReadonlyArray<number>} pids */
const killAll = (pids) => {
  pids.forEach((pid) => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It exited meanwhile.
    }
  });
};

/** Waits for a scenario's processes to exit, then kills what remains. @param {string} marker @param {number} deadline @returns {Promise<void>} */
const reap = async (marker, deadline) => {
  const left = markedProcesses(marker);
  if (left.length === 0) return;
  if (performance.now() < deadline) {
    await sleep(100);
    await reap(marker, deadline);
    return;
  }
  progress(`killing ${String(left.length)} leftover processes`);
  killAll(left);
};

/** @param {Readonly<{ marker: string; plan: Plan; session: ToolSession; state: string }>} input @returns {Bench} */
const benchFor = ({ marker, plan, session, state }) => {
  const screen = {
    columns: conditions.columns,
    environment: session.environment,
    rows: conditions.rows,
  };
  const selection = { executables: session.executables, marker };
  return {
    attach: () => startClient(session.attach, screen),
    client: startClient(session.attach, screen),
    measure: (window) => measureWindow(selection, plan, window),
    plan,
    session,
    state,
    workload: (pane, arguments_) => session.run(pane, workloadLine(arguments_)),
  };
};

/** @param {Scenario} scenario @param {string} subject @param {Readonly<Record<string, number>>} values @returns {ReadonlyArray<Sample>} */
const samplesOf = (scenario, subject, values) =>
  scenario.metrics.map((metric) => ({
    metric,
    subject,
    value: values[metric] ?? Number.NaN,
  }));

/** @param {string} metric @param {string} reason @param {string} [subject] @returns {Sample} */
const unavailableSample = (metric, reason, subject) => ({
  metric,
  reason,
  status: "unavailable",
  ...(subject === undefined ? {} : { subject }),
});

/** @param {Scenario} scenario @param {string} subject @param {unknown} error */
const unavailableOf = (scenario, subject, error) =>
  scenario.metrics.map((metric) =>
    unavailableSample(metric, `${scenario.name}: ${messageOf(error)}`, subject),
  );

/** @param {string} subject @param {Readonly<{ started: number; values: Readonly<Record<string, number>> }>} result */
const report = (subject, { started, values }) => {
  const seconds = Math.round((performance.now() - started) / 1000);
  progress(`${subject} ${JSON.stringify(values)} (${String(seconds)} s)`);
};

/**
 * Opens the tool, attaches the main client and runs the scenario; each step
 * that needs undoing adds its cleanup to the front of `cleanups`.
 * @param {Readonly<{ id: string; marker: string; plan: Plan; scenario: Scenario; state: string; tool: Tool }>} input
 * @param {Array<() => Promise<void>>} cleanups
 */
const measureScenario = async (
  { id, marker, plan, scenario, state, tool },
  cleanups,
) => {
  const session = await tool.open({
    ...conditions,
    environment: toolEnvironment(state, marker),
    id,
    state,
  });
  cleanups.unshift(() => session.stop());
  const bench = benchFor({ marker, plan, session, state });
  cleanups.unshift(() => bench.client.close());
  await drawnAfter(bench.client, [markerOf("R")], () =>
    bench.workload(session.firstPane, ["marker", "R"]),
  );
  return scenario.run(bench);
};

/**
 * One scenario on one tool, from a fresh state directory to cleanup.
 * @param {Readonly<{ plan: Plan; runId: string; scenario: Scenario; tool: Tool }>} input
 * @returns {Promise<ReadonlyArray<Sample>>}
 */
const runScenario = async ({ plan, runId, scenario, tool }) => {
  const id = randomBytes(3).toString("hex");
  const marker = `${runId}-${id}`;
  const subject = `${tool.name}/${plan.quick ? "quick/" : ""}${scenario.name}`;
  mkdirSync(stateRoot(), { mode: 0o700, recursive: true });
  const state = mkdtempSync(join(stateRoot(), `${runId}-`));
  const started = performance.now();
  /** @type {Array<() => Promise<void>>} */
  const cleanups = [];
  try {
    const input = { id, marker, plan, scenario, state, tool };
    const values = await measureScenario(input, cleanups);
    report(subject, { started, values });
    return samplesOf(scenario, subject, values);
  } catch (error) {
    progress(`${subject} unavailable: ${messageOf(error)}`);
    return unavailableOf(scenario, subject, error);
  } finally {
    await inOrder(cleanups, (cleanup) =>
      cleanup().catch((/** @type {unknown} */ error) => {
        progress(`${subject} cleanup: ${messageOf(error)}`);
      }),
    );
    await reap(marker, performance.now() + 3000);
    rmSync(state, { force: true, recursive: true });
  }
};

/**
 * A started Node holds startup garbage, more than twice its settled size,
 * until a collection about 100 s in (28 October 2026).
 */
const nodeIdleSeconds = 180;
const nodeReadySeconds = 60;

/** What the Node prints on stdout once it serves requests. */
const readyRecord = '"kind":"maia.node-api.ready"';

/** The built Node of a checkout. @param {string} root */
export const nodeBinary = (root) =>
  join(root, "services/node/dist/bin/maia-node.mjs");

/**
 * Whether `output` prints the ready record within `nodeReadySeconds`, before
 * `stop` aborts.
 * @param {import("node:stream").Readable} output @param {AbortSignal} stop
 * @returns {Promise<boolean>}
 */
const readyOf = (output, stop) =>
  new Promise((resolve) => {
    let tail = "";
    output.on("data", (/** @type {Buffer} */ chunk) => {
      const text = tail + chunk.toString("utf8");
      if (text.includes(readyRecord)) resolve(true);
      tail = text.slice(-readyRecord.length);
    });
    stop.addEventListener("abort", () => {
      resolve(false);
    });
    globalThis
      .setTimeout(() => {
        resolve(false);
      }, nodeReadySeconds * 1000)
      .unref();
  });

/**
 * Starts the built Node in `home`. `ready` resolves true once it prints its
 * ready record, false if it stops first; `ended` resolves with why it
 * stopped, and aborts `idle` first.
 * @param {string} binary @param {string} home @param {string} marker
 */
const startNode = (binary, home, marker) => {
  const node = spawn(process.execPath, [binary, "--profile", "metrics"], {
    env: { ...toolEnvironment(home, marker), ["MAIA_HOME"]: home },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const idle = new globalThis.AbortController();
  /** @type {Promise<string>} */
  const ended = new Promise((resolve) => {
    node.once("exit", (code, signal) => {
      idle.abort();
      resolve(`The Node exited (${String(code ?? signal)}) while idle.`);
    });
    node.once("error", (error) => {
      idle.abort();
      resolve(`The Node did not start: ${error.message}`);
    });
  });
  return { ended, idle, node, ready: readyOf(node.stdout, idle.signal) };
};

/**
 * The built Node's PSS `nodeIdleSeconds` after its ready record, with no
 * Session or terminal, in a throwaway home: `node.idle.memory.bytes`, which
 * the terminal suite reports as its base line (D-177). One uncounted start in
 * the same home comes first and warms the compile cache.
 * @param {string} metric @param {Readonly<{ root: string; runId: string }>} run
 * @returns {Promise<Sample>}
 */
const idleNode = async (metric, { root, runId }) => {
  const binary = nodeBinary(root);
  if (!existsSync(binary))
    return unavailableSample(metric, `Build the Node first: no ${binary}.`);
  mkdirSync(stateRoot(), { mode: 0o700, recursive: true });
  const home = mkdtempSync(join(stateRoot(), `${runId}-`));
  const marker = `${runId}-${randomBytes(3).toString("hex")}`;
  try {
    await coldStart(binary, home, marker);
    return await measureIdle(metric, binary, { home, marker });
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
};

/**
 * The first start in a profile compiles the bundle and fills its compile
 * cache (the launcher keeps it in the state folder), so it settles higher and
 * starts later than every later start. The runner reports this start and
 * never gates it; the measured start that follows runs on the warm cache.
 * @param {string} binary @param {string} home @param {string} marker
 */
const coldStart = async (binary, home, marker) => {
  const began = performance.now();
  const { idle, node, ready } = startNode(binary, home, marker);
  try {
    const started = await ready;
    const seconds = Math.round((performance.now() - began) / 100) / 10;
    progress(
      started
        ? `node cold start: ready after ${String(seconds)} s (not gated)`
        : "node cold start: not ready (not gated)",
    );
  } finally {
    idle.abort();
    node.kill("SIGTERM");
    await reap(marker, performance.now() + 10_000);
  }
};

/**
 * @param {string} metric @param {string} binary
 * @param {Readonly<{ home: string; marker: string }>} profile
 * @returns {Promise<Sample>}
 */
const measureIdle = async (metric, binary, { home, marker }) => {
  const { ended, idle, node, ready } = startNode(binary, home, marker);
  try {
    if (!(await ready) && !idle.signal.aborted) {
      const reason = `The Node was not ready within ${String(nodeReadySeconds)} s.`;
      return unavailableSample(metric, reason);
    }
    await sleep(nodeIdleSeconds * 1000, undefined, {
      signal: idle.signal,
    }).catch(() => 0);
    const usage = idle.signal.aborted ? undefined : readUsage(node.pid ?? 0);
    return usage === undefined
      ? unavailableSample(metric, await ended)
      : { metric, value: usage.pssBytes };
  } finally {
    node.kill("SIGTERM");
    await reap(marker, performance.now() + 10_000);
  }
};

/** A path with every symlink of its existing part resolved. @param {string} path @returns {string} */
const realPath = (path) =>
  existsSync(path)
    ? realpathSync(path)
    : join(realPath(dirname(path)), basename(path));

/** Where the external tool's results go, checked before any scenario runs. */
export const resultsDirectory = () => {
  const directory = realPath(
    resolve(
      process.env[variables.results] ?? join(tmpdir(), "maia-terminal-results"),
    ),
  );
  const path = relative(realpathSync(repositoryRoot), directory);
  if (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
    throw new Error(`${variables.results} must be outside the repository.`);
  return directory;
};

/**
 * Writes the external tool's samples to a file in `directory`.
 * @param {Readonly<{ directory: string; plan: Plan; samples: ReadonlyArray<Sample>; tool: Tool }>} input
 */
const writeExternal = ({ directory, plan, samples, tool }) => {
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const createdAt = new Date().toISOString();
  const path = join(
    directory,
    `terminal-${createdAt.replaceAll(":", "-")}.json`,
  );
  const document = {
    createdAt,
    environment: {
      cpuCount: cpus().length,
      cpuModel: cpus()[0]?.model ?? "unknown",
      kernel: release(),
      loadAverage: loadavg(),
      platform: process.platform,
    },
    measurements: samples,
    quick: plan.quick,
    tool: tool.name,
  };
  writeFileSync(path, `${JSON.stringify(document, undefined, 2)}\n`, {
    mode: 0o600,
  });
  return path;
};

/** Kills every process of this run and removes its state directories. @param {string} runId */
const cleanUp = (runId) => {
  killAll(markedProcesses(runId));
  const root = stateRoot();
  const names = existsSync(root) ? readdirSync(root) : [];
  names
    .filter((name) => name.startsWith(`${runId}-`))
    .forEach((name) => {
      rmSync(join(root, name), { force: true, recursive: true });
    });
};

/** The signals that end a run: Ctrl-C, a kill, a dropped terminal or SSH session. */
const endingSignals = /** @type {const} */ (["SIGHUP", "SIGINT", "SIGTERM"]);

/** Cleans up when the run ends, crashes or gets an ending signal. @param {string} runId */
const cleanUpOnExit = (runId) => {
  process.once("exit", () => {
    cleanUp(runId);
  });
  /** @param {NodeJS.Signals} signal */
  const handler = (signal) => {
    cleanUp(runId);
    endingSignals.forEach((name) => process.removeListener(name, handler));
    process.kill(process.pid, signal);
  };
  endingSignals.forEach((name) => process.once(name, handler));
};

/** @param {Tool} tool @param {ReadonlyArray<Sample>} samples @param {Readonly<{ directory: string; plan: Plan }>} where */
const emit = (tool, samples, { directory, plan }) => {
  if (!tool.external) {
    samples.forEach(print);
    return;
  }
  try {
    const path = writeExternal({ directory, plan, samples, tool });
    progress(`external tool results: ${path}`);
  } catch (error) {
    progress(`external tool results not written: ${messageOf(error)}`);
  }
};

/** @param {Sample} sample */
const print = (sample) => {
  process.stdout.write(`${JSON.stringify(sample)}\n`);
};

/**
 * Every scenario on each tool, then the base of the checkout's Node.
 * @param {Plan} plan @param {Readonly<{ root: string; runId: string }>} run
 */
const runSuite = async (plan, run) => {
  const directory = resultsDirectory();
  const adapter = process.env[variables.adapter] ?? "";
  const tools = [
    ...builtInTools(),
    ...(adapter === "" ? [] : [loadTool(adapter, true)]),
  ];
  await inOrder(tools, async (tool) => {
    const samples = await inOrder(scenarios, (scenario) =>
      runScenario({ plan, runId: run.runId, scenario, tool }),
    );
    footprintLines(tool.name, samples.flat()).forEach(progress);
    emit(tool, samples.flat(), { directory, plan });
  });
  const base = "terminal.node.base.bytes";
  print(
    plan.quick
      ? unavailableSample(base, "--quick leaves out the Node's idle minutes.")
      : await idleNode(base, run),
  );
};

/**
 * `--root` names the checkout whose built Node the run measures (default:
 * this one); `--node` measures `node.idle.memory.bytes` alone, for the `node`
 * suite.
 */
const main = async () => {
  const { values } = parseArgs({
    options: {
      node: { type: "boolean" },
      quick: { type: "boolean" },
      root: { type: "string" },
    },
    strict: true,
  });
  const run = {
    root: resolve(values.root ?? repositoryRoot),
    runId: randomBytes(3).toString("hex"),
  };
  cleanUpOnExit(run.runId);
  if (values.node === true)
    print(await idleNode("node.idle.memory.bytes", run));
  else await runSuite(planFor(values.quick === true), run);
};

if (isDirectRun(import.meta.url)) await main();
