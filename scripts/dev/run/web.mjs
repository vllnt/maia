import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

import { webPorts } from "../../../apps/web/scripts/front/ports.ts";
import { runCommand } from "../../lib/process.mjs";
import { isDirectRun, repositoryRoot } from "../environment.mjs";

/**
 * `pnpm dev:web <start|status|stop|logs>` runs this worktree's web app dev
 * server in the background, so an agent or a person starts it once, reads its
 * URL and keeps working. It starts the Next server alone, with no HTTPS
 * front and no Node: it listens on the loopback address at the web
 * development port of the checkout's port block (ports.mjs), detached in its
 * own process group. Without `--node` (below) no browser signs in.
 *
 * One record per worktree, `.maia/dev/web.json`, holds the worktree's own
 * path, the process group and the port; the log sits beside it. `stop`
 * signals that group alone, after checking the process still is the one that
 * started (same group, same start time), so a recycled PID never receives a
 * signal. `--node http://127.0.0.1:<port>` starts the app with its HTTPS
 * front for that Node instead (`apps/web/scripts/front/development.ts`), on the
 * block's front port, so a browser signs in through it.
 * `--public https://<host>[:<port>]` declares a TLS proxy in front: the
 * script passes the server MAIA_WEB_PUBLIC_ORIGIN, which the web app reads
 * from a later slice, to allow that host for the dev assets and the
 * hot-reload socket.
 */

/**
 * @typedef {"running" | "stale" | "stopped"} WebStatus
 * @typedef {Readonly<{ front?: string; logs: string; node?: string; pid?: number; port: number; publicUrl?: string; state: WebStatus; url: string }>} WebState
 * @typedef {Readonly<{ front?: string; node?: string; pid: number; port: number; publicUrl?: string; root: string; schemaVersion: 1; started: string }>} WebRecord
 * @typedef {Readonly<{ pgid: number; started: string }>} Identity
 * @typedef {Readonly<{ command?: string; pid?: number }>} PortOwner
 * @typedef {Readonly<{ command: "logs" | "start" | "status" | "stop"; follow: boolean; json: boolean; node?: string; port?: number; publicOrigin?: string }>} WebArguments
 * @typedef {Readonly<{
 *   answers: (url: string) => Promise<boolean>;
 *   identityOf: (pid: number) => Identity | undefined;
 *   launch: (launch: Readonly<{ node?: string; port: number; publicOrigin?: string; root: string }>) => number;
 *   now: () => number;
 *   ownerOfPort: (port: number) => Promise<PortOwner | undefined>;
 *   signal: (pgid: number, signal: NodeJS.Signals | 0) => boolean;
 *   sleep: (milliseconds: number) => Promise<void>;
 * }>} WebHost
 * @typedef {Readonly<{ defaultPort: () => number; frontPort?: () => number; host: WebHost; out: (text: string) => void; root: string }>} WebContext
 */

const usage =
  "Usage: pnpm dev:web start [--port <n>] [--public https://<host>[:<port>]] [--node http://127.0.0.1:<port>] [--json] | status [--json] | stop [--json] | logs [-f]";

const readyTimeoutMilliseconds = 180_000;
const stopTimeoutMilliseconds = 10_000;
const killTimeoutMilliseconds = 5000;
const pollMilliseconds = 500;
const logTailLines = 20;

/**
 * The server's dist directory under apps/web, beside `.next` of `next build`,
 * passed as MAIA_WEB_DIST_DIR. The web app reads it from a later slice; until
 * then the dev server writes to `.next`.
 */
export const developmentDistribution = ".next-dev";

/** @param {string} root */
export const webPaths = (root) => {
  const directory = join(root, ".maia", "dev");
  return {
    directory,
    log: join(directory, "web.log"),
    record: join(directory, "web.json"),
  };
};

/** @param {number} port */
const loopbackUrl = (port) => `http://127.0.0.1:${String(port)}`;

/** @param {unknown} value @returns {value is number} */
const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** @param {string} text @returns {number} */
const parsePort = (text) => {
  const port = /^\d{1,5}$/u.test(text) ? Number(text) : 0;
  if (port < 1 || port > 65_535) {
    throw new Error(`--port takes a port from 1 to 65535, not "${text}".`);
  }
  return port;
};

