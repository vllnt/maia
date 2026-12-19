/**
 * TEST INFRASTRUCTURE. This folder is never shipped. It starts the built Node
 * in test mode under a fresh root, as the panel's own end-to-end tests do, but
 * with the one setting the web app adds: the Node's `panel_origin` is the
 * HTTPS origin of the front, so the Node admits the page that the front
 * serves.
 */
import {
  type ChildProcess,
  type ChildProcessByStdio,
  execFile,
  spawn,
} from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { LocalNodeClient } from "@maiaos/sdk";
import { connectNodeApi } from "@maiaos/sdk/node";

import {
  makeTemporaryDirectory,
  nodeRootFolder,
} from "../../../scripts/lib/temporary-directory.mjs";

import { heldAtAdmission, printedRefusal } from "./admission.ts";
import { CODEX_DRIVER_VERSION } from "./codex-driver.ts";
import { appendRunLog, lineSplitter } from "./run-log.ts";
import { stopUnlessEnded } from "./stop.ts";

const run = promisify(execFile);

const REPOSITORY_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const NODE_BIN = join(REPOSITORY_ROOT, "services/node/dist/bin/maia-node.mjs");
const CLI_BIN = join(REPOSITORY_ROOT, "apps/cli/dist/bin/maia.mjs");
const PROFILE = "web-e2e";
const READY_LINE = '"maia.node-api.ready"';
const READY_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 15_000;
const STDERR_TAIL = 4000;

/** A Node started for one run. */
export type TestNode = {
  readonly client: LocalNodeClient;
  /** The environment the Node runs in; a CLI run against it takes the same. */
  readonly environment: NodeJS.ProcessEnv;
  /**
   * Resolves once the running Node process exits, on its own or by `stop`,
   * and never kills it.
   */
  readonly exited: () => Promise<void>;
  /** The Node's loopback origin, for example `http://127.0.0.1:41000`. */
  readonly origin: string;
  /**
   * Shuts the Node down and starts it again on the same root; it serves on
   * the same port, so the front and every page reach it again.
   */
  readonly restart: () => Promise<void>;
  /** The fresh temporary root that holds the Node's whole state. */
  readonly root: string;
  /** Shuts the Node down with `node.shutdown` and removes the root. */
  readonly stop: () => Promise<void>;
};

/** What a run adds to the test Node. */
export type NodeOptions = {
  /**
   * The source of a stand-in for the Codex app-server. The run writes it as
   * a program under the root and names it to the Node as its Codex
   * (`MAIA_NODE_TEST_CODEX_EXECUTABLE` with its digest and version, and
   * `MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION`), so a Session can start
   * and take a turn. Without it the Node starts no process.
   */
  readonly codexDriver?: string;
  /**
   * Lines added to the Node's `[node]` table, after the run's own, so a
   * spec sets a limit the way a person would: `["headroom_enabled = true"]`.
   */
  readonly nodeSettings?: readonly string[];
};

/** Where the stand-in for the Codex app-server lives: inside the root, as the Node requires of a test executable. */
const driverPathOf = (root: string) => join(root, "bin", "codex");

/** The stand-in as a program the Node can run by its path: this Node.js runs the source. */
const executableOf = (source: string) => `#!${process.execPath}\n${source}`;

/**
 * A `maia` program that runs the built CLI. A coding Session's tools reach
 * the Node through it, and the Node refuses one inside the root, which the
 * Session may write, so it lives in a folder of its own.
 */
const maiaShimOf = () =>
  `#!/bin/sh\nexec "${process.execPath}" "${CLI_BIN}" "$@"\n`;

/**
 * Where the Node looks programs up. The stand-in's folder comes first when a
 * run has one: without it the Node fails the Session's start with "The test
 * process target is not admitted.". The `maia` folder follows.
 */
const pathOf = (root: string, bin: string, { codexDriver }: NodeOptions) =>
  [
    ...(codexDriver === undefined ? [] : [dirname(driverPathOf(root))]),
    bin,
    dirname(process.execPath),
    "/usr/bin",
    "/bin",
  ].join(":");

