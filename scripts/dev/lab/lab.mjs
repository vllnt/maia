import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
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
  profileTemporaryDirectory,
} from "../isolation.mjs";
import {
  buildNode,
  developmentNodeArguments,
  requireIsolation,
} from "../node.mjs";
import { writeNodePortRange } from "../node-config.mjs";
import { portBlock } from "../ports.mjs";

import {
  bindCli,
  bindCliAsync,
  ensureCli,
  labCliCommand,
  writeLabMaia,
} from "./cli.mjs";
import {
  connectNode,
  gatewayName,
  readLabConfiguration,
  scrubLabEnvironment,
} from "./connect.mjs";
import {
  assertNodeDirectories,
  assertNoSymlinks,
  assertOwnStateHome,
  assertRuntimeDirectory,
  assertSocketPaths,
  busyLabNode,
  inheritedEnvironment,
  labDirectories,
  labEnvironment,
  labLock,
  labNodePaths,
  labRoot,
  labSshdPid,
  labSshPaths,
  labStateHome,
  leafFlags,
  makeDirectory,
  planLab,
  portShares,
  readLab,
  until,
  writeLab,
} from "./record.mjs";
import { runSmoke } from "./smoke.mjs";
import { describeSoak, runSoak } from "./soak.mjs";
import { parseSoakOptions } from "./soak-rules.mjs";
import {
  assertPlainPath,
  greetBridge,
  labHost,
  openSsh,
  prepareSsh,
  sshPortOffset,
  writeSshWrapper,
} from "./ssh.mjs";
import { describeStress, parseStressOptions, runStress } from "./stress.mjs";
import {
  delegatesCgroups,
  labSshdUnit,
  labUnit,
  nodeUnitProperties,
  ownUnitState,
  sshdUnitProperties,
  startUnit,
  stopUnit,
  unitEnded,
  unitState,
  userManagerAnswers,
} from "./unit.mjs";

/**
 * `pnpm dev:lab` runs up to four Maia Nodes side by side from this dev
 * worktree, each with its own profile, HOME, MAIA_HOME and Session ports and
 * an allow-listed environment, so none touches your real home (D-133).
 */

/** @typedef {import("./record.mjs").Lab} Lab */
/** @typedef {import("./record.mjs").LabNode} LabNode */
/** @typedef {Readonly<{ command: "up"; nodes?: number; ssh: boolean } | { command: "ssh check" } | { arguments_: ReadonlyArray<string>; command: "maia"; node: string } | { command: "status" } | { apply: boolean; command: "connect" } | { command: "scenario" } | { command: "stress"; options: import("./stress.mjs").StressOptions } | { command: "soak"; options: import("./soak-rules.mjs").SoakOptions } | { command: "down"; purge: boolean }>} LabCommand */
/** @typedef {Readonly<{ lab: Lab; node: LabNode; root: string }>} NodeTarget */