/**
 * The origin of the TLS proxy in front of the server, normalized. An https
 * origin has no path, query, fragment or credentials.
 * @param {string} text
 */
export const parsePublicOrigin = (text) => {
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (
    url?.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      `--public takes an https origin such as https://host:4177, not "${text}".`,
    );
  }
  return url.origin;
};

/**
 * The loopback origin of a dev Node, as its `connection.json` names it.
 * @param {string} text
 */
export const parseNodeOrigin = (text) => {
  if (!/^http:\/\/127\.0\.0\.1:\d{4,5}$/u.test(text)) {
    throw new Error(
      `--node takes a Node's loopback origin such as http://127.0.0.1:41234, not "${text}".`,
    );
  }
  return text;
};

/** @type {Readonly<Record<string, ReadonlyArray<string>>>} */
const flagsOf = {
  logs: ["-f", "--follow"],
  start: ["--json", "--node", "--port", "--public"],
  status: ["--json"],
  stop: ["--json"],
};

/**
 * @typedef {{ follow: boolean; json: boolean; node?: string; port?: number; publicOrigin?: string }} Flags
 * @param {ReadonlyArray<string>} rest @param {ReadonlyArray<string>} allowed @param {Flags} parsed
 * @returns {Flags}
 */
const parseFlags = ([argument, ...rest], allowed, parsed) => {
  if (argument === undefined) return parsed;
  const [flag = "", inline] = argument.startsWith("--")
    ? argument.split(/=(.*)/su)
    : [argument];
  if (!allowed.includes(flag)) throw new Error(usage);
  if (flag === "--json")
    return parseFlags(rest, allowed, { ...parsed, json: true });
  if (flag === "-f" || flag === "--follow") {
    return parseFlags(rest, allowed, { ...parsed, follow: true });
  }
  const [value, ...after] = inline === undefined ? rest : [inline, ...rest];
  if (value === undefined) throw new Error(`${flag} needs a value.`);
  /** @type {Readonly<Record<string, () => Flags>>} */
  const set = {
    node: () => ({ ...parsed, node: parseNodeOrigin(value) }),
    port: () => ({ ...parsed, port: parsePort(value) }),
    public: () => ({ ...parsed, publicOrigin: parsePublicOrigin(value) }),
  };
  return parseFlags(
    inline === undefined ? after : rest,
    allowed,
    /** @type {() => Flags} */ (set[flag.slice(2)])(),
  );
};

/** @param {ReadonlyArray<string>} arguments_ @returns {WebArguments} */
export const parseWebArguments = ([command, ...rest]) => {
  const allowed = command === undefined ? undefined : flagsOf[command];
  if (allowed === undefined) throw new Error(usage);
  const flags = parseFlags(rest, allowed, { follow: false, json: false });
  if (
    flags.node !== undefined &&
    (flags.port !== undefined || flags.publicOrigin !== undefined)
  ) {
    throw new Error(
      "--node runs the app on the block's own ports with its HTTPS front; leave out --port and --public.",
    );
  }
  return {
    command: /** @type {WebArguments["command"]} */ (command),
    ...flags,
  };
};

/**
 * A record this script could have written. PID 1 is never the server: as a
 * process group, -1 would signal every process of the account.
 * @param {unknown} value @returns {value is WebRecord}
 */
const isWebRecord = (value) => {
  if (typeof value !== "object" || value === null) return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return (
    record.schemaVersion === 1 &&
    isPositiveInteger(record.pid) &&
    record.pid > 1 &&
    isPositiveInteger(record.port) &&
    typeof record.root === "string" &&
    typeof record.started === "string" &&
    [record.front, record.node, record.publicUrl].every(
      (value) => value === undefined || typeof value === "string",
    )
  );
};

/** The worktree's own path, as the record names it. @param {string} root */
const worktreePath = (root) => realpathSync(root);

/**
 * The recorded server of a worktree, if the record is readable and names this
 * worktree; a record copied with another checkout reads as none.
 * @param {string} root @returns {WebRecord | undefined}
 */
