import { spawn } from "node:child_process";
import console from "node:console";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

import { webPorts } from "../../../apps/web/scripts/front/ports.ts";
import { isDirectRun, repositoryRoot } from "../environment.mjs";
import { developmentDirectories, developmentNodeState } from "../isolation.mjs";

import {
  buildNode,
  checkoutEnvironment,
  developmentNodeArguments,
  developmentNodeEnvironment,
  requireIsolation,
} from "./node.mjs";
import { profileConfigPath, writeNodeSetting } from "./node-config.mjs";
import { startWeb, stopWeb, systemHost, webState } from "./web.mjs";

/**
 * `pnpm dev:self <start|status|stop>` runs Maia from this worktree in the
 * background, so a person or an agent uses the build under test and keeps
 * working on it. `start` builds and starts the worktree's dev Node (its own
 * profile, MAIA_HOME and port block, as `pnpm dev:node`), sets its
 * `panel_origin` to the block's HTTPS front, and starts the web app with
 * that front for the Node (`pnpm dev:web start --node`). It prints the
 * address and the sign-in command. `stop` ends the web app, then the Node it
 * started, by the recorded PID and start time and no other process.
 *
 * The Node's record is `.maia/dev/node.json` beside the web app's, with its
 * log `node.log`. When `pnpm dev:node` already runs the Node in a terminal,
 * `start` uses that Node and `stop` leaves it running.
 */

/**
 * @typedef {import("../isolation.mjs").Isolation} Isolation
 * @typedef {import("./web.mjs").WebState} WebState
 * @typedef {import("./web.mjs").Identity} Identity
 * @typedef {Readonly<{ pid: number; profile: string; root: string; schemaVersion: 1; started: string }>} NodeRecord
 * @typedef {Readonly<{ pid?: number; state: "running" | "stopped" | "unknown" }>} NodeLiveness
 * @typedef {Readonly<{
 *   build: () => void;
 *   configure: (front: string) => number;
 *   identityOf: (pid: number) => Identity | undefined;
 *   launchNode: () => number;
 *   nodeState: () => NodeLiveness;
 *   now: () => number;
 *   origin: () => string | undefined;
 *   signal: (pid: number, signal: NodeJS.Signals | 0) => boolean;
 *   sleep: (milliseconds: number) => Promise<void>;
 *   web: Readonly<{ start: (node: string) => Promise<WebState>; state: () => WebState; stop: () => Promise<WebState> }>;
 * }>} SelfHost
 * @typedef {Readonly<{ front: string; head?: string; host: SelfHost; isolation: Isolation; root: string }>} SelfContext
 * @typedef {Readonly<{
 *   head?: string;
 *   maiaHome: string;
 *   node: Readonly<{ log: string; origin?: string; owned: boolean; pid?: number; state: NodeLiveness["state"] }>;
 *   profile: string;
 *   signIn: string;
 *   web: WebState;
 * }>} SelfState
 */

const usage =
  "Usage: pnpm dev:self start [--json] | status [--json] | stop [--json]";

const readyTimeoutMilliseconds = 180_000;
const stopTimeoutMilliseconds = 60_000;
const pollMilliseconds = 250;

/** @param {string} root */
export const selfPaths = (root) => {
  const directory = join(root, ".maia", "dev");
  return {
    directory,
    log: join(directory, "node.log"),
    record: join(directory, "node.json"),
  };
};

/** @typedef {"start" | "status" | "stop"} SelfCommand */
/** @type {ReadonlyArray<SelfCommand>} */
const commands = ["start", "status", "stop"];

/**
 * @param {ReadonlyArray<string>} arguments_
 * @returns {Readonly<{ command: SelfCommand; json: boolean }>}
 */
export const parseSelfArguments = ([name, ...rest]) => {
  const command = commands.find((known) => known === name);
  const flags = new Set(rest);
  if (
    command === undefined ||
    [...flags].some((flag) => flag !== "--json") ||
    flags.size !== rest.length
  ) {
    throw new Error(usage);
  }
  return { command, json: flags.has("--json") };
};

/** @param {unknown} value @returns {value is NodeRecord} */
const isNodeRecord = (value) => {
  if (typeof value !== "object" || value === null) return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return (
    record.schemaVersion === 1 &&
    typeof record.pid === "number" &&
    Number.isSafeInteger(record.pid) &&
    record.pid > 1 &&
    typeof record.profile === "string" &&
    typeof record.root === "string" &&
    typeof record.started === "string"
  );
};

