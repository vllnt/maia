import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { renderComparisonTable } from "../../metrics/verdict/index.mjs";
import {
  isDirectRun,
  repositoryRoot,
  supportsNodeVersion,
} from "../environment.mjs";
import {
  isOwnedProfileDirectory,
  nodeState,
  processIsAlive,
} from "../isolation.mjs";
import {
  buildNode,
  developmentNodeArguments,
  requireIsolation,
} from "../node.mjs";
import { portBlock } from "../ports.mjs";

import { bindCli, bindCliAsync, ensureCli } from "./cli.mjs";
import {
  connectNode,
  gatewayName,
  readLabConfiguration,
  scrubLabEnvironment,
} from "./connect.mjs";
import {
  assertNodeDirectories,
  assertNoSymlinks,
  assertSocketPaths,
  busyLabNode,
  labDirectories,
  labEnvironment,
  labLock,
  labNodePaths,
  labRoot,
  labStateHome,
  leafFlags,
  makeDirectory,
  planLab,
  portShares,
  readLab,
  writeLab,
} from "./record.mjs";
import { runSmoke } from "./smoke.mjs";
import { describeStress, parseStressOptions, runStress } from "./stress.mjs";

/**
 * `pnpm dev:lab` runs up to four Maia Nodes side by side from this dev
 * worktree, each with its own profile, HOME, MAIA_HOME and Session ports and
 * an allow-listed environment, so none touches your real home (D-133).
 */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {Readonly<{ command: "up"; nodes?: number } | { command: "status" } | { apply: boolean; command: "connect" } | { command: "scenario" } | { command: "stress"; options: import("./stress.mjs").StressOptions } | { command: "down"; purge: boolean }>} LabCommand */
/** @typedef {Readonly<{ lab: Lab; node: LabNode; root: string }>} NodeTarget */

const usage = `Usage:
  pnpm dev:lab up [--nodes <1..4>]
  pnpm dev:lab status
  pnpm dev:lab connect [--yes]
  pnpm dev:lab scenario smoke --live
  pnpm dev:lab scenario stress [--concurrency <1..4>] [--turns <1..40>] [--inject <http5xx|malformed|timeout>=<n>,...] [--baseline <snapshot.json>]
  pnpm dev:lab down [--purge]`;

/** The offline gateway's port in the worktree's block, between the E2E ports and the Session leases. */
const gatewayPortOffset = 3;

const readyMilliseconds = 60_000;
const drainMilliseconds = 60_000;
const loopbackAddress = /^n(?:127\.0\.0\.1|\[::1\]):/u;

/** @type {ReadonlyMap<string, LabCommand>} */
const commands = new Map([
  ["connect", { apply: false, command: "connect" }],
  ["connect --yes", { apply: true, command: "connect" }],
  ["down", { command: "down", purge: false }],
  ["down --purge", { command: "down", purge: true }],
  ["scenario smoke --live", { command: "scenario" }],
  ["status", { command: "status" }],
  ["up", { command: "up" }],
]);

/**
 * Parses the exact argument shapes the lab accepts.
 * @param {ReadonlyArray<string>} arguments_
 * @returns {LabCommand}
 */
export const parseLabArguments = (arguments_) => {
  if (arguments_[0] === "scenario" && arguments_[1] === "stress") {
    return {
      command: "stress",
      options: parseStressOptions(arguments_.slice(2)),
    };
  }
  const line = arguments_.join(" ");
  const nodes = /^up --nodes ([1-4])$/u.exec(line)?.[1];
  if (nodes !== undefined) return { command: "up", nodes: Number(nodes) };
  const command = commands.get(line);
  if (command !== undefined) return command;
  throw new Error(
    line === "scenario smoke"
      ? "scenario smoke sends live prompts through the gateway; pass --live to allow it."
      : usage,
  );
};