export const readWebRecord = (root) => {
  try {
    const parsed = /** @type {unknown} */ (
      JSON.parse(readFileSync(webPaths(root).record, "utf8"))
    );
    return isWebRecord(parsed) && parsed.root === worktreePath(root)
      ? parsed
      : undefined;
  } catch {
    return;
  }
};

/**
 * Writes the record whole or not at all, so a reader never sees half of it,
 * with the worktree's own path.
 * @param {string} root @param {Omit<WebRecord, "root">} record
 */
export const writeWebRecord = (root, record) => {
  const { directory, record: path } = webPaths(root);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const temporary = `${path}.${String(process.pid)}.tmp`;
  const written = { ...record, root: worktreePath(root) };
  writeFileSync(temporary, `${JSON.stringify(written, undefined, 2)}\n`, {
    mode: 0o600,
  });
  renameSync(temporary, path);
};

/** @param {string} root */
const clearWebRecord = (root) => {
  rmSync(webPaths(root).record, { force: true });
};

/**
 * Whether the recorded process still is the server that started: alive, the
 * leader of its own group, and begun when the record says.
 * @param {WebRecord} record @param {WebHost} host
 */
const recordIsRunning = (record, host) => {
  const identity = host.identityOf(record.pid);
  return identity?.pgid === record.pid && identity.started === record.started;
};

/** @param {WebContext} context @returns {WebState} */
export const webState = ({ defaultPort, host, root }) => {
  const record = readWebRecord(root);
  const logs = webPaths(root).log;
  if (record === undefined) {
    const port = defaultPort();
    return { logs, port, state: "stopped", url: loopbackUrl(port) };
  }
  return {
    ...(record.front === undefined ? {} : { front: record.front }),
    logs,
    ...(record.node === undefined ? {} : { node: record.node }),
    pid: record.pid,
    port: record.port,
    publicUrl: record.publicUrl,
    state: recordIsRunning(record, host) ? "running" : "stale",
    url: loopbackUrl(record.port),
  };
};

/** Whether this worktree's web server runs; `dev:clean` keeps such a worktree. @param {string} root @param {WebHost} [host] */
export const isWebRunning = (root, host = systemHost) => {
  const record = readWebRecord(root);
  return record !== undefined && recordIsRunning(record, host);
};

/** @param {string} root */
const logTail = (root) => {
  try {
    return readFileSync(webPaths(root).log, "utf8")
      .trimEnd()
      .split("\n")
      .slice(-logTailLines)
      .join("\n");
  } catch {
    return "";
  }
};

/** @param {PortOwner} owner */
const describeOwner = ({ command, pid }) => {
  if (pid === undefined) return "a process this user cannot see";
  const name = command === undefined || command === "" ? "" : ` (${command})`;
  return `pid ${String(pid)}${name}`;
};

/**
 * @param {number} pgid @param {WebHost} host @param {number} deadline
 * @returns {Promise<boolean>}
 */
const groupGoneBefore = async (pgid, host, deadline) => {
  if (!host.signal(pgid, 0)) return true;
  if (host.now() >= deadline) return false;
  await host.sleep(100);
  return groupGoneBefore(pgid, host, deadline);
};

/** Ends a process group: SIGTERM, then SIGKILL when it lingers. @param {number} pgid @param {WebHost} host */
const terminate = async (pgid, host) => {
  host.signal(pgid, "SIGTERM");
  if (await groupGoneBefore(pgid, host, host.now() + stopTimeoutMilliseconds)) {
    return;
  }
  host.signal(pgid, "SIGKILL");
  if (
    !(await groupGoneBefore(pgid, host, host.now() + killTimeoutMilliseconds))
  ) {
    throw new Error(`Process group ${String(pgid)} survived SIGKILL.`);
  }
};

/**
 * Waits until the server answers an HTTP request, with any status, or stops.
 * @param {Readonly<{ pid: number; url: string }>} server @param {WebHost} host @param {number} deadline
 * @returns {Promise<"answers" | "exited" | "timeout">}
 */