const usage = `Usage:
  pnpm dev:lab up [--nodes <1..4>] [--ssh]
  pnpm dev:lab status
  pnpm dev:lab ssh check
  pnpm dev:lab maia <1..4> [--] <maia arguments>
  pnpm dev:lab connect [--yes]
  pnpm dev:lab scenario smoke --live
  pnpm dev:lab scenario stress [--concurrency <1..4>] [--turns <1..40>] [--inject <http5xx|malformed|timeout>=<n>,...] [--baseline <snapshot.json>]
  pnpm dev:lab scenario soak [--minutes <n>] [--pace <seconds>] [--faults <restart@<min>:<node>|kill@<min>:<node>|update@<min>>,...] [--project <path>]... [--out <dir>] [--seed <n>] [--stuck-minutes <n>] [--growth-samples <n>] [--max-load-per-cpu <n>]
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
  ["ssh check", { command: "ssh check" }],
  ["status", { command: "status" }],
]);

/** `maia <n> [--] <arguments>`: the CLI's own arguments pass through as they are. @param {ReadonlyArray<string>} arguments_ @returns {LabCommand | undefined} */
const parseMaia = ([first, node = "", ...rest]) =>
  first === "maia" && /^[1-4]$/u.test(node)
    ? {
        arguments_: rest[0] === "--" ? rest.slice(1) : rest,
        command: "maia",
        node,
      }
    : undefined;

/**
 * Parses the exact argument shapes the lab accepts.
 * @param {ReadonlyArray<string>} arguments_
 * @returns {LabCommand}
 */
export const parseLabArguments = (arguments_) => {
  const maia = parseMaia(arguments_);
  if (maia !== undefined) return maia;
  if (arguments_[0] === "scenario" && arguments_[1] === "stress") {
    return {
      command: "stress",
      options: parseStressOptions(arguments_.slice(2)),
    };
  }
  if (arguments_[0] === "scenario" && arguments_[1] === "soak") {
    return { command: "soak", options: parseSoakOptions(arguments_.slice(2)) };
  }
  const line = arguments_.join(" ");
  const up = /^up(?: --nodes ([1-4]))?( --ssh)?$/u.exec(line);
  if (up !== null) {
    return {
      command: "up",
      ...(up[1] === undefined ? {} : { nodes: Number(up[1]) }),
      ssh: up[2] !== undefined,
    };
  }
  const command = commands.get(line);
  if (command !== undefined) return command;
  throw new Error(
    line === "scenario smoke"
      ? "scenario smoke sends live prompts through the gateway; pass --live to allow it."
      : usage,
  );
};

/**
 * Creates a Node's folders, on Linux its state home in the lab's
 * XDG_RUNTIME_DIR included, and the lab's ssh wrapper, and refuses a symbolic
 * link in the folders, before every launch, so the Node never finds the
 * system ssh. A Node that
 * runs keeps its folders unscanned: its tools make links there, and the scan
 * guards a launch.
 * @param {NodeTarget} target
 */
export const prepareNode = ({ lab, node, root }) => {
  [labNodePaths(root, node.name).directory, node.home, node.maiaHome].forEach(
    (path) => {
      makeDirectory(root, path);
    },
  );
  const stateHome = labStateHome(node, lab);
  if (stateHome !== undefined) {
    assertRuntimeDirectory(lab, "started");
    makeDirectory(dirname(stateHome), stateHome);
    assertOwnStateHome(stateHome, true);
  }
  writeSshWrapper(root);
  if (nodeState(labDirectories(node, lab).runtime).state === "running") return;
  assertNodeDirectories(node, lab);
};

/** @param {NodeTarget} target @param {number} log @returns {() => string | undefined} */
const launchChild = ({ lab, node, root }, log) => {
  const child = spawn(process.execPath, developmentNodeArguments(root, node), {
    cwd: labNodePaths(root, node.name).directory,
    detached: true,
    env: labEnvironment(node, lab),
    stdio: ["ignore", log, log],
  });
  child.unref();
  const exit = { code: /** @type {number | undefined} */ (undefined) };
  child.once("exit", (code) => {
    exit.code = code ?? 1;
  });
  return () =>
    exit.code === undefined ? undefined : `exited with ${String(exit.code)}`;
};

/**
 * Starts the Node detached, in its delegated user unit on Linux, with its log
 * as output, which this opens first so a link at it stops the launch. Its
 * share of the lab's Session ports goes into `port_range` of its own
 * `config.toml` first. Returns how the Node ended, `undefined` while it runs.
 * @param {NodeTarget & Readonly<{ portRange: string }>} target @param {boolean} [delegate]
 */
export const launchNode = (target, delegate = delegatesCgroups) => {
  const { lab, node, portRange, root } = target;
  if (portRange !== "") writeNodePortRange(node.maiaHome, portRange);
  const paths = labNodePaths(root, node.name);
  const log = openSync(paths.log, leafFlags(true), 0o600);
  if (!delegate) {
    const ended = launchChild(target, log);
    closeSync(log);
    return ended;
  }
  closeSync(log);
  const unit = labUnit(node);
  const command = [process.execPath, ...developmentNodeArguments(root, node)];
  startUnit({
    command,
    directory: paths.directory,
    environment: labEnvironment(node, lab),
    log: paths.log,
    properties: nodeUnitProperties,
    unit,
  });
  return () => (unitEnded(unit) ? `exited (unit ${unit})` : undefined);
};

/** @typedef {"detached" | "locked" | "stopped" | "unit"} NodeRun */

/** How a lab Node runs, read before `up` builds or `down` stops anything: in this lab's own unit, detached off Linux (where lab Nodes have no unit), stopped, or locked without a live descriptor. Throws for a unit the lab cannot read or prove its own and, on Linux, for a live descriptor with no active unit of this lab behind it, since the lab signals nothing it cannot tie to its unit. @param {NodeTarget} target @returns {NodeRun} */
const nodeRun = ({ lab, node, root }) => {
  const unit = labUnit(node);
  const { directory } = labNodePaths(root, node.name);
  if (delegatesCgroups && ownUnitState(unit, directory) === "active") {
    return "unit";
  }
  const found = nodeState(labDirectories(node, lab).runtime);
  if (found.state === "stopped") return "stopped";
  if (found.state !== "running") return "locked";
  if (!delegatesCgroups) return "detached";
  const pid = String(found.pid);
  throw new Error(
    `Lab Node ${node.name} (pid ${pid}) runs outside its unit ${unit}, so the lab cannot tie it to this checkout; nothing was started or stopped. Stop that pid (kill ${pid}) if it is yours, then run the command again.`,
  );
};

/** Throws unless a Node that `up` would reuse, in this lab's active unit or detached off Linux, has a live descriptor, the ready mark a fresh start waits for, so a start that timed out or a Node that stopped never counts as running. @param {NodeTarget} target @param {NodeRun} run @param {string} outcome what `up` did not do */
const assertStillReady = ({ lab, node, root }, run, outcome) => {
  if (
    (run !== "unit" && run !== "detached") ||
    nodeState(labDirectories(node, lab).runtime).state === "running"
  ) {
    return;
  }
  const lead =
    run === "unit"
      ? `Lab Node ${node.name}'s unit ${labUnit(node)} is active, but its Node has no live descriptor (it still starts, or its start timed out)`
      : `Lab Node ${node.name} ran when up began, but has no live descriptor now (it stopped, or its start timed out)`;
  throw new Error(
    `${lead}; ${outcome}. Check ${labNodePaths(root, node.name).log}, then run pnpm dev:lab down and up again.`,
  );
};