/** Polls until the condition holds or the deadline passes. @param {() => boolean} condition @param {number} timeoutMilliseconds @returns {Promise<boolean>} */
const until = async (condition, timeoutMilliseconds) => {
  if (condition()) return true;
  if (timeoutMilliseconds <= 0) return false;
  await delay(200);
  return until(condition, timeoutMilliseconds - 200);
};

/**
 * Creates a Node's folders, its state home under the lab's TMPDIR included,
 * and refuses a symbolic link in them, before every launch. A Node that runs
 * keeps its folders unscanned: its tools make links there, and the scan guards
 * a launch.
 * @param {NodeTarget} target
 */
export const prepareNode = ({ lab, node, root }) => {
  [labNodePaths(root, node.name).directory, node.home, node.maiaHome].forEach(
    (path) => {
      makeDirectory(root, path);
    },
  );
  makeDirectory(lab.tmpdir, labStateHome(node, lab));
  if (nodeState(labDirectories(node, lab).runtime).state === "running") return;
  assertNodeDirectories(node, lab);
};

/** Starts the Node detached with its log as output; returns the exit code holder. @param {NodeTarget & Readonly<{ portRange: string }>} target */
export const launchNode = ({ lab, node, portRange, root }) => {
  const paths = labNodePaths(root, node.name);
  const log = openSync(paths.log, leafFlags(true), 0o600);
  const child = spawn(process.execPath, developmentNodeArguments(root, node), {
    cwd: paths.directory,
    detached: true,
    env: { ...labEnvironment(node, lab), ["MAIA_PORT_RANGE"]: portRange },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  child.unref();
  const exit = { code: /** @type {number | undefined} */ (undefined) };
  child.once("exit", (code) => {
    exit.code = code ?? 1;
  });
  return exit;
};

/** Starts one Node and waits for its connection descriptor. @param {NodeTarget & Readonly<{ portRange: string }>} target */
const startNode = async (target) => {
  const { runtime } = labDirectories(target.node, target.lab);
  if (nodeState(runtime).state === "running") return "already running";
  prepareNode(target);
  const exit = launchNode(target);
  const ready = await until(
    () => exit.code !== undefined || nodeState(runtime).state === "running",
    readyMilliseconds,
  );
  if (exit.code !== undefined || !ready) {
    const { log } = labNodePaths(target.root, target.node.name);
    throw new Error(
      `Lab Node ${target.node.name} ${exit.code === undefined ? "was not ready in 60 s" : `exited with ${String(exit.code)}`}; see ${log}.`,
    );
  }
  return "started";
};

/** Runs the action under the lab lock. @template T @param {string} root @param {() => Promise<T>} action */
const underLock = async (root, action) => {
  const release = labLock(root);
  try {
    return await action();
  } finally {
    release();
  }
};

/** @param {Lab | undefined} recorded @param {number | undefined} requested */
const assertSameSize = (recorded, requested) => {
  if (
    recorded !== undefined &&
    requested !== undefined &&
    recorded.nodes.length !== requested
  ) {
    throw new Error(
      `The lab has ${String(recorded.nodes.length)} Node(s); run pnpm dev:lab down --purge to resize it.`,
    );
  }
};

/** @param {string} root @param {number | undefined} requested */
const runUp = async (root, requested) => {
  const { portSlot } = requireIsolation(root);
  await underLock(root, async () => {
    const recorded = readLab(root);
    assertSameSize(recorded, requested);
    buildNode(root);
    ensureCli(root);
    const lab =
      recorded ?? planLab({ count: requested ?? 1, root, tmpdir: tmpdir() });
    assertSocketPaths(lab);
    lab.nodes.forEach((node) => {
      prepareNode({ lab, node, root });
    });
    if (recorded === undefined) writeLab(root, lab);
    const shares = portShares(portSlot, lab.nodes.length);
    const outcomes = await Promise.all(
      lab.nodes.map((node, index) =>
        startNode({ lab, node, portRange: shares[index] ?? "", root }),
      ),
    );
    lab.nodes.forEach((node, index) => {
      console.info(
        `Lab Node ${node.name} ${outcomes[index] ?? ""}: profile ${node.profile}, Session ports ${shares[index] ?? ""}.`,
      );
    });
  });
};

/** Whether every TCP listener of a process sits on loopback, per lsof. @param {number} pid @returns {"none" | "ok" | "unknown" | "violation"} */
const loopbackCheck = (pid) => {
  const result = spawnSync(
    "lsof",
    ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"],
    { encoding: "utf8" },
  );
  if (result.error) return "unknown";
  const addresses = result.stdout
    .split("\n")
    .filter((line) => line.startsWith("n"));
  if (addresses.length === 0) return "none";
  return addresses.every((line) => loopbackAddress.test(line))
    ? "ok"
    : "violation";
};

/** The recorded Nodes. @param {string} root */
const requireLab = (root) => {
  const lab = readLab(root);
  if (lab === undefined) {
    throw new Error("The lab has no Nodes yet; run pnpm dev:lab up first.");
  }
  return lab;
};

/** One Node's local state; `env` is what the lab gives the Node and its CLI calls. @param {NodeTarget & Readonly<{ portRange: string }>} target */
const nodeStatus = ({ lab, node, portRange, root }) => {
  const state = nodeState(labDirectories(node, lab).runtime);
  return {
    env: Object.fromEntries([
      ["HOME", node.home],
      ["MAIA_HOME", node.maiaHome],
      ["MAIA_PROFILE", node.profile],
      ["TMPDIR", lab.tmpdir],
      ["XDG_STATE_HOME", labStateHome(node, lab)],
    ]),
    log: labNodePaths(root, node.name).log,
    name: node.name,
    ports: portRange,
    profile: node.profile,
    state: state.state,
    ...(state.state === "running"
      ? { loopback: loopbackCheck(state.pid), pid: state.pid }
      : {}),
  };
};

/** @param {string} root */
const runStatus = (root) => {
  const { portSlot } = requireIsolation(root);
  const lab = requireLab(root);
  const shares = portShares(portSlot, lab.nodes.length);
  const report = lab.nodes.map((node, index) =>
    nodeStatus({ lab, node, portRange: shares[index] ?? "", root }),
  );
  console.info(JSON.stringify({ nodes: report }, undefined, 2));
  if (
    report.some((node) => "loopback" in node && node.loopback === "violation")
  ) {
    process.exitCode = 1;
  }
};

/** @typedef {{ connectNodeApi: (options: { profile: string; runtimeRootOverride: string }) => Promise<{ client: { shutdown: (input: { messageId: string }) => Promise<unknown> } }> }} NodeSdk */

/**
 * Asks the Node to shut down through the SDK, which authenticates the Node
 * first. It uses the SDK already built and never builds one: a build error must
 * not keep a Node running.
 * @param {NodeTarget} target
 */
const requestShutdown = async ({ lab, node, root }) => {
  const artifact = join(root, "packages", "sdk", "dist", "node", "index.js");
  if (!existsSync(artifact)) {
    throw new Error(
      "The SDK is not built, so the Node cannot be asked to stop. Run pnpm dev:lab up to build it, then run down again.",
    );
  }
  const sdk = /** @type {NodeSdk} */ (
    await import(pathToFileURL(artifact).href)
  );
  const { client } = await sdk.connectNodeApi({
    profile: node.profile,
    runtimeRootOverride: dirname(labDirectories(node, lab).runtime),
  });
  await client.shutdown({
    messageId: `lab_${randomUUID().replaceAll("-", "")}`,
  });
};

/**
 * Stops a running Node and waits for its process to exit, so a purge never
 * removes the state of a Node that still drains. A lock without a live
 * descriptor stays untouched.
 * @param {NodeTarget} target
 * @param {Readonly<{ drain?: number; shutdown?: (target: NodeTarget) => Promise<unknown> }>} [options]
 */
export const stopNode = async (target, options = {}) => {
  const { drain = drainMilliseconds, shutdown = requestShutdown } = options;
  const { runtime } = labDirectories(target.node, target.lab);
  const state = nodeState(runtime);
  if (state.state === "stopped") return "already stopped";
  if (state.state !== "running") {
    throw new Error(
      `Lab Node ${target.node.name} has a lock but no live descriptor (starting or crashed); nothing was stopped. Check its log, then remove ${runtime}.`,
    );
  }
  await shutdown(target);
  if (!(await until(() => !processIsAlive(state.pid), drain))) {
    throw new Error(
      `Lab Node ${target.node.name} (pid ${String(state.pid)}) did not exit in ${String(drain / 1000)} s; it still runs.`,
    );
  }
  return "stopped";
};

/** Deletes the lab root and the Nodes' state homes and runtime directories once every Node stopped. @param {string} root @param {Lab} lab */
export const purgeLab = (root, lab) => {
  if (busyLabNode(root) !== undefined) {
    throw new Error("A lab Node is not stopped; nothing was purged.");
  }
  lab.nodes.forEach((node) => {
    const { hash, runtime } = labDirectories(node, lab);
    if (isOwnedProfileDirectory(runtime, hash)) {
      rmSync(runtime, { force: true, recursive: true });
    }
    assertNoSymlinks(lab.tmpdir, labStateHome(node, lab));
    rmSync(labStateHome(node, lab), { force: true, recursive: true });
  });
  assertNoSymlinks(root, labRoot(root));
  rmSync(labRoot(root), { force: true, recursive: true });
};

/** @param {string} root @param {boolean} purge */
const runDown = async (root, purge) => {
  requireIsolation(root);
  await underLock(root, async () => {
    const lab = readLab(root);
    if (lab === undefined) return;
    const outcomes = await Promise.allSettled(
      lab.nodes.map((node) => stopNode({ lab, node, root })),
    );
    outcomes.forEach((outcome, index) => {
      console.info(
        `Lab Node ${lab.nodes[index]?.name ?? ""}: ${outcome.status === "fulfilled" ? outcome.value : String(outcome.reason)}`,
      );
    });
    if (outcomes.some(({ status }) => status === "rejected")) {
      throw new Error("Some lab Nodes did not stop; nothing was purged.");
    }
    if (purge) {
      purgeLab(root, lab);
      console.info(`Removed the lab root ${labRoot(root)}.`);
    }
  });
};

/** The recorded lab, with every Node running. @param {string} root */
const requireRunningLab = (root) => {
  const lab = requireLab(root);
  lab.nodes.forEach((node) => {
    if (nodeState(labDirectories(node, lab).runtime).state !== "running") {
      throw new Error(
        `Lab Node ${node.name} is not running; run pnpm dev:lab up.`,
      );
    }
  });
  return lab;
};

/** @param {Lab} lab */
const previewConnect = (lab) => {
  console.info(
    `Would add the gateway "${gatewayName}" (key piped from the key command to each Node's custody file) and approve codex and claude-code on lab Node(s) ${lab.nodes.map(({ name }) => name).join(", ")}. Nothing changed; pnpm dev:lab connect --yes does it.`,
  );
};

/** @param {string} name @param {PromiseSettledResult<import("./connect.mjs").ConnectResult>} outcome */
const reportConnect = (name, outcome) => {
  if (outcome.status === "rejected") {
    process.exitCode = 1;
    console.error(`Lab Node ${name}: ${String(outcome.reason)}`);
    return;
  }
  const { claude, codex, key } = outcome.value;
  if ([codex, claude].some((result) => result.startsWith("blocked"))) {
    process.exitCode = 1;
  }
  console.info(
    `Lab Node ${name}: gateway key ${key}; codex ${codex}; claude-code ${claude}`,
  );
};

/** @param {string} root @param {boolean} apply */
const runConnect = async (root, apply) => {
  requireIsolation(root);
  const configuration = readLabConfiguration(process.env);
  scrubLabEnvironment(process.env);
  const lab = requireRunningLab(root);
  if (!apply) {
    previewConnect(lab);
    return;
  }
  ensureCli(root);
  const outcomes = await Promise.allSettled(
    lab.nodes.map((node) => connectNode({ configuration, lab, node, root })),
  );
  outcomes.forEach((outcome, index) => {
    reportConnect(lab.nodes[index]?.name ?? "", outcome);
  });
};

/** @param {string} root */
const runScenario = (root) => {
  requireIsolation(root);
  const configuration = readLabConfiguration(process.env);
  scrubLabEnvironment(process.env);
  const lab = requireRunningLab(root);
  ensureCli(root);
  const summary = runSmoke({
    cli: bindCli({ lab, root }),
    configuration,
    nodes: lab.nodes,
    root,
  });
  console.info(
    `Smoke ${summary.run}: ${String(summary.passed)} passed, ${String(summary.failed)} failed, ${String(summary.blocked)} blocked. Evidence: ${summary.directory}`,
  );
  if (summary.passed !== summary.total) process.exitCode = 1;
};

/** The running Nodes with their process IDs. @param {Lab} lab */
const runningNodes = (lab) =>
  lab.nodes.map((node) => {
    const state = nodeState(labDirectories(node, lab).runtime);
    return { ...node, pid: state.state === "running" ? state.pid : 0 };
  });

/** Runs the work under the lab lock with a signal that SIGINT or SIGTERM aborts. The lock outlasts the work, so an interrupt halts the work and the work stops what it started before the lock releases. @template T @param {string} root @param {(signal: AbortSignal) => Promise<T>} work */
export const underRun = async (root, work) => {
  const interrupt = new globalThis.AbortController();
  const stop = () => {
    interrupt.abort(new Error("Interrupted."));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    return await underLock(root, () => work(interrupt.signal));
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
};

/** The stress run holds the lab lock, so no up or down changes the Nodes under it and no second run takes the gateway port. @param {string} root @param {import("./stress.mjs").StressOptions} options */
const runStressScenario = async (root, options) => {
  const { portSlot } = requireIsolation(root);
  const lab = requireRunningLab(root);
  ensureCli(root);
  const result = await underRun(root, (signal) =>
    runStress({
      cli: bindCli({ lab, root }),
      cliAsync: bindCliAsync({ lab, root }),
      gatewayPort: portBlock(portSlot).first + gatewayPortOffset,
      nodes: runningNodes(lab),
      options,
      root,
      signal,
    }),
  );
  console.info(describeStress(result));
  if (result.comparison !== undefined) {
    console.info(renderComparisonTable(result.comparison));
  }
  if (result.failed) process.exitCode = 1;
};

/** @param {ReadonlyArray<string>} arguments_ @param {string} root */
export const runLab = async (arguments_, root) => {
  const parsed = parseLabArguments(arguments_);
  if (!supportsNodeVersion(process.versions.node)) {
    throw new Error("Node 24.22.1 is required.");
  }
  if (parsed.command !== "connect" && parsed.command !== "scenario") {
    scrubLabEnvironment(process.env);
  }
  switch (parsed.command) {
    case "up":
      await runUp(root, parsed.nodes);
      break;

    case "status":
      runStatus(root);
      break;

    case "down":
      await runDown(root, parsed.purge);
      break;

    case "connect":
      await runConnect(root, parsed.apply);
      break;

    case "scenario":
      runScenario(root);
      break;

    case "stress":
      await runStressScenario(root, parsed.options);
      break;
  }
};

if (isDirectRun(import.meta.url)) {
  try {
    await runLab(process.argv.slice(2), repositoryRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