/**
 * The Node this command started in this worktree, if its record is readable
 * and names this worktree and profile.
 * @param {string} root @param {string} profile @returns {NodeRecord | undefined}
 */
export const readNodeRecord = (root, profile) => {
  try {
    const parsed = /** @type {unknown} */ (
      JSON.parse(readFileSync(selfPaths(root).record, "utf8"))
    );
    return isNodeRecord(parsed) &&
      parsed.root === realpathSync(root) &&
      parsed.profile === profile
      ? parsed
      : undefined;
  } catch {
    return;
  }
};

/** @param {string} root @param {Omit<NodeRecord, "root" | "schemaVersion">} record */
export const writeNodeRecord = (root, record) => {
  const { directory, record: path } = selfPaths(root);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  const written = { ...record, root: realpathSync(root), schemaVersion: 1 };
  writeFileSync(temporary, `${JSON.stringify(written, undefined, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temporary, path);
};

/**
 * Whether the recorded process still is the Node this command started: alive,
 * the leader of its own group, and begun when the record says.
 * @param {NodeRecord} record @param {SelfHost} host
 */
const isRecordedNode = (record, host) => {
  const identity = host.identityOf(record.pid);
  return identity?.pgid === record.pid && identity.started === record.started;
};

/** @param {string} root */
const logTail = (root) => {
  try {
    return readFileSync(selfPaths(root).log, "utf8")
      .trimEnd()
      .split("\n")
      .slice(-20)
      .join("\n");
  } catch {
    return "";
  }
};

/**
 * Waits until the Node publishes its descriptor with this pid, or exits.
 * @param {number} pid @param {SelfContext} context @param {number} deadline
 * @returns {Promise<"exited" | "ready" | "timeout">}
 */
const waitUntilReady = async (pid, context, deadline) => {
  const { host } = context;
  const current = host.nodeState();
  if (current.state === "running" && current.pid === pid) return "ready";
  if (host.identityOf(pid) === undefined) return "exited";
  if (host.now() >= deadline) return "timeout";
  await host.sleep(pollMilliseconds);
  return waitUntilReady(pid, context, deadline);
};

/**
 * @param {number} pid @param {SelfHost} host @param {number} deadline
 * @returns {Promise<boolean>}
 */
const goneBefore = async (pid, host, deadline) => {
  if (!host.signal(pid, 0)) return true;
  if (host.now() >= deadline) return false;
  await host.sleep(pollMilliseconds);
  return goneBefore(pid, host, deadline);
};

/** @param {SelfContext} context @returns {SelfState} */
export const selfState = ({ front, head, host, isolation, root }) => {
  const liveness = host.nodeState();
  const record = readNodeRecord(root, isolation.profile);
  const origin = liveness.state === "running" ? host.origin() : undefined;
  return {
    ...(head === undefined ? {} : { head }),
    maiaHome: isolation.maiaHome,
    node: {
      log: selfPaths(root).log,
      ...(origin === undefined ? {} : { origin }),
      owned:
        record !== undefined &&
        liveness.pid === record.pid &&
        isRecordedNode(record, host),
      ...(liveness.pid === undefined ? {} : { pid: liveness.pid }),
      state: liveness.state,
    },
    profile: isolation.profile,
    signIn: `pnpm maia panel open --origin ${front}`,
    web: host.web.state(),
  };
};

/**
 * Builds and starts the Node, records it, and waits until the Node is ready;
 * it stops a Node that never gets ready.
 * @param {SelfContext} context
 */
const launchAndWait = async (context) => {
  const { host, isolation, root } = context;
  host.build();
  const pid = host.launchNode();
  const started = host.identityOf(pid)?.started;
  if (started === undefined) {
    throw new Error(`The dev Node exited at once.\n${logTail(root)}`);
  }
  writeNodeRecord(root, { pid, profile: isolation.profile, started });
  const deadline = host.now() + readyTimeoutMilliseconds;
  const outcome = await waitUntilReady(pid, context, deadline);
  if (outcome === "ready") return;
  if (outcome === "timeout") host.signal(pid, "SIGTERM");
  throw new Error(
    `The dev Node ${outcome === "exited" ? "exited" : "did not get ready in time"}; the last lines of ${selfPaths(root).log}:\n${logTail(root)}`,
  );
};

/**
 * Refuses a Node it cannot use: one between start and ready, or one that
 * started before `config.toml` last changed, since a Node reads it at start
 * and never again. `ps` gives the start in whole UTC seconds.
 * @param {SelfContext} context @param {NodeLiveness} current @param {number} configuredAt
 */
const assertUsableNode = ({ host, isolation }, current, configuredAt) => {
  if (current.state === "unknown") {
    throw new Error(
      `The dev Node of ${isolation.profile} is starting or did not stop cleanly: its instance lock remains without a descriptor. Wait for it, or stop it, then run start again.`,
    );
  }
  const started =
    current.pid === undefined ? undefined : host.identityOf(current.pid);
  if (Date.parse(`${started?.started ?? ""} UTC`) + 1000 <= configuredAt) {
    throw new Error(
      `The dev Node (pid ${String(current.pid)}) started before its config.toml last changed (panel_origin), and reads it only at start. Stop it (pnpm dev:self stop, or Ctrl-C where pnpm dev:node runs), then run start again.`,
    );
  }
};

/**
 * Starts the Node unless one runs, then the web app for it.
 * @param {SelfContext} context @returns {Promise<SelfState>}
 */
export const startSelf = async (context) => {
  const { front, host, isolation } = context;
  const current = host.nodeState();
  assertUsableNode(context, current, host.configure(front));
  if (current.state === "stopped") await launchAndWait(context);
  const origin = host.origin();
  if (origin === undefined) {
    throw new Error(
      `The dev Node of ${isolation.profile} runs but publishes no loopback origin.`,
    );
  }
  await host.web.start(origin).catch((/** @type {unknown} */ error) => {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nThe dev Node keeps running; pnpm dev:self stop ends it.`,
    );
  });
  return selfState(context);
};