/** How `up` finds a Node before it builds: as nodeRun says, except that an active unit of this lab whose Node is not ready refuses. @param {NodeTarget} target */
const nodeStarting = (target) => {
  const run = nodeRun(target);
  assertStillReady(target, run, "nothing was built or started");
  return run;
};

/** Starts one Node, unless nodeStarting found it running and ready in this lab's unit or detached off Linux, and waits for its connection descriptor. @param {NodeTarget & Readonly<{ portRange: string }>} target @param {NodeRun} run */
const startNode = async (target, run) => {
  if (run === "detached" || run === "unit") return "already running";
  const { runtime } = labDirectories(target.node, target.lab);
  prepareNode(target);
  const ended = launchNode(target);
  const ready = await until(
    () => ended() !== undefined || nodeState(runtime).state === "running",
    readyMilliseconds,
  );
  const end = ended();
  if (end !== undefined || !ready) {
    const { log } = labNodePaths(target.root, target.node.name);
    throw new Error(
      `Lab Node ${target.node.name} ${end ?? "was not ready in 60 s"}; see ${log}.`,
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

/** Throws before `up --ssh` builds or starts anything unless a systemd user manager answers, which the SSH fleet lab needs (its sshd runs in a user unit, which down stops with every session the sshd accepted, so Linux alone, D-183), sshdState accepts the lab's sshd, OpenSSH sits where the lab runs it, and the checkout path is plain. Lab Nodes without `--ssh` need none of these. @param {string} root */
const assertSshFleetHost = (root) => {
  if (!userManagerAnswers()) {
    throw new Error(
      "The SSH fleet lab (up --ssh) needs a systemd user manager, so it runs on Linux only. Run up without --ssh for lab Nodes alone; on Linux, log in through a session that starts a user manager, or run loginctl enable-linger, then run up --ssh again.",
    );
  }
  sshdState(root);
  const missing = Object.values(openSsh).find((path) => !existsSync(path));
  if (missing !== undefined) {
    throw new Error(`--ssh needs OpenSSH at ${missing}.`);
  }
  assertPlainPath(root);
};

/** Throws when the lab sshd runs outside its unit, as one a lab from an earlier branch started: the lab signals nothing it cannot tie to the unit, so it names the listener and the fix. @param {string} root */
const assertNoSshdOutsideUnit = (root) => {
  const pid = labSshdPid(root);
  if (pid !== undefined) {
    throw new Error(
      `The lab sshd (pid ${String(pid)}) runs outside its unit, as a lab from an earlier branch started it, and the lab stops nothing it cannot tie to the unit. Close your lab ssh clients, stop that sshd (kill ${String(pid)}), then run pnpm dev:lab down --purge.`,
    );
  }
};

/**
 * Whether the lab sshd runs in its own unit, checked before the lab starts or
 * stops anything. Throws for a unit the lab cannot read or prove its own, and
 * for an sshd outside the unit. Off Linux no unit exists, so the second check
 * alone applies.
 * @param {string} root @returns {"active" | "ended"}
 */
const sshdState = (root) => {
  const state = delegatesCgroups
    ? ownUnitState(labSshdUnit(root), labSshPaths(root).directory)
    : "ended";
  if (state === "ended") assertNoSshdOutsideUnit(root);
  return state;
};

/** Starts the lab sshd in the foreground in its user unit, unless the unit runs; sshd writes its pid file once it listens, so the wait covers a port another program holds. @param {Readonly<{ lab: Lab; port: number; root: string }>} target */
export const startSshd = async ({ lab, port, root }) => {
  if (sshdState(root) === "active") {
    console.info("Lab sshd already running.");
    return;
  }
  const arguments_ = prepareSsh({ lab, port, root });
  const { bin, directory, log } = labSshPaths(root);
  startUnit({
    command: [openSsh.sshd, "-D", ...arguments_],
    directory,
    environment: inheritedEnvironment(process.env),
    log,
    properties: sshdUnitProperties,
    unit: labSshdUnit(root),
  });
  if (!(await until(() => labSshdPid(root) !== undefined, 10_000))) {
    throw new Error(`The lab sshd did not start; see ${log}.`);
  }
  console.info(
    `Lab sshd started on 127.0.0.1:${String(port)}: hosts ${lab.nodes.map((node) => labHost(node)).join(", ")}. Lab Nodes and pnpm dev:lab maia run its ssh from ${bin}; put it first on PATH for a CLI outside the lab.`,
  );
};

/** Stops the lab sshd's unit, which ends sshd and every session it accepted, their bridges included; `down` passes the state it checked before it stopped anything. @param {string} root @param {"active" | "ended"} [state] */
export const stopSshd = (root, state = sshdState(root)) => {
  if (state === "ended") return "already stopped";
  stopUnit(labSshdUnit(root));
  return "stopped";
};

/** A new lab under this process's temporary folder and, on Linux, its XDG runtime directory. @param {string} root @param {number} count */
const newLab = (root, count) =>
  planLab({
    count,
    root,
    ...(delegatesCgroups
      ? { runtimeDirectory: process.env.XDG_RUNTIME_DIR }
      : {}),
    tmpdir: tmpdir(),
  });

/** Starts every lab Node at once, as nodeRun found it before the build, and logs each outcome. A Node it reuses must still be ready, since the build takes a while; otherwise nothing starts. @param {Readonly<{ lab: Lab; portSlot: number; root: string; runs: ReadonlyArray<NodeRun> }>} options */
export const startNodes = async ({ lab, portSlot, root, runs }) => {
  lab.nodes.forEach((node, index) => {
    assertStillReady(
      { lab, node, root },
      runs[index] ?? "stopped",
      "nothing was started",
    );
  });
  const shares = portShares(portSlot, lab.nodes.length);
  const outcomes = await Promise.all(
    lab.nodes.map((node, index) =>
      startNode(
        { lab, node, portRange: shares[index] ?? "", root },
        runs[index] ?? "stopped",
      ),
    ),
  );
  lab.nodes.forEach((node, index) => {
    console.info(
      `Lab Node ${node.name} ${outcomes[index] ?? ""}: profile ${node.profile}, Session ports ${shares[index] ?? ""}.`,
    );
  });
};

/** @param {string} root @param {number | undefined} requested @param {boolean} ssh */
const runUp = async (root, requested, ssh) => {
  const { portSlot } = requireIsolation(root);
  if (ssh) assertSshFleetHost(root);
  await underLock(root, async () => {
    const recorded = readLab(root);
    assertSameSize(recorded, requested);
    const lab = recorded ?? newLab(root, requested ?? 1);
    if (delegatesCgroups) assertRuntimeDirectory(lab, "built or started");
    const runs = lab.nodes.map((node) => nodeStarting({ lab, node, root }));
    assertSocketPaths(lab);
    buildNode(root);
    ensureCli(root);
    writeLabMaia(root);
    lab.nodes.forEach((node) => {
      prepareNode({ lab, node, root });
    });
    if (recorded === undefined) writeLab(root, lab);
    await startNodes({ lab, portSlot, root, runs });
    const port = portBlock(portSlot).first + sshPortOffset;
    if (ssh) await startSshd({ lab, port, root });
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
      ...(lab.runtimeDirectory === undefined
        ? []
        : [["XDG_RUNTIME_DIR", lab.runtimeDirectory]]),
      ...(labStateHome(node, lab) === undefined
        ? []
        : [["XDG_STATE_HOME", labStateHome(node, lab)]]),
    ]),
    log: labNodePaths(root, node.name).log,
    name: node.name,
    ports: portRange,
    profile: node.profile,
    state: state.state,
    ...(delegatesCgroups
      ? { unit: labUnit(node), unitState: unitState(labUnit(node)) }
      : {}),
    ...(state.state === "running"
      ? { loopback: loopbackCheck(state.pid), pid: state.pid }
      : {}),
  };
};

/** The lab sshd's state, `off` until `up --ssh` made it. @param {string} root @param {number} port */
const sshStatus = (root, port) => {
  const paths = labSshPaths(root);
  if (!existsSync(paths.serverConfig)) return { state: "off" };
  const pid = labSshdPid(root);
  const unit = labSshdUnit(root);
  return {
    bin: paths.bin,
    log: paths.log,
    port,
    ...(delegatesCgroups ? { unit, unitState: unitState(unit) } : {}),
    ...(pid === undefined
      ? { state: "stopped" }
      : { loopback: loopbackCheck(pid), pid, state: "running" }),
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
  const ssh = sshStatus(root, portBlock(portSlot).first + sshPortOffset);
  console.info(JSON.stringify({ nodes: report, ssh }, undefined, 2));
  if (
    [...report, ssh].some(
      (entry) => "loopback" in entry && entry.loopback === "violation",
    )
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

/** @param {NodeTarget} target */
const lockWithoutDescriptor = ({ lab, node }) =>
  new Error(
    `Lab Node ${node.name} has a lock but no live descriptor (starting or crashed); nothing was stopped. Check its log, then remove ${labDirectories(node, lab).runtime}.`,
  );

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
  if (state.state !== "running") throw lockWithoutDescriptor(target);
  await shutdown(target);
  if (!(await until(() => !processIsAlive(state.pid), drain))) {
    throw new Error(
      `Lab Node ${target.node.name} (pid ${String(state.pid)}) did not exit in ${String(drain / 1000)} s; it still runs.`,
    );
  }
  return "stopped";
};

/** Deletes a Node's runtime directory and Session temporary folder, each below the recorded runtime anchor. @param {import("../isolation.mjs").ProfileDirectories} directories */
const removeRuntimeFolders = (directories) => {
  [directories.runtime, profileTemporaryDirectory(directories)]
    .filter((path) =>
      isOwnedProfileDirectory(
        directories.anchors.runtime,
        path,
        directories.hash,
      ),
    )
    .forEach((path) => {
      rmSync(path, { force: true, recursive: true });
    });
};

/** Deletes the lab root and the Nodes' runtime directories, their Session temporary folders and the state homes it found present, once every Node stopped. @param {string} root @param {Lab} lab */
export const purgeLab = (root, lab) => {
  if (busyLabNode(root) !== undefined) {
    throw new Error("A lab Node is not stopped; nothing was purged.");
  }
  if (lab.runtimeDirectory !== undefined && existsSync(lab.runtimeDirectory)) {
    assertRuntimeDirectory(lab, "purged");
  }
  const present = lab.nodes.flatMap((node) => {
    const home = labStateHome(node, lab);
    return home !== undefined && assertOwnStateHome(home) ? [home] : [];
  });
  lab.nodes.forEach((node) => {
    removeRuntimeFolders(labDirectories(node, lab));
  });
  present.forEach((home) => {
    rmSync(home, { force: true, recursive: true });
  });
  assertNoSymlinks(root, labRoot(root));
  rmSync(labRoot(root), { force: true, recursive: true });
};

/** How `down` stops a Node, decided before it stops anything; a lock without a live descriptor refuses. @param {NodeTarget} target */
const nodeStopping = (target) => {
  const run = nodeRun(target);
  if (run === "locked") throw lockWithoutDescriptor(target);
  return run;
};

/** Stops a Node as `down` decided: `systemctl stop` sends its unit SIGTERM, which shuts the Node down, and waits for every process in it, a hung one too; a detached Node off Linux gets the shutdown request. @param {NodeTarget} target @param {Exclude<NodeRun, "locked">} [how] */
export const stopLabNode = async (target, how = nodeStopping(target)) => {
  if (how === "detached") return await stopNode(target);
  if (how === "stopped") return "already stopped";
  stopUnit(labUnit(target.node));
  return "stopped";
};

/** Checks every lab process before it stops any, so a refusal changes nothing. @param {string} root @param {boolean} purge */
const runDown = async (root, purge) => {
  requireIsolation(root);
  await underLock(root, async () => {
    const lab = readLab(root);
    if (lab === undefined) return;
    const sshd = sshdState(root);
    const nodes = lab.nodes.map((node) => nodeStopping({ lab, node, root }));
    const outcomes = await Promise.allSettled([
      Promise.resolve().then(() => stopSshd(root, sshd)),
      ...lab.nodes.map((node, index) =>
        stopLabNode({ lab, node, root }, nodes[index]),
      ),
    ]);
    outcomes.forEach((outcome, index) => {
      console.info(
        `${index === 0 ? "Lab sshd" : `Lab Node ${lab.nodes[index - 1]?.name ?? ""}`}: ${outcome.status === "fulfilled" ? outcome.value : String(outcome.reason)}`,
      );
    });
    if (outcomes.some(({ status }) => status === "rejected")) {
      throw new Error("Some lab processes did not stop; nothing was purged.");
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

/** Starts a stopped lab Node as up does, on its share of the Session ports, and stops one as down does, through the SDK, which checks the process first. @param {Readonly<{ lab: Lab; portSlot: number; root: string }>} target @returns {import("./soak.mjs").NodeHost} */
const nodeHost = ({ lab, portSlot, root }) => {
  const shares = portShares(portSlot, lab.nodes.length);
  return {
    start: (node) =>
      startNode(
        { lab, node, portRange: shares[lab.nodes.indexOf(node)] ?? "", root },
        "stopped",
      ),
    stop: (node) => stopNode({ lab, node, root }),
  };
};

/** The soak holds the lab lock for its whole run, as stress does; its faults restart Nodes through the lab's own start, never through up or down, which take that lock. @param {string} root @param {import("./soak-rules.mjs").SoakOptions} options */
const runSoakScenario = async (root, options) => {
  const { portSlot } = requireIsolation(root);
  const lab = requireRunningLab(root);
  ensureCli(root);
  const result = await underRun(root, (signal) =>
    runSoak({
      cli: bindCliAsync({ lab, root }),
      cliSync: bindCli({ lab, root }),
      gatewayPort: portBlock(portSlot).first + gatewayPortOffset,
      host: nodeHost({ lab, portSlot, root }),
      lab,
      options,
      root,
      signal,
    }),
  );
  console.info(describeSoak(result));
  if (result.failed) process.exitCode = 1;
};

/** Runs a scenario: the live smoke, the stress load or the soak. @param {string} root @param {Extract<LabCommand, { command: "scenario" | "soak" | "stress" }>} parsed */
const runScenarioCommand = async (root, parsed) => {
  if (parsed.command === "scenario") runScenario(root);
  if (parsed.command === "stress")
    await runStressScenario(root, parsed.options);
  if (parsed.command === "soak") await runSoakScenario(root, parsed.options);
};

/** Greets each lab Node over its SSH bridge (`up --ssh`); exits 1 unless every one answers ready as its profile. @param {string} root */
const runSshCheck = async (root) => {
  requireIsolation(root);
  const lab = requireRunningLab(root);
  if (labSshdPid(root) === undefined)
    throw new Error("The lab sshd is not running; run pnpm dev:lab up --ssh.");
  const results = await Promise.all(
    lab.nodes.map((node) => greetBridge(root, node)),
  );
  results.forEach(({ line }) => {
    console.info(line);
  });
  if (results.some(({ ok }) => !ok)) process.exitCode = 1;
};

/** Runs this checkout's CLI against one running lab Node, with that Node's profile, environment and folder, and exits with the CLI's status. @param {string} root @param {Readonly<{ arguments_: ReadonlyArray<string>; node: string }>} request */
const runLabCli = (root, request) => {
  requireIsolation(root);
  const lab = requireLab(root);
  const node = lab.nodes.find(({ name }) => name === request.node);
  if (
    node === undefined ||
    nodeState(labDirectories(node, lab).runtime).state !== "running"
  )
    throw new Error(
      `Lab Node ${request.node} is not running; run pnpm dev:lab up.`,
    );
  ensureCli(root);
  const command = labCliCommand({ lab, root }, node, request.arguments_);
  const result = spawnSync(process.execPath, command.arguments_, {
    ...command.options,
    stdio: "inherit",
  });
  if (result.error !== undefined) throw result.error;
  process.exitCode = result.status ?? 1;
};

/** Checks Node's version and drops the lab's variables, except for the commands that read them first. @param {LabCommand} parsed */
const prepareProcess = (parsed) => {
  if (!supportsNodeVersion(process.versions.node))
    throw new Error("Node 24.22.1 is required.");
  if (parsed.command !== "connect" && parsed.command !== "scenario")
    scrubLabEnvironment(process.env);
};

/** @param {ReadonlyArray<string>} arguments_ @param {string} root */
export const runLab = async (arguments_, root) => {
  const parsed = parseLabArguments(arguments_);
  prepareProcess(parsed);
  switch (parsed.command) {
    case "maia":
      runLabCli(root, parsed);
      break;
    case "up":
      await runUp(root, parsed.nodes, parsed.ssh);
      break;
    case "status":
      runStatus(root);
      break;
    case "ssh check":
      await runSshCheck(root);
      break;
    case "down":
      await runDown(root, parsed.purge);
      break;
    case "connect":
      await runConnect(root, parsed.apply);
      break;
    case "scenario":
    case "soak":
    case "stress":
      await runScenarioCommand(root, parsed);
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