/** Next's types make `NODE_ENV` a required key of every environment. */
const environmentOf = (
  root: string,
  bin: string,
  options: NodeOptions,
): NodeJS.ProcessEnv => ({
  ["HOME"]: root,
  ["MAIA_HOME"]: join(root, "maia-home"),
  ...(options.codexDriver === undefined
    ? {}
    : {
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE"]: driverPathOf(root),
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256"]: createHash("sha256")
          .update(executableOf(options.codexDriver))
          .digest("hex"),
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION"]: CODEX_DRIVER_VERSION,
        ["MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION"]: "1",
      }),
  // The test hook that lets a test-mode Linux Node run Git for a Project.
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: join(root, "panel"),
  ["MAIA_TEST_MODE"]: "1",
  ["NODE_ENV"]: "test",
  ["PATH"]: pathOf(root, bin, options),
  ["TMPDIR"]: root,
  ["USERPROFILE"]: root,
  ["XDG_RUNTIME_DIR"]: join(root, "run"),
  ["XDG_STATE_HOME"]: join(root, "state"),
});

/**
 * The folders and files the Node reads at start: its `config.toml` with the
 * root as `runtime.root`, the front's origin and host headroom admission off (a busy machine would
 * otherwise refuse a test's Session), and a stand-in page for the `/panel/` route, which the Node
 * mounts when an asset folder exists. The web app serves no page there.
 */
const prepare = async (
  root: string,
  panelOrigin: string,
  { codexDriver, nodeSettings = ["headroom_enabled = false"] }: NodeOptions,
) => {
  await Promise.all(
    ["maia-home", "panel", "run", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700, recursive: true }),
    ),
  );
  await writeFile(
    join(root, "maia-home", "config.toml"),
    `[node]\n${nodeSettings.map((line) => `${line}\n`).join("")}panel_origin = "${panelOrigin}"\n[runtime]\nroot = ${JSON.stringify(root)}\n`,
  );
  await writeFile(
    join(root, "panel", "index.html"),
    "<!doctype html><title>Maia</title>\n",
  );
  if (codexDriver === undefined) return;
  // The Node takes an executable that is its owner's alone, so no one else may write it.
  await mkdir(dirname(driverPathOf(root)), { mode: 0o700 });
  await writeFile(driverPathOf(root), executableOf(codexDriver), {
    mode: 0o700,
  });
};

/** The last bytes a stream wrote, as text, kept up to date while the process runs. */
const tailOf = (stream: Readable) => {
  const tail = { text: "" };
  stream.on("data", (chunk: Buffer) => {
    tail.text = (tail.text + chunk.toString("utf8")).slice(-STDERR_TAIL);
  });
  return tail;
};

/** Kills `child` and rejects with a readiness timeout after the OS reaps it. */
const reapOnTimeout = (
  child: NodeChild,
  stderr: { readonly text: string },
  reject: (error: Error) => void,
) => {
  const exited = waitForExit(child);
  child.kill("SIGKILL");
  void exited.then(() => {
    reject(new Error(`The Node was not ready in time.\n${stderr.text}`));
  });
};

type ReadyCallbacks = {
  readonly onData: () => void;
  readonly onError: (error: Error) => void;
  readonly onExit: (code: null | number) => void;
};

const detachReady = (
  child: ChildProcessByStdio<null, Readable, Readable>,
  timer: NodeJS.Timeout,
  { onData, onError, onExit }: ReadyCallbacks,
) => {
  clearTimeout(timer);
  child.stdout.off("data", onData);
  child.off("error", onError);
  child.off("exit", onExit);
};

type ReadyInput = {
  readonly child: ChildProcessByStdio<null, Readable, Readable>;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: ChildProcess) => void;
  readonly settle: (action: () => void) => void;
  readonly stderr: { readonly text: string };
};

const readyCallbacks = ({
  child,
  reject,
  resolve,
  settle,
  stderr,
}: ReadyInput): ReadyCallbacks => {
  const stdout = tailOf(child.stdout);
  return {
    onData: () => {
      if (stdout.text.includes(READY_LINE))
        settle(() => {
          resolve(child);
        });
    },
    onError: (error) => {
      settle(() => {
        reject(error);
      });
    },
    onExit: (code) => {
      settle(() => {
        reject(
          new Error(`The Node exited with ${String(code)}.\n${stderr.text}`),
        );
      });
    },
  };
};