const waitUntilAnswers = async (server, host, deadline) => {
  if (await host.answers(server.url)) return "answers";
  if (host.identityOf(server.pid) === undefined) return "exited";
  if (host.now() >= deadline) return "timeout";
  await host.sleep(pollMilliseconds);
  return waitUntilAnswers(server, host, deadline);
};

/**
 * @param {WebState} running @param {WebContext} context
 * @returns {Promise<WebState>}
 */
const waitForRunning = async (running, { host, root }) => {
  const pid = /** @type {number} */ (running.pid);
  const outcome = await waitUntilAnswers(
    { pid, url: running.url },
    host,
    host.now() + readyTimeoutMilliseconds,
  );
  if (outcome === "answers") return running;
  if (outcome === "timeout") await terminate(pid, host);
  clearWebRecord(root);
  throw new Error(
    `The web server ${outcome === "exited" ? "exited" : "did not answer in time"}; the last log lines of ${running.logs}:\n${logTail(root)}`,
  );
};

/** @param {WebArguments} options @param {WebState} running */
const assertSameServer = ({ node, port, publicOrigin }, running) => {
  if (
    (port !== undefined && port !== running.port) ||
    (publicOrigin !== undefined && publicOrigin !== running.publicUrl) ||
    (node !== undefined && node !== running.node)
  ) {
    const proxy =
      running.publicUrl === undefined ? "" : ` for ${running.publicUrl}`;
    const upstream = running.node === undefined ? "" : ` on ${running.node}`;
    throw new Error(
      `The web app already runs at ${running.url}${proxy}${upstream} (pid ${String(running.pid)}). Run pnpm dev:web stop first to change the port, the public origin or the Node.`,
    );
  }
};

/**
 * Refuses the first port another process holds, and names that process.
 * @param {WebHost} host @param {ReadonlyArray<number>} ports
 */
const assertPortsFree = async (host, ports) => {
  const owners = await Promise.all(ports.map((port) => host.ownerOfPort(port)));
  const taken = owners.findIndex((owner) => owner !== undefined);
  const owner = owners[taken];
  if (owner !== undefined) {
    throw new Error(
      `Port ${String(ports[taken])} is in use by ${describeOwner(owner)}. Stop it, or choose another port with --port <n>.`,
    );
  }
};

/**
 * What a record keeps of a start: the front and the Node of `--node`, the
 * proxy of `--public`.
 * @param {WebArguments} options @param {number | undefined} frontPort
 */
const launchFacts = ({ node, publicOrigin }, frontPort) => ({
  ...(frontPort === undefined
    ? {}
    : { front: `https://127.0.0.1:${String(frontPort)}` }),
  ...(node === undefined ? {} : { node }),
  ...(publicOrigin === undefined ? {} : { publicUrl: publicOrigin }),
});

/**
 * Starts the server unless this worktree's already runs; returns its state
 * once it answers HTTP.
 * @param {WebContext} context @param {WebArguments} options
 * @returns {Promise<WebState>}
 */
export const startWeb = async (context, options) => {
  const { defaultPort, host, root } = context;
  const current = webState(context);
  if (current.state === "running") {
    assertSameServer(options, current);
    return waitForRunning(current, context);
  }
  const port = options.port ?? defaultPort();
  const frontPort =
    options.node === undefined ? undefined : context.frontPort?.();
  await assertPortsFree(
    host,
    frontPort === undefined ? [port] : [port, frontPort],
  );
  const { node, publicOrigin } = options;
  const pid = host.launch({
    ...(node === undefined ? {} : { node }),
    port,
    publicOrigin,
    root,
  });
  const started = host.identityOf(pid)?.started;
  if (started === undefined) {
    throw new Error(`The web server exited at once.\n${logTail(root)}`);
  }
  const facts = launchFacts(options, frontPort);
  writeWebRecord(root, { ...facts, pid, port, schemaVersion: 1, started });
  return waitForRunning(webState(context), context);
};

/**
 * Stops the recorded process group, never another process, and clears the
 * record. Nothing to stop is no error.
 * @param {WebContext} context
 * @returns {Promise<WebState>}
 */