/**
 * Runs `action` while this worktree's `.maia/dev/self.lock` is its own, so two
 * starts or stops never race over one Node; a lock left by a crash names
 * itself.
 * @template T @param {string} root @param {() => Promise<T>} action @returns {Promise<T>}
 */
export const exclusively = async (root, action) => {
  const lock = join(selfPaths(root).directory, "self.lock");
  mkdirSync(selfPaths(root).directory, { mode: 0o700, recursive: true });
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(
      `Another pnpm dev:self start or stop runs in this worktree; remove ${lock} if none does.`,
    );
  }
  try {
    return await action();
  } finally {
    rmSync(lock, { force: true, recursive: true });
  }
};

/**
 * Stops the web app, then the Node this command started; a Node it did not
 * start keeps running.
 * @param {SelfContext} context @returns {Promise<SelfState>}
 */
export const stopSelf = async (context) => {
  const { host, isolation, root } = context;
  await host.web.stop();
  const record = readNodeRecord(root, isolation.profile);
  if (record !== undefined && isRecordedNode(record, host)) {
    const { pid } = record;
    host.signal(pid, "SIGTERM");
    const deadline = host.now() + stopTimeoutMilliseconds;
    if (!(await goneBefore(pid, host, deadline))) {
      throw new Error(
        `The dev Node (pid ${String(pid)}) did not stop within ${String(stopTimeoutMilliseconds / 1000)} s; its log is ${selfPaths(root).log}.`,
      );
    }
  }
  rmSync(selfPaths(root).record, { force: true });
  return selfState(context);
};

/** @param {SelfState} state @param {boolean} json */
export const formatSelfState = (state, json) => {
  if (json) return JSON.stringify(state);
  const { head, maiaHome, node, profile, signIn, web } = state;
  const nodeLine =
    node.state === "running"
      ? `running, pid ${String(node.pid)}, ${node.origin ?? "no origin yet"}${node.owned ? "" : " (not started by dev:self: stop it where it runs)"}`
      : node.state;
  return [
    `profile:   ${profile}`,
    ...(head === undefined ? [] : [`HEAD:      ${head}`]),
    `dev Node:  ${nodeLine}`,
    `web app:   ${web.state}${web.front === undefined ? "" : `, ${web.front} (self-signed certificate: accept it once)`}`,
    ...(node.state === "running" && web.state === "running"
      ? [`sign in:   ${signIn}`]
      : []),
    `logs:      ${node.log}, ${web.logs}`,
    `MAIA_HOME: ${maiaHome}`,
  ].join("\n");
};

/**
 * Signals one process, never a group: a Node stops its own workers.
 * @param {number} pid @param {NodeJS.Signals | 0} signal
 */