/** Resolves on the Node's ready line; rejects on spawn error, unexpected exit, or timeout after reaping. */
export const whenReady = (
  child: ChildProcessByStdio<null, Readable, Readable>,
  stderr: { readonly text: string },
  timeoutMs = READY_TIMEOUT_MS,
): Promise<ChildProcess> =>
  new Promise<ChildProcess>((resolve, reject) => {
    const settle = (action: () => void) => {
      detachReady(child, timer, callbacks);
      action();
    };
    const callbacks = readyCallbacks({
      child,
      reject,
      resolve,
      settle,
      stderr,
    });
    const timer = setTimeout(() => {
      settle(() => {
        reapOnTimeout(child, stderr, reject);
      });
    }, timeoutMs);
    child.stdout.on("data", callbacks.onData);
    child.once("error", callbacks.onError);
    child.once("exit", callbacks.onExit);
  });

/** The run-log record that holds every line the Node under `root` writes. */
export const nodeRunLogName = (root: string) => `node-${basename(root)}.log`;

/** Starts the Node under the root and waits for its ready line; its output also goes to the run's record. */
const launch = (root: string, environment: NodeJS.ProcessEnv) => {
  const child = spawn(
    process.execPath,
    [NODE_BIN, "--desktop", "--profile", PROFILE, "--json"],
    { cwd: root, env: environment, stdio: ["ignore", "pipe", "pipe"] },
  );
  const record = nodeRunLogName(root);
  [child.stdout, child.stderr].forEach((stream) => {
    const lines = lineSplitter((line) => {
      appendRunLog(record, line);
    });
    stream.on("data", lines.push);
    stream.once("close", lines.end);
  });
  return whenReady(child, tailOf(child.stderr));
};

/** Resolves once `child` has exited, by any cause; never kills it. */
const exitOf = (child: NodeChild) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("exit", () => {
      resolve();
    });
  });

const waitForExit = (child: NodeChild) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, EXIT_TIMEOUT_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** Terminates `child` with SIGTERM if running and waits until it exits (falling back to SIGKILL). */
const terminateChild = (child: NodeChild): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  const exited = waitForExit(child);
  child.kill("SIGTERM");
  return exited;
};

/**
 * The run's fresh root, its `maia` folder, and how to remove both. A run a
 * signal ends removes them too.
 */
const makeFolders = async () => {
  const root = makeTemporaryDirectory(join(nodeRootFolder(), "m-web-"));
  try {
    const bin = makeTemporaryDirectory("/tmp/m-web-bin-");
    const remove = () => {
      root.remove();
      bin.remove();
    };
    try {
      await writeFile(join(bin.path, "maia"), maiaShimOf(), { mode: 0o700 });
    } catch (error: unknown) {
      remove();
      throw error;
    }
    return { bin: bin.path, remove, root: root.path };
  } catch (error: unknown) {
    root.remove();
    throw error;
  }
};

/** A launched process handle the fixture signals and waits on until exit. */
export type NodeChild = Pick<
  ChildProcess,
  "exitCode" | "kill" | "once" | "signalCode"
>;

/** Minimal shutdown client contract for a running Node. */
export type NodeShutdownClient = Pick<LocalNodeClient, "shutdown">;

type ConnectNode<TClient> = (
  root: string,
) => Promise<{ readonly client: TClient; readonly origin: string }>;

type LaunchNode = (
  root: string,
  environment: NodeJS.ProcessEnv,
) => Promise<NodeChild>;

type OpenNodeInput<TClient extends NodeShutdownClient> = {
  readonly connect: ConnectNode<TClient>;
  readonly environment: NodeJS.ProcessEnv;
  readonly launch: LaunchNode;
  readonly prepare: (root: string) => Promise<void>;
  readonly remove: () => void;
  readonly root: string;
};

type OpenedNode<TClient extends NodeShutdownClient> = {
  readonly client: TClient;
  readonly environment: NodeJS.ProcessEnv;
  readonly exited: () => Promise<void>;
  readonly origin: string;
  readonly restart: () => Promise<void>;
  readonly root: string;
  readonly stop: () => Promise<void>;
};

/**
 * Starts a Node under a prepared folder, connects its SDK client, and
 * returns the running handle. Any prepare, launch or discovery failure
 * terminates and reaps a started child and removes the folders; `stop`
 * always terminates, reaps and removes the folders even when shutdown
 * RPC rejects.
 */