export const stopWeb = async (context) => {
  const record = readWebRecord(context.root);
  if (record !== undefined && recordIsRunning(record, context.host)) {
    await terminate(record.pid, context.host);
  }
  clearWebRecord(context.root);
  return webState(context);
};

/**
 * The environment of the server: the proxy's origin when `--public` gave one
 * and never an inherited one, and no NODE_ENV, which `next dev` sets itself.
 * @param {Readonly<NodeJS.ProcessEnv>} base @param {string} [publicOrigin]
 * @returns {NodeJS.ProcessEnv}
 */
export const serverEnvironment = (base, publicOrigin) => {
  const {
    ["MAIA_WEB_PUBLIC_ORIGIN"]: _inheritedOrigin,
    ["NODE_ENV"]: _inheritedMode,
    ...rest
  } = base;
  return {
    ...rest,
    ["MAIA_WEB_DIST_DIR"]: developmentDistribution,
    ["NEXT_TELEMETRY_DISABLED"]: "1",
    ...(publicOrigin === undefined
      ? {}
      : { ["MAIA_WEB_PUBLIC_ORIGIN"]: publicOrigin }),
  };
};

/**
 * Next alone, or with `node` the app's own development entry, which runs Next
 * and the HTTPS front for that Node on the block's ports.
 * @param {Readonly<{ node?: string; port: number; publicOrigin?: string; root: string }>} launch
 */
const launchNext = ({ node, port, publicOrigin, root }) => {
  const appRoot = join(root, "apps", "web");
  const nextBin = createRequire(join(appRoot, "package.json")).resolve(
    "next/dist/bin/next",
  );
  const arguments_ =
    node === undefined
      ? [nextBin, "dev", "--hostname", "127.0.0.1", "--port", String(port)]
      : [join(appRoot, "scripts", "development.ts"), node];
  const { directory, log } = webPaths(root);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const descriptor = openSync(log, "w", 0o600);
  try {
    const child = spawn(process.execPath, arguments_, {
      cwd: appRoot,
      detached: true,
      env: serverEnvironment(process.env, publicOrigin),
      stdio: ["ignore", descriptor, descriptor],
    });
    child.unref();
    if (child.pid === undefined) throw new Error("Next did not start.");
    return child.pid;
  } finally {
    closeSync(descriptor);
  }
};

/**
 * Runs a system command that inspects state. A program the platform lacks
 * (`ss` on macOS, `lsof` in a slim image) reads as no output.
 * @param {string} command @param {ReadonlyArray<string>} arguments_
 */
const inspect = (command, arguments_) => {
  try {
    return runCommand({
      arguments: arguments_,
      command,
      cwd: process.cwd(),
      environment: { ["LC_ALL"]: "C", ["TZ"]: "UTC" },
    });
  } catch {
    return { status: 1, stdout: "" };
  }
};

/** @param {number} pid @returns {Identity | undefined} */
const processIdentity = (pid) => {
  const result = inspect("ps", ["-o", "pgid=,lstart=", "-p", String(pid)]);
  const match = /^\s*(\d+)\s+(\S.*?)\s*$/u.exec(result.stdout);
  return result.status === 0 && match !== null
    ? { pgid: Number(match[1]), started: match[2] ?? "" }
    : undefined;
};

/** The pid and name of the process that listens on a port, from `ss`, else `lsof`. @param {number} port @returns {PortOwner} */
const listenerOf = (port) => {
  const fromSs = /users:\(\("([^"]*)",pid=(\d+)/u.exec(
    inspect("ss", ["-H", "-ltnp", `sport = :${String(port)}`]).stdout,
  );
  const pid =
    fromSs?.[2] ??
    /^p(\d+)$/mu.exec(
      inspect("lsof", ["-nP", `-iTCP:${String(port)}`, "-sTCP:LISTEN", "-Fpc"])
        .stdout,
    )?.[1];
  if (pid === undefined) return {};
  const commandLine = inspect("ps", ["-o", "args=", "-p", pid]).stdout.trim();
  return {
    command: commandLine === "" ? fromSs?.[1] : commandLine.slice(0, 120),
    pid: Number(pid),
  };
};