const signalProcess = (pid, signal) => {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

/** @param {string} root @param {Isolation} isolation */
const launchNode = (root, isolation) => {
  const { directory, log } = selfPaths(root);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const descriptor = openSync(log, "a", 0o600);
  try {
    const child = spawn(
      process.execPath,
      developmentNodeArguments(root, isolation),
      {
        cwd: root,
        detached: true,
        env: developmentNodeEnvironment(root, isolation, process.env),
        stdio: ["ignore", descriptor, descriptor],
      },
    );
    child.unref();
    if (child.pid === undefined) throw new Error("The dev Node did not start.");
    return child.pid;
  } finally {
    closeSync(descriptor);
  }
};

/** The Node's loopback origin from its descriptor. @param {string} runtime */
const readOrigin = (runtime) => {
  try {
    const parsed = /** @type {unknown} */ (
      JSON.parse(readFileSync(join(runtime, "connection.json"), "utf8"))
    );
    const endpoint =
      typeof parsed === "object" && parsed !== null
        ? /** @type {unknown} */ (Reflect.get(parsed, "endpoint"))
        : undefined;
    const origin =
      typeof endpoint === "object" && endpoint !== null
        ? /** @type {unknown} */ (Reflect.get(endpoint, "origin"))
        : undefined;
    return typeof origin === "string" ? origin : undefined;
  } catch {
    return;
  }
};

/**
 * The web app's commands for this worktree, always against a Node.
 * @param {string} root @param {Readonly<{ front: number; next: number }>} ports
 * @returns {SelfHost["web"]}
 */
const systemWeb = (root, ports) => {
  /** @type {import("./web.mjs").WebContext} */
  const webContext = {
    defaultPort: () => ports.next,
    frontPort: () => ports.front,
    host: systemHost,
    out: () => {
      /* dev:self prints its own state. */
    },
    root,
  };
  return {
    start: (node) =>
      startWeb(webContext, {
        command: "start",
        follow: false,
        json: true,
        node,
      }),
    state: () => webState(webContext),
    stop: () => stopWeb(webContext),
  };
};

/**
 * `branch@0123456` of the worktree's HEAD now, or the short commit on a
 * detached HEAD. The Node reports the HEAD it started from, which the web
 * app's badge shows; they differ after a commit until the Node restarts.
 * @param {string} root
 */
const headLabelOf = (root) => {
  const {
    ["MAIA_DEV_CHECKOUT_BRANCH"]: branch,
    ["MAIA_DEV_CHECKOUT_COMMIT"]: commit,
  } = checkoutEnvironment(root);
  if (commit === "") return {};
  const short = commit.slice(0, 7);
  return { head: branch === "" ? short : `${branch}@${short}` };
};

/** This worktree's context over the real host. @param {string} root @returns {SelfContext} */
const systemContext = (root) => {
  const isolation = requireIsolation(root);
  const ports = webPorts().development;
  const { runtime } = developmentDirectories(isolation.profile);
  return {
    ...headLabelOf(root),
    front: `https://127.0.0.1:${String(ports.front)}`,
    host: {
      build: () => {
        buildNode(root, ["ignore", 2, 2]);
      },
      configure: (front) => {
        writeNodeSetting(isolation, "panel_origin", `"${front}"`);
        return statSync(profileConfigPath(isolation)).mtimeMs;
      },
      identityOf: systemHost.identityOf,
      launchNode: () => launchNode(root, isolation),
      nodeState: () => developmentNodeState(isolation.profile, runtime),
      now: () => Date.now(),
      origin: () => readOrigin(runtime),
      signal: signalProcess,
      sleep: (milliseconds) => delay(milliseconds),
      web: systemWeb(root, ports),
    },
    isolation,
    root,
  };
};

/** @type {Readonly<Record<"start" | "status" | "stop", (context: SelfContext) => Promise<SelfState>>>} */
const handlers = {
  start: (context) => exclusively(context.root, () => startSelf(context)),
  status: (context) => Promise.resolve(selfState(context)),
  stop: (context) => exclusively(context.root, () => stopSelf(context)),
};

if (isDirectRun(import.meta.url)) {
  try {
    const options = parseSelfArguments(process.argv.slice(2));
    const state = await handlers[options.command](
      systemContext(repositoryRoot),
    );
    console.info(formatSelfState(state, options.json));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