export const openNode = async <TClient extends NodeShutdownClient>(
  input: OpenNodeInput<TClient>,
): Promise<OpenedNode<TClient>> => {
  const started: { child?: NodeChild } = {};
  try {
    await input.prepare(input.root);
    started.child = await input.launch(input.root, input.environment);
    const { client, origin } = await input.connect(input.root);
    const running = { child: started.child, client };
    return {
      get client() {
        return running.client;
      },
      environment: input.environment,
      exited: () => exitOf(running.child),
      origin,
      ...lifecycleOf({ ...input, running }),
      root: input.root,
    };
  } catch (error: unknown) {
    try {
      if (started.child !== undefined) await terminateChild(started.child);
    } finally {
      input.remove();
    }
    throw error;
  }
};

/**
 * Starts the built Node in test mode under a fresh root and connects the SDK
 * to it. Build the Node first: `pnpm --filter "@maiaos/node..." build`.
 */
export const startNode = async (
  panelOrigin: string,
  options: NodeOptions = {},
): Promise<TestNode> => {
  const { bin, remove, root } = await makeFolders();
  const environment = environmentOf(root, bin, options);
  return openNode({
    connect: async (stateRoot) => {
      const { client, descriptor } = await connectNodeApi({
        profile: PROFILE,
        runtimeRootOverride: stateRoot,
      });
      return { client, origin: descriptor.endpoint.origin };
    },
    environment,
    launch,
    prepare: (stateRoot) => prepare(stateRoot, panelOrigin, options),
    remove,
    root,
  });
};

/** The Node process and the client a restart replaces. */
type Running<TClient> = { child: NodeChild; client: TClient };

/** Sends graceful shutdown and reaps `running.child`, terminating it if shutdown rejects. */
const shutdownRunning = async <TClient extends NodeShutdownClient>(
  running: Running<TClient>,
  count: number,
) => {
  try {
    await running.client.shutdown({
      messageId: `web_e2e_shutdown_${String(count)}`,
    });
    await waitForExit(running.child);
  } catch (error: unknown) {
    await terminateChild(running.child);
    throw error;
  }
};

type LifecycleInput<TClient extends NodeShutdownClient> = {
  readonly connect: ConnectNode<TClient>;
  readonly environment: NodeJS.ProcessEnv;
  readonly launch: LaunchNode;
  readonly remove: () => void;
  readonly root: string;
  readonly running: Running<TClient>;
};

/** Launches a replacement child and reconnects its client, terminating it if discovery rejects. */
const relaunchRunning = async <TClient extends NodeShutdownClient>({
  connect,
  environment,
  launch: spawnNode,
  root,
  running,
}: Omit<LifecycleInput<TClient>, "remove">) => {
  const nextChild = await spawnNode(root, environment);
  try {
    const { client } = await connect(root);
    running.child = nextChild;
    running.client = client;
  } catch (error: unknown) {
    await terminateChild(nextChild);
    throw error;
  }
};

/** Restarts and stops the Node in `running`; each shutdown carries its own message id. */
const lifecycleOf = <TClient extends NodeShutdownClient>(
  input: LifecycleInput<TClient>,
): Pick<TestNode, "restart" | "stop"> => {
  const shutdowns = { count: 0 };
  const shutdown = () => {
    shutdowns.count += 1;
    return shutdownRunning(input.running, shutdowns.count);
  };
  return {
    restart: async () => {
      await shutdown();
      await relaunchRunning(input);
    },
    stop: async () => {
      try {
        await shutdown();
      } finally {
        input.remove();
      }
    },
  };
};

/** A client of a running test Node by its state root, for a worker that holds nothing but the stack's view. */
export const nodeClientOf = async (root: string): Promise<LocalNodeClient> => {
  const { client } = await connectNodeApi({
    profile: PROFILE,
    runtimeRootOverride: root,
  });
  return client;
};

/**
 * Stops a Session a test started, at its current revision; a Session
 * already over stays as the Node left it (`stopUnlessEnded`). A test Node runs at most 8 stand-in Sessions at
 * once for its one integration authorization and the seed holds most of
 * them, so a started Session left running takes the place of the next one
 * a test starts. A retry at the same revision keeps the command id.
 */
export const stopSession = async (root: string, sessionId: string) => {
  const client = await nodeClientOf(root);
  await stopUnlessEnded({
    show: async (attempt) => {
      const { session } = await client.showSession(
        { sessionId },
        { messageId: `request_web_show_${sessionId}_${String(attempt)}` },
      );
      return session;
    },
    stop: async (revision, attempt) =>
      client.stopSession(
        {
          commandId: `command_web_stop_${sessionId}_${revision}`,
          expectedRevision: revision,
          sessionId,
        },
        { messageId: `request_web_stop_${sessionId}_${String(attempt)}` },
      ),
  });
};

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/**
 * The number of tries in all a sign-in the Node turned away at its request slots
 * gets, and the first wait between them (it doubles). The CLI's own
 * admission retries span about 1.5 s; a page load of the whole suite holds
 * the slots longer than that.
 */