/** Whether a bind on the loopback port succeeds; any other failure than "in use" throws. @param {number} port @returns {Promise<boolean>} */
const portIsFree = (port) =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", (error) => {
      if ("code" in error && error.code === "EADDRINUSE") resolve(false);
      else reject(error);
    });
    probe.listen({ exclusive: true, host: "127.0.0.1", port }, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });

/** @param {number} port @returns {Promise<PortOwner | undefined>} */
const ownerOfLoopbackPort = async (port) =>
  (await portIsFree(port)) ? undefined : listenerOf(port);

/** @param {string} url @returns {Promise<boolean>} */
const answersHttp = (url) =>
  new Promise((resolve) => {
    const probe = request(url, { timeout: 10_000 }, (response) => {
      response.resume();
      resolve(true);
    });
    probe.once("timeout", () => {
      probe.destroy();
      resolve(false);
    });
    probe.once("error", () => {
      resolve(false);
    });
    probe.end();
  });

/**
 * Signals one process group, as a negative PID. It refuses a group of 1 or
 * less: -1 signals every process of the account, and 0 the caller's own group.
 * @param {number} pgid @param {NodeJS.Signals | 0} signal
 * @param {(pid: number, signal: NodeJS.Signals | 0) => unknown} [kill]
 */
export const signalGroup = (pgid, signal, kill = process.kill) => {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) {
    throw new Error(
      `Refusing to signal process group ${String(pgid)}: only a server group above 1 is signalled.`,
    );
  }
  try {
    kill(-pgid, signal);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") {
      return false;
    }
    throw error;
  }
};

/** @type {WebHost} */
export const systemHost = {
  answers: answersHttp,
  identityOf: processIdentity,
  launch: launchNext,
  now: () => Date.now(),
  ownerOfPort: ownerOfLoopbackPort,
  signal: signalGroup,
  sleep: (milliseconds) => delay(milliseconds),
};

/** @param {WebState} state @param {boolean} json */
export const formatWebState = (state, json) => {
  if (json) return JSON.stringify(state);
  return [
    `web app: ${state.state}`,
    `url:     ${state.url}`,
    ...(state.front === undefined ? [] : [`front:   ${state.front}`]),
    ...(state.node === undefined ? [] : [`node:    ${state.node}`]),
    ...(state.publicUrl === undefined ? [] : [`public:  ${state.publicUrl}`]),
    ...(state.pid === undefined ? [] : [`pid:     ${String(state.pid)}`]),
    `logs:    ${state.logs}`,
  ].join("\n");
};

/** @param {WebContext} context @param {WebArguments} options */
const showLogs = async ({ out, root }, options) => {
  const { log } = webPaths(root);
  if (options.follow) {
    const tail = spawn("tail", ["-n", "+1", "-f", log], { stdio: "inherit" });
    const [code] = /** @type {[number | null]} */ (await once(tail, "exit"));
    return code ?? 0;
  }
  try {
    out(readFileSync(log, "utf8").trimEnd());
    return 0;
  } catch {
    throw new Error(
      `No log at ${log}; start the web app with pnpm dev:web start.`,
    );
  }
};

/**
 * @type {Readonly<Record<"start" | "status" | "stop", (context: WebContext, options: WebArguments) => Promise<WebState>>>}
 */
const handlers = {
  start: startWeb,
  status: (context) => Promise.resolve(webState(context)),
  stop: stopWeb,
};

/**
 * Runs one command and returns its exit code; `context.out` receives what it
 * prints to standard output.
 * @param {ReadonlyArray<string>} arguments_ @param {WebContext} context
 */
export const runWeb = async (arguments_, context) => {
  const options = parseWebArguments(arguments_);
  if (options.command === "logs") return showLogs(context, options);
  const state = await handlers[options.command](context, options);
  context.out(formatWebState(state, options.json));
  return 0;
};

if (isDirectRun(import.meta.url)) {
  try {
    process.exitCode = await runWeb(process.argv.slice(2), {
      defaultPort: () => webPorts().development.next,
      frontPort: () => webPorts().development.front,
      host: systemHost,
      out: (text) => {
        console.info(text);
      },
      root: repositoryRoot,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