const ADMISSION_TRIES = 5;
const ADMISSION_FIRST_WAIT_MS = 200;

const pause = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Runs the CLI; a refusal at the Node's request slots goes again with the
 * same arguments, so the same command id, for at most `ADMISSION_TRIES`
 * tries in all. Every other failure, and the last refusal, passes on.
 */
const runAdmitted = async (
  cliArguments: readonly string[],
  options: { readonly cwd: string; readonly env: NodeJS.ProcessEnv },
  attempt = 0,
): Promise<{ readonly stdout: string }> => {
  try {
    return await run(process.execPath, [...cliArguments], options);
  } catch (error: unknown) {
    if (!heldAtAdmission(error) || attempt + 1 >= ADMISSION_TRIES) throw error;
    appendRunLog(
      "sign-in.log",
      `admission refusal ${String(attempt + 1)}: ${JSON.stringify(printedRefusal(error))}`,
    );
    await pause(ADMISSION_FIRST_WAIT_MS * 2 ** attempt);
    return runAdmitted(cliArguments, options, attempt + 1);
  }
};

type CliRun = { readonly code: number; readonly stdout: string };

/** Runs `[file, ...arguments]` in the test Node's environment with `input` on stdin: its exit code and what it printed. */
const runProgram = async (
  node: Pick<TestNode, "environment" | "root">,
  [file = "", ...programArguments]: readonly string[],
  input: string,
): Promise<CliRun> => {
  const running = run(file, programArguments, {
    cwd: node.root,
    env: { ...node.environment },
  });
  running.child.stdin?.end(input);
  try {
    const { stdout } = await running;
    return { code: 0, stdout };
  } catch (error: unknown) {
    const code = fieldOf(error, "code");
    const stdout = fieldOf(error, "stdout");
    if (typeof code !== "number") throw error;
    return { code, stdout: typeof stdout === "string" ? stdout : "" };
  }
};

/**
 * Runs the built CLI against the test Node, as a person at the terminal
 * does: its exit code and what it printed, whether it passed or failed.
 * `input` is its stdin, for a `--prompt-stdin` command.
 */
export const runCli = async (
  node: Pick<TestNode, "environment" | "root">,
  cliArguments: readonly string[],
  input = "",
): Promise<CliRun> =>
  runProgram(
    node,
    [process.execPath, CLI_BIN, "--profile", PROFILE, ...cliArguments],
    input,
  );

/** One shell word: `script` takes the command as a single line. */
const shellWord = (word: string): string =>
  `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Runs the built CLI at a pseudo-terminal, through util-linux `script`: a
 * command that a person alone may run, such as `maia inbox answer`, refuses
 * a pipe. The terminal merges stdout and stderr, so `stdout` holds both.
 */
export const runCliAtTerminal = async (
  node: Pick<TestNode, "environment" | "root">,
  cliArguments: readonly string[],
): Promise<CliRun> =>
  runProgram(
    node,
    [
      "script",
      "-qec",
      [process.execPath, CLI_BIN, "--profile", PROFILE, ...cliArguments]
        .map(shellWord)
        .join(" "),
      "/dev/null",
    ],
    "",
  );

/**
 * The sign-in link that `maia panel open --json` prints for the front, run
 * with the built CLI as a person does at the terminal. A code works once, so
 * each call mints a new link.
 */
export const pairingLink = async (
  node: Pick<TestNode, "environment" | "root">,
  frontOrigin: string,
): Promise<string> => {
  const { stdout } = await runAdmitted(
    [
      CLI_BIN,
      "--profile",
      PROFILE,
      "--json",
      "panel",
      "open",
      "--origin",
      frontOrigin,
      "--command-id",
      `command_web_open_${randomUUID().replaceAll("-", "")}`,
      "--yes",
    ],
    { cwd: node.root, env: { ...node.environment } },
  );
  const printed: unknown = JSON.parse(stdout);
  const link = fieldOf(fieldOf(fieldOf(printed, "result"), "result"), "url");
  if (typeof link !== "string")
    throw new Error(`maia panel open printed no link: ${stdout}`);
  return link;
};
