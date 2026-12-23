import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import {
  CODEX_DRIVER_SOURCE,
  CODEX_DRIVER_VERSION,
} from "../../apps/web/e2e/codex/codex-driver.ts";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";
import { nodeRootFolder } from "../lib/temporary-directory.mjs";

import {
  BUDGET_FILE,
  COPIED,
  FLOW_DOCUMENT,
  HOLDS_TERMINAL,
  OWN,
  parseFlow,
  placeholdersOf,
  programOf,
} from "./onboarding-flow.mjs";
import { assertSandboxed } from "./sandbox.mjs";

/**
 * Drives the quick start's flow (`onboarding-flow.mjs`) against the built
 * Node and CLI, as a person at a terminal does, and times it from the Node's
 * start to the first answer on the Session's stream. The Node runs in test
 * mode on a fresh root: HOME, MAIA_HOME, XDG_STATE_HOME, XDG_RUNTIME_DIR and
 * TMPDIR all sit under one temporary folder, and the Codex it finds on its
 * PATH is the stand-in of `apps/web/e2e/codex/codex-driver.ts`, with the probes
 * `maia setup` makes and the host-authority posture added here.
 *
 * Each line runs on a pseudo-terminal from util-linux `script(1)`, the
 * flavor that passes typed input, so the CLI asks its questions as it asks a
 * person; the drive answers `y` to each and counts them. The shell traces
 * each command it runs (`set -x`), and the drive counts the traces, so its
 * count of the commands it ran stands apart from the page's parse.
 *
 * What the drive adapts, with the run still the documented path
 * (`adaptations`): the `pnpm` install lines do not run, because the Node and
 * the CLI are this checkout's build behind `maia` and `maia-node` programs on
 * the PATH; `--harness claude-code` runs as `codex-cli`, the stand-in's
 * executor; the Node's `config.toml` allows a host-authority Session, which
 * a documented run never asks for.
 *
 * With `install`, the drive runs the install lines too, with this
 * checkout's packed build (`packed-build.mjs`) or the published packages,
 * so `maia` and `maia-node` are the programs pnpm installed into the root,
 * and the clock starts at the flow's first line. pnpm, git and script(1)
 * come from the system folders, never another agent CLI on the caller's
 * PATH. That Node keeps a user's default settings: its `config.toml`
 * allows no host-authority Session, so on a host that cannot run the Codex
 * sandbox the drive stops, blocked, before `maia session create`.
 *
 * What makes a run substituted, never the budget's measure
 * (`substitutions`): without `install`, on a host that cannot run the Codex
 * sandbox (no bubblewrap, or user namespaces restricted), `--base HEAD`
 * runs as `--host-authority`; with `headroom: false`, the drive raises the
 * Node's load limit (`NO_LOAD_LIMIT`), so a busy host cannot refuse the
 * Session; its memory and disk floors stay on.
 *
 * A typed line other than an install line that exits non-zero or takes too
 * long, and a first answer that never comes, fail the story
 * (`StoryFailure`); any other error means the drive could not judge it.
 *
 *   node scripts/benchmarks/onboarding-drive.mjs [--runs <n>]
 *
 * Build first: `pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`.
 *
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {"documented" | "substituted"} RunKind
 * @typedef {Readonly<{ adaptations: ReadonlyArray<string>; firstAnswerMs: number; firstAnswerSeconds: number; kind: RunKind; notRun: number; prompts: number; ran: number; substitutions: ReadonlyArray<string>; terminals: number }>} DriveResult what the drive observed: `ran` commands the shell traced, `notRun` commands of the install lines it skipped, `firstAnswerMs` the clock's start to the Node's `recordedAt` of the first answer
 * @typedef {Readonly<{ packages: ReadonlyMap<string, string>; pnpm: string }>} Install what the install lines take, package ID to tarball path or registry spec, and the pnpm entry script they run
 * @typedef {Readonly<{ headroom?: boolean; install?: Install; markdown?: string; verify?: (fixture: Fixture) => Promise<void> }>} DriveOptions `headroom: false` raises the Node's load limit (`NO_LOAD_LIMIT`), which makes the run substituted; `verify` judges the Node after the first answer, before the drive stops it
 * @typedef {Readonly<{ bin: string; environment: NodeJS.ProcessEnv; repository: string; root: string }>} Fixture
 * @typedef {Readonly<{ cwd: string; environment: NodeJS.ProcessEnv }>} Where
 * @typedef {{ adaptations: string[]; answeredAt?: number; began?: number; held: ChildProcess[]; install?: Install; nodes: number[]; notRun: number; questions: number; ran: number; sandbox: boolean; session: string; started?: number; substitutions: string[]; umask: string; values: Map<string, string> }} Tally
 */

export const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const NODE_BIN = join(
  REPOSITORY_ROOT,
  "services/node/dist/bin/maia-node.mjs",
);
export const CLI_BIN = join(REPOSITORY_ROOT, "apps/cli/dist/bin/maia.mjs");

/** The sources the two builds come from; a newer one makes a build stale. */
const SOURCE_TREES = [
  "apps/cli/src",
  "packages/agent/src",
  "packages/protocol/src",
  "packages/sdk/src",
  "services/node/src",
];

export const READY_LINE = '"maia.node-api.ready"';

/**
 * The Node setting that keeps host load from refusing a Session, the
 * schema's top value in place of the default 1 per CPU; the memory and disk
 * floors stay on, unlike `headroom_enabled = false`.
 */
export const NO_LOAD_LIMIT = "max_load_per_cpu = 1000";

/**
 * A story step that did not do what the story expects of Maia: it fails the
 * story. Any other error blocks it, since the run could not judge it.
 */
export class StoryFailure extends Error {}

/**
 * Runs one step the story judges: an error it throws fails the story,
 * naming the step.
 * @template T @param {string} what @param {Promise<T>} step @returns {Promise<T>}
 */
export const storyStep = (what, step) =>
  step.catch((/** @type {unknown} */ error) => {
    const message = error instanceof Error ? error.message : String(error);
    throw new StoryFailure(`${what}: ${message}`.slice(0, 600));
  });
const STEP_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 15_000;
const QUESTION = "[y/N] ";
/** The shell's trace prefix (PS4), one per command it runs. */
const TRACE = "+onboarding-ran ";
const SIGNALS = /** @type {const} */ (["SIGINT", "SIGTERM"]);
/** The line that starts the Node in the background and returns once the Node answers ready. */
const STARTS_NODE = /^maia\s+node\s+start$/u;

/**
 * The answers to the probes `maia setup` makes of a Codex it detects: its
 * version, and `login status` as signed in with ChatGPT. Any other
 * subcommand but `app-server` exits 2 at once, so no probe waits on stdin.
 */
const PROBES = `const cli = process.argv.slice(2);
if (cli[0] === "--version") {
  process.stdout.write("codex-cli ${CODEX_DRIVER_VERSION}\\n");
  process.exit(0);
}
if (cli[0] === "login" && cli[1] === "status") {
  process.stdout.write("Logged in using ChatGPT\\n");
  process.exit(0);
}
if (cli.length > 0 && cli[0] !== "app-server") {
  process.stderr.write("The stand-in has no command " + cli.join(" ") + "\\n");
  process.exit(2);
}
`;

/** The `[node]` line that lets the checkout's test-mode Node start a host-authority Session. */
const HOST_AUTHORITY_ALLOWED = 'host_authority = "enabled"';

/**
 * A thread asked for `danger-full-access`, a host-authority Session, reports
 * that posture and its approval policy back, as the Node requires; every
 * other thread keeps the stand-in's `readOnly` sandbox.
 */
const HOST_POSTURE = [
  ["const open = (threadId) => ({", "const open = (threadId, params) => ({"],
  [
    '  sandbox: { type: "readOnly" },',
    `  ...(params?.sandbox === "danger-full-access"
    ? { approvalPolicy: params.approvalPolicy, sandbox: { type: "dangerFullAccess" } }
    : { sandbox: { type: "readOnly" } }),`,
  ],
  [
    '"thread/resume": ({ threadId }) => open(threadId),',
    '"thread/resume": (params) => open(params.threadId, params),',
  ],
  [
    '"thread/start": () => open(nextId("thread")),',
    '"thread/start": (params) => open(nextId("thread"), params),',
  ],
];

/**
 * The stand-in Codex the drive runs: the web end-to-end one, with the probes
 * of `maia setup` and the host-authority posture. A change to the stand-in
 * that moves a line this patches fails here, naming it.
 * @returns {string}
 */
export const onboardingCodex = () =>
  PROBES +
  HOST_POSTURE.reduce((source, [from = "", to = ""]) => {
    if (!source.includes(from))
      throw new Error(
        `apps/web/e2e/codex/codex-driver.ts no longer holds '${from}'; update HOST_POSTURE in scripts/benchmarks/onboarding-drive.mjs`,
      );
    return source.replace(from, to);
  }, CODEX_DRIVER_SOURCE);

/** @param {string} text */
const plain = (text) => stripVTControlCharacters(text).replaceAll("\r", "");

/** @param {string} text */
const tracesIn = (text) => text.split(TRACE).length - 1;

/** @param {string} script */
export const shimOf = (script) =>
  `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`;

/**
 * What an install run adds to the environment: pnpm's folders under the
 * root, and a PATH of the stand-in Codex, the programs pnpm installs, the
 * drive's `node` and `pnpm`, and the system folders alone.
 * @param {string} root @param {string} bin
 * @returns {NodeJS.ProcessEnv}
 */
const installEnvironment = (root, bin) => ({
  ["MAIA_BENCH_CLI"]: join(root, "pnpm", "bin", "maia"),
  ["PATH"]: [
    join(root, "bin"),
    join(root, "pnpm", "bin"),
    bin,
    "/usr/bin",
    "/bin",
  ].join(":"),
  ["PNPM_HOME"]: join(root, "pnpm"),
  ["XDG_CACHE_HOME"]: join(root, "cache"),
  ["XDG_CONFIG_HOME"]: join(root, "config"),
  ["XDG_DATA_HOME"]: join(root, "data"),
});

/** The stand-in Codex a fixture's Node runs as its agent, under its root. @param {string} root */
export const standInAgentOf = (root) => join(root, "bin", "codex");

/**
 * The Node's environment: everything it and the CLI write sits under the
 * root, and its PATH finds the stand-in Codex first.
 * @param {string} root @param {string} bin @param {string} source the stand-in, as written
 * @returns {NodeJS.ProcessEnv}
 */
const environmentOf = (root, bin, source) => ({
  ["HOME"]: root,
  ["LANG"]: "C.UTF-8",
  ["MAIA_HOME"]: join(root, "maia-home"),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE"]: standInAgentOf(root),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256"]: createHash("sha256")
    .update(source)
    .digest("hex"),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION"]: CODEX_DRIVER_VERSION,
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION"]: "1",
  ["MAIA_TEST_MODE"]: "1",
  ["NODE_ENV"]: "test",
  ["PATH"]: [
    join(root, "bin"),
    bin,
    dirname(process.execPath),
    "/usr/bin",
    "/bin",
  ].join(":"),
  ["PS4"]: TRACE,
  ["SHELL"]: "/bin/sh",
  ["TERM"]: "xterm-256color",
  ["TMPDIR"]: root,
  ["USER"]: process.env.USER ?? "maia",
  ["XDG_RUNTIME_DIR"]: join(root, "run"),
  ["XDG_STATE_HOME"]: join(root, "state"),
});

/**
 * Writes the programs outside the root, where a Session cannot write: the
 * `maia` and `maia-node` of this checkout's build, or for an install run
 * the `node` and `pnpm` the install lines and the installed programs run.
 * @param {string} bin @param {Install} [install]
 */
const writePrograms = async (bin, install) => {
  if (install === undefined) {
    await writeFile(join(bin, "maia"), shimOf(CLI_BIN), { mode: 0o700 });
    await writeFile(join(bin, "maia-node"), shimOf(NODE_BIN), { mode: 0o700 });
    return;
  }
  await symlink(process.execPath, join(bin, "node"));
  await writeFile(join(bin, "pnpm"), shimOf(install.pnpm), { mode: 0o700 });
};

/**
 * Writes the root: the stand-in Codex inside it (the Node takes a test
 * executable there and nowhere else, its owner's alone), the programs
 * outside it (`writePrograms`), and a repository with one commit.
 * @param {string} root @param {string} bin @param {Readonly<{ headroom: boolean; install?: Install }>} options
 */
const writeFixture = async (root, bin, { headroom, install }) => {
  await Promise.all(
    ["bin", "maia-home", "repository", "run", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700 }),
    ),
  );
  const source = `#!${process.execPath}\n${onboardingCodex()}`;
  await writeFile(standInAgentOf(root), source, { mode: 0o700 });
  await writePrograms(bin, install);
  const node = [
    ...(headroom ? [] : [NO_LOAD_LIMIT]),
    ...(install === undefined ? [HOST_AUTHORITY_ALLOWED] : []),
  ];
  await writeFile(
    join(root, "maia-home", "config.toml"),
    `${node.length === 0 ? "" : `[node]\n${node.join("\n")}\n`}[runtime]\nroot = ${JSON.stringify(root)}\n`,
  );
  initializeFixtureRepository(join(root, "repository"));
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "-m", "Start"],
    cwd: join(root, "repository"),
  });
  return source;
};

/**
 * Removes the drive's folders. script(1) runs the Node in its own terminal
 * session, so the Node can still be writing its database while it drains
 * after script(1) exits; `rm` retries until it has stopped.
 * @param {ReadonlyArray<string>} folders
 */
export const removeFolders = (...folders) =>
  Promise.all(
    folders.map((path) =>
      rm(path, {
        force: true,
        maxRetries: 10,
        recursive: true,
        retryDelay: 100,
      }),
    ),
  );

/** A variable a release build never reads: test mode and its switches. */
const TEST_VARIABLE = /^(?:MAIA_TEST_MODE|NODE_ENV|MAIA_NODE_TEST_\w+)$/u;

/**
 * The environment without test mode and its switches, as a user's shell
 * has it: the installed packages find the stand-in as an agent CLI on the
 * PATH.
 * @param {NodeJS.ProcessEnv} environment @returns {NodeJS.ProcessEnv}
 */
export const withoutTestMode = (environment) =>
  Object.fromEntries(
    Object.entries(environment).filter(([key]) => !TEST_VARIABLE.test(key)),
  );

/**
 * A new fixture, refused unless every folder its environment names sits
 * inside its root (`assertSandboxed`). An install run's environment has no
 * test mode (`withoutTestMode`).
 * @param {boolean} headroom @param {Install} [install] @returns {Promise<Fixture>}
 */
export const makeFixture = async (headroom, install) => {
  const root = await realpath(
    await mkdtemp(join(nodeRootFolder(), "maia-onboarding-")),
  );
  const bin = await realpath(
    await mkdtemp(join(tmpdir(), "maia-onboarding-bin-")),
  );
  const source = await writeFixture(root, bin, {
    headroom,
    ...(install === undefined ? {} : { install }),
  }).catch(async (/** @type {unknown} */ error) => {
    await removeFolders(root, bin);
    throw error;
  });
  const environment =
    install === undefined
      ? environmentOf(root, bin, source)
      : withoutTestMode({
          ...environmentOf(root, bin, source),
          ...installEnvironment(root, bin),
        });
  try {
    assertSandboxed(environment, root);
  } catch (error) {
    await removeFolders(root, bin);
    throw error;
  }
  return { bin, environment, repository: join(root, "repository"), root };
};

/**
 * Rejects with `what` when `promise` has not settled in time.
 * @template T
 * @param {Promise<T>} promise @param {string} what @param {() => void} onTimeout
 * @returns {Promise<T>}
 */
export const withinTime = (promise, what, onTimeout) => {
  /** @type {{ id?: NodeJS.Timeout }} */
  const timer = {};
  /** @type {Promise<T>} */
  const deadline = new Promise((_resolve, reject) => {
    timer.id = setTimeout(() => {
      onTimeout();
      reject(
        new Error(
          `${what} took longer than ${String(STEP_TIMEOUT_MS / 1000)} s`,
        ),
      );
    }, STEP_TIMEOUT_MS);
  });
  return Promise.race([promise, deadline]).finally(() => {
    clearTimeout(timer.id);
  });
};

/** Whether a child has ended, by an exit code or a signal. @param {ChildProcess} child */
const ended = (child) => child.exitCode !== null || child.signalCode !== null;

/**
 * Signals a child's whole process group; a group already gone is nothing to
 * stop. A PID of 1 or less names no child's group (0 is this process's
 * group, -1 every process it may signal), so it signals nothing.
 * @param {ChildProcess} child @param {NodeJS.Signals} signal
 */
export const killGroup = (child, signal) => {
  if (child.pid === undefined || child.pid <= 1) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (at(error, ["code"]) !== "ESRCH") throw error;
  }
};

/**
 * @typedef {{ output: string; questions: number; undelivered: boolean }} Seen
 * @typedef {Readonly<{ output: string; questions: number; ran: number }>} TerminalRun
 */

/**
 * Keeps a terminal's output and answers `y` to each new question in it,
 * and writes nothing while it has no answer to give. A write that fails
 * with EPIPE leaves the answer undelivered: the terminal ended before it
 * read it, as a loaded host can find. Any other input error calls `stop`
 * and fails the line.
 * @param {{ stdin: import("node:stream").Writable; stdout: import("node:stream").Readable }} child
 * @param {Seen} seen
 * @param {Readonly<{ reject: (error: unknown) => void; stop: () => void }>} settle
 */
export const answerQuestions = (child, seen, { reject, stop }) => {
  child.stdin.on("error", (error) => {
    if (at(error, ["code"]) === "EPIPE") {
      seen.undelivered = true;
      return;
    }
    stop();
    reject(error);
  });
  child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
    seen.output += chunk.toString("utf8");
    const asked = plain(seen.output).split(QUESTION).length - 1;
    if (asked <= seen.questions) return;
    child.stdin.write("y\n".repeat(asked - seen.questions));
    seen.questions = asked;
  });
};

/**
 * What a line gave once its terminal closed with `code`, or why it failed.
 * @param {string} line @param {number | null} code @param {Seen} seen
 * @returns {TerminalRun | Error}
 */
const terminalRun = (line, code, seen) => {
  const output = plain(seen.output);
  if (code !== 0)
    return new Error(`'${line}' exited with ${String(code)}:\n${output}`);
  if (seen.undelivered)
    return new Error(
      `'${line}' ended before it read the answer to its question:\n${output}`,
    );
  return { output, questions: seen.questions, ran: tracesIn(output) };
};

/**
 * Runs one line on a pseudo-terminal, answers `y` to each question it asks,
 * and gives its output, the questions and the commands the shell traced.
 * @param {string} line @param {Where} where
 * @returns {Promise<TerminalRun>}
 */
export const onTerminal = (line, { cwd, environment }) => {
  const child = spawn("script", ["-q", "-e", "-c", line, "/dev/null"], {
    cwd,
    detached: true,
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const seen = { output: "", questions: 0, undelivered: false };
  /** @type {Promise<TerminalRun>} */
  const exited = new Promise((resolve, reject) => {
    answerQuestions(child, seen, {
      reject,
      stop: () => {
        killGroup(child, "SIGKILL");
      },
    });
    child.once("error", reject);
    child.once("close", (code) => {
      child.stdin.end();
      const run = terminalRun(line, code, seen);
      if (run instanceof Error) reject(run);
      else resolve(run);
    });
  });
  return withinTime(exited, `'${line}'`, () => {
    killGroup(child, "SIGKILL");
  });
};

/**
 * Starts a line that keeps its terminal, the Node, adds it to `held` at
 * once, so every failure path stops it, and resolves with the commands the
 * shell traced once it printed its ready line.
 * @param {string} line @param {Where} where @param {ChildProcess[]} held
 * @returns {Promise<number>}
 */
const inForeground = (line, { cwd, environment }, held) => {
  const child = spawn("/bin/sh", ["-c", line], {
    cwd,
    detached: true,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  held.push(child);
  const seen = { ran: 0, stderr: "", stdout: "" };
  child.stderr.on("data", (/** @type {Buffer} */ chunk) => {
    const text = seen.stderr + chunk.toString("utf8");
    seen.ran += tracesIn(text) - tracesIn(seen.stderr);
    seen.stderr = text.slice(-4000);
  });
  /** @type {Promise<number>} */
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      seen.stdout = (seen.stdout + chunk.toString("utf8")).slice(-4000);
      if (seen.stdout.includes(READY_LINE)) resolve(seen.ran);
    });
    child.once("exit", (code) => {
      reject(
        new Error(`'${line}' exited with ${String(code)}:\n${seen.stderr}`),
      );
    });
  });
  return withinTime(ready, `'${line}' to be ready`, () => {
    killGroup(child, "SIGKILL");
  });
};

/**
 * Sends `name` to the Node `maia node start` left running, by its exact
 * PID: false once no such process exists.
 * @param {number} pid @param {NodeJS.Signals | 0} name
 */
const signalNode = (pid, name) => {
  try {
    process.kill(pid, name);
    return true;
  } catch (error) {
    if (at(error, ["code"]) === "ESRCH") return false;
    throw error;
  }
};

/**
 * Waits for the process to exit, up to the deadline.
 * @param {number} pid @param {number} deadline
 * @returns {Promise<void>}
 */
const exitOf = async (pid, deadline) => {
  if (!signalNode(pid, 0) || performance.now() >= deadline) return;
  await new Promise((resolve) => setTimeout(resolve, 100));
  await exitOf(pid, deadline);
};

/**
 * Stops a Node that `maia node start` left running, by the exact PID its
 * status named: SIGTERM, then SIGKILL when it has not exited in time.
 * @param {number} pid
 */
export const stopNode = async (pid) => {
  signalNode(pid, "SIGTERM");
  await exitOf(pid, performance.now() + EXIT_TIMEOUT_MS);
  signalNode(pid, "SIGKILL");
};

/** Stops a held command and its process group. @param {ChildProcess} child */
export const stop = async (child) => {
  if (ended(child)) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  killGroup(child, "SIGTERM");
  const timer = setTimeout(() => {
    killGroup(child, "SIGKILL");
  }, EXIT_TIMEOUT_MS);
  await exited;
  clearTimeout(timer);
};

/**
 * The command that runs the CLI with `--json`: `MAIA_BENCH_CLI` from the
 * fixture's environment, as the story verifiers read it, or this checkout's
 * build.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} arguments_
 * @returns {[string, string[]]}
 */
export const cliCommand = (fixture, arguments_) => {
  const installed = fixture.environment.MAIA_BENCH_CLI;
  return installed === undefined
    ? [process.execPath, [CLI_BIN, "--json", ...arguments_]]
    : [installed, ["--json", ...arguments_]];
};

/**
 * The CLI with `--json` and its standard output, for what the drive reads
 * beside the flow; it counts nothing.
 * @param {ReadonlyArray<string>} arguments_ @param {Fixture} fixture
 */
const cliJson = (arguments_, fixture) =>
  spawn(...cliCommand(fixture, arguments_), {
    cwd: fixture.root,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** @param {unknown} value @param {ReadonlyArray<string>} path @returns {unknown} */
export const at = (value, path) =>
  path.reduce(
    (/** @type {unknown} */ current, key) =>
      typeof current === "object" && current !== null
        ? Reflect.get(current, key)
        : undefined,
    value,
  );

/** The Node's `maia --json status` answer. @param {Fixture} fixture @returns {Promise<unknown>} */
const statusOf = async (fixture) => {
  const child = cliJson(["status"], fixture);
  const chunks = await withinTime(child.stdout.toArray(), "maia status", () =>
    child.kill("SIGKILL"),
  );
  /** @type {unknown} */
  const status = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return status;
};

/**
 * Whether this Node's host can run the Codex sandbox, by its status.
 * @param {Fixture} fixture @returns {Promise<boolean>}
 */
export const sandboxRuns = async (fixture) => {
  const status = await statusOf(fixture);
  const host = at(status, ["result", "executorHost"]);
  return !(
    at(host, ["bubblewrap"]) === "missing" ||
    at(host, ["userNamespaces"]) === "restricted"
  );
};

/** @param {unknown} record */
export const isAnswer = (record) =>
  at(record, ["type"]) === "item.completed" &&
  at(record, ["item", "kind"]) === "message" &&
  at(record, ["item", "role"]) === "assistant";

/** The stream records one JSON line of `session attach` holds. @param {string} line @returns {unknown[]} */
export const recordsOf = (line) => {
  const records = at(JSON.parse(line), ["data", "records"]);
  return Array.isArray(records) ? records : [];
};

/**
 * The first record of complete stream lines that matches.
 * @param {ReadonlyArray<string>} lines @param {(record: unknown) => boolean} matches
 */
const matchIn = (lines, matches) =>
  lines
    .filter((line) => line.trim() !== "")
    .flatMap(recordsOf)
    .find(matches);

/**
 * Reads a Session's stream as it comes: `seen` holds what each of its
 * streams printed so far, and `found` resolves with the first record of a
 * complete line that `matches`, or rejects once the stream ends first.
 * @param {ChildProcess} child @param {(record: unknown) => boolean} matches
 */
const followStream = (child, matches) => {
  const seen = { error: "", text: "" };
  child.stderr?.on("data", (/** @type {Buffer} */ chunk) => {
    seen.error += chunk.toString("utf8");
  });
  /** @type {Promise<unknown>} */
  const found = new Promise((resolve, reject) => {
    child.stdout?.on("data", (/** @type {Buffer} */ chunk) => {
      const done = seen.text.length;
      seen.text += chunk.toString("utf8");
      try {
        const start = seen.text.lastIndexOf("\n", done - 1) + 1;
        const lines = seen.text.slice(start).split("\n");
        lines.pop();
        const record = matchIn(lines, matches);
        if (record !== undefined) resolve(record);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.once("close", (code) => {
      reject(
        new Error(
          `the Session's stream ended (${String(code)}) before an answer`,
        ),
      );
    });
  });
  return { found, seen };
};

/**
 * Follows the Session's stream until its first answer item, or the first
 * record that `matches`, and resolves with that record. With `watch`, the
 * stream stops at that record, or when it ends without one, then `watch`
 * sees both streams it printed, and a throw rejects with that error.
 * @param {string} session @param {Fixture} fixture
 * @param {Readonly<{ matches?: (record: unknown) => boolean; watch?: (texts: ReadonlyArray<string>) => void }>} [options]
 */
export const firstAnswer = (session, fixture, options = {}) => {
  const { matches = isAnswer, watch } = options;
  const child = cliJson(["session", "attach", session], fixture);
  const closed = new Promise((resolve) => {
    child.once("close", resolve);
  });
  const { found, seen } = followStream(child, matches);
  /** Stops the stream, then has `watch` see both streams it printed. */
  const watched = async () => {
    child.kill("SIGTERM");
    await closed;
    watch?.([seen.text, seen.error]);
  };
  const answered = watch === undefined ? found : found.finally(watched);
  return withinTime(answered, "the first answer", () =>
    child.kill("SIGKILL"),
  ).finally(() => {
    child.kill("SIGTERM");
  });
};

/** A package spec of the install line, such as `@maiaos/cli@canary`. */
const PACKAGE_SPEC = /(?<=^|\s)(@maiaos\/[a-z-]+)@\S+/gu;

/**
 * An install line with the install's packages in place of the published
 * packages it names: a packed build's tarballs, or registry specs such as
 * `@maiaos/cli@0.1.0-canary.1`. `adaptations` notes each replacement that
 * differs; a package without a replacement throws.
 * @param {string} line @param {string[]} adaptations @param {ReadonlyMap<string, string>} packages
 */
export const withPackages = (line, adaptations, packages) =>
  line.replaceAll(PACKAGE_SPEC, (spec, /** @type {string} */ id) => {
    const replacement = packages.get(id);
    if (replacement === undefined)
      throw new Error(`'${line}': no packed build of ${id}`);
    if (replacement.startsWith(`${id}@`)) {
      if (replacement !== spec)
        adaptations.push(`${spec} ran as ${replacement}`);
    } else
      adaptations.push(`${spec} ran as this checkout's packed build of ${id}`);
    return replacement;
  });

/**
 * The Session line where it starts: `--base HEAD` as documented when the
 * host runs the Codex sandbox, otherwise `--host-authority` on the
 * checkout's test-mode Node, a substitution. An installed Node never gets
 * here without the sandbox (`sandboxBlocks`).
 * @param {string} line @param {Tally} tally
 */
const withPlacement = (line, tally) => {
  if (tally.sandbox) return line;
  tally.substitutions.push(
    "--base HEAD ran as --host-authority: this host cannot run the Codex sandbox",
  );
  return line.replace("--base HEAD", "--host-authority");
};

/**
 * What the drive runs for one documented line, or undefined for an install
 * line it does not run.
 * @param {string} line @param {Tally} tally @param {string} repository
 */
const lineToRun = (line, tally, repository) => {
  if (programOf(line) === "pnpm" && tally.install !== undefined)
    return withPackages(line, tally.adaptations, tally.install.packages);
  if (programOf(line) === "pnpm") {
    tally.adaptations.push(
      `'${line}' did not run: the Node and the CLI are this checkout's build`,
    );
    return;
  }
  const filled = placeholdersOf(line).reduce((text, name) => {
    const value = OWN.has(name) ? repository : tally.values.get(name);
    if (value === undefined)
      throw new Error(`'${line}': no earlier output gave ${name}`);
    return text.replace(name, value);
  }, line);
  if (!filled.startsWith("maia session create")) return filled;
  const codex = filled.replace("--harness claude-code", "--harness codex-cli");
  if (codex !== filled)
    tally.adaptations.push(
      "--harness claude-code ran as --harness codex-cli, the stand-in's executor",
    );
  return withPlacement(codex, tally);
};

/**
 * Starts the clock once, on the performance clock for `firstAnswerSeconds`
 * and the wall clock the Node's `recordedAt` compares with.
 * @param {Tally} tally
 */
const startClock = (tally) => {
  tally.started ??= performance.now();
  tally.began ??= Date.now();
};

/**
 * Runs `maia node start`, which returns once the Node answers ready, and
 * keeps the PID the Node's status names, so the drive stops that Node.
 * @param {Tally} tally @param {string} traced @param {Fixture} fixture
 */
const startInBackground = async (tally, traced, fixture) => {
  startClock(tally);
  const { ran } = await onTerminal(traced, {
    cwd: fixture.repository,
    environment: fixture.environment,
  });
  tally.ran += ran;
  const pid = at(await statusOf(fixture), ["result", "pid"]);
  if (typeof pid === "number") tally.nodes.push(pid);
  tally.sandbox = await sandboxRuns(fixture);
};

/**
 * Runs one documented line, traced, and adds what it showed to the tally:
 * the commands the shell ran, the questions it asked and the values a later
 * line copies.
 * @param {Tally} tally @param {import("./onboarding-flow.mjs").FlowLine} line @param {Fixture} fixture
 */
const runLine = async (tally, { commands, typed }, fixture) => {
  if (tally.install !== undefined) startClock(tally);
  const run = lineToRun(typed, tally, fixture.repository);
  if (run === undefined) {
    tally.notRun += commands.length;
    return;
  }
  const traced = `${tally.umask}set -x; ${run}`;
  if (programOf(run) === "umask") tally.umask = `${run}; `;
  const where = { cwd: fixture.repository, environment: fixture.environment };
  if (STARTS_NODE.test(run)) {
    await startInBackground(tally, traced, fixture);
    return;
  }
  if (HOLDS_TERMINAL.has(programOf(run))) {
    startClock(tally);
    tally.ran += await inForeground(traced, where, tally.held);
    tally.sandbox = await sandboxRuns(fixture);
    return;
  }
  const { output, questions, ran } = await onTerminal(traced, where);
  tally.ran += ran;
  tally.questions += questions;
  Object.entries(COPIED).forEach(([name, pattern]) => {
    const value = pattern.exec(output)?.[1];
    if (value !== undefined) tally.values.set(name, value);
  });
  tally.session = /^session:\s+(\S+)$/mu.exec(output)?.[1] ?? tally.session;
};

/**
 * Why the drive cannot start the Session of `typed`: an installed Node
 * keeps a user's default settings, which allow no host-authority Session,
 * so on a host that cannot run the Codex sandbox the host blocks the
 * story, and Maia does not fail it.
 * @param {Pick<Tally, "install" | "sandbox">} tally @param {string} typed
 * @returns {string | undefined}
 */
const sandboxBlocks = (tally, typed) =>
  !tally.sandbox &&
  tally.install !== undefined &&
  typed.startsWith("maia session create")
    ? "this host cannot run the Codex sandbox (no bubblewrap, or user namespaces restricted), and the installed Node keeps its default settings, which allow no host-authority Session"
    : undefined;

/**
 * Runs one typed line: a failure fails the story, except on an install
 * line, whose failure can be the registry's, and a Session the host keeps
 * from starting (`sandboxBlocks`), which blocks it.
 * @param {Tally} tally @param {import("./onboarding-flow.mjs").FlowLine} line @param {Fixture} fixture
 */
export const judged = async (tally, line, fixture) => {
  const blocked = sandboxBlocks(tally, line.typed);
  if (blocked !== undefined) throw new Error(blocked);
  return programOf(line.typed) === "pnpm"
    ? runLine(tally, line, fixture)
    : storyStep("a typed line", runLine(tally, line, fixture));
};

/**
 * Runs the lines in order, then waits for the first answer.
 * @param {import("./onboarding-flow.mjs").Flow} flow @param {Tally} tally @param {Fixture} fixture
 */
const runFlow = async ({ lines }, tally, fixture) => {
  await lines.reduce(
    (previous, line) => previous.then(() => judged(tally, line, fixture)),
    Promise.resolve(),
  );
  if (tally.session === "")
    throw new StoryFailure("'maia session create' printed no session");
  const answer = await storyStep(
    "the first answer",
    firstAnswer(tally.session, fixture),
  );
  tally.answeredAt = Date.parse(String(at(answer, ["recordedAt"])));
};

/** @param {boolean} headroom @param {Install} [install] @returns {Tally} */
const newTally = (headroom, install) => ({
  adaptations:
    install === undefined
      ? [
          "the Node's config.toml allows a host-authority Session; a documented run asks for none",
        ]
      : [],
  held: [],
  ...(install === undefined ? {} : { install }),
  nodes: [],
  notRun: 0,
  questions: 0,
  ran: 0,
  sandbox: true,
  session: "",
  substitutions: headroom
    ? []
    : [
        `the Node ran with ${NO_LOAD_LIMIT}, not the default 1, so host load could not refuse the Session; its memory and disk floors stayed on`,
      ],
  umask: "",
  values: new Map(),
});

/**
 * What a finished drive observed.
 * @param {Tally} tally
 * @returns {DriveResult}
 */
const resultOf = (tally) => ({
  adaptations: [...new Set(tally.adaptations)],
  firstAnswerMs: (tally.answeredAt ?? Number.NaN) - (tally.began ?? Number.NaN),
  firstAnswerSeconds:
    Math.round((performance.now() - (tally.started ?? Number.NaN)) / 10) / 100,
  kind: tally.substitutions.length === 0 ? "documented" : "substituted",
  notRun: tally.notRun,
  prompts: tally.questions,
  ran: tally.ran,
  substitutions: [...new Set(tally.substitutions)],
  terminals: 1 + tally.held.filter((child) => !ended(child)).length,
});

/**
 * Until released, an exit, SIGINT or SIGTERM kills every held process group,
 * every Node and every process `strays` names, and removes the drive's
 * folders; the guard raises a signal again when no other listener takes it.
 * @param {Pick<Tally, "held" | "nodes">} tally @param {Pick<Fixture, "bin" | "root">} fixture
 * @param {() => ReadonlyArray<number>} [strays] processes outside the held groups, read when the guard fires
 * @returns {() => void} the release
 */
export const guardExit = (tally, fixture, strays = () => []) => {
  const abandon = () => {
    tally.held.forEach((child) => {
      killGroup(child, "SIGKILL");
    });
    [...tally.nodes, ...strays()].forEach((pid) => {
      signalNode(pid, "SIGKILL");
    });
    [fixture.root, fixture.bin].forEach((path) => {
      rmSync(path, { force: true, recursive: true });
    });
  };
  /** @param {NodeJS.Signals} signal */
  const onSignal = (signal) => {
    process.off("exit", abandon);
    SIGNALS.forEach((name) => process.off(name, onSignal));
    abandon();
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  process.once("exit", abandon);
  SIGNALS.forEach((name) => process.on(name, onSignal));
  return () => {
    process.off("exit", abandon);
    SIGNALS.forEach((name) => process.off(name, onSignal));
  };
};

/** Stops what the drive holds and removes its folders. @param {Tally} tally @param {Fixture} fixture */
const cleanUp = async (tally, fixture) => {
  try {
    await Promise.all([...tally.held.map(stop), ...tally.nodes.map(stopNode)]);
  } finally {
    await removeFolders(fixture.root, fixture.bin);
  }
};

/**
 * One drive of the documented flow on a fresh root.
 * @param {DriveOptions} [options] the quick start is the committed one by default, and the headroom check on
 * @returns {Promise<DriveResult>}
 */
export const driveFlow = async ({
  headroom = true,
  install,
  markdown,
  verify,
} = {}) => {
  const flow = parseFlow(
    markdown ?? (await readFile(join(REPOSITORY_ROOT, FLOW_DOCUMENT), "utf8")),
  );
  const fixture = await makeFixture(headroom, install);
  const tally = newTally(headroom, install);
  const release = guardExit(tally, fixture);
  try {
    await runFlow(flow, tally, fixture);
    const result = resultOf(tally);
    await verify?.(fixture);
    return result;
  } finally {
    release();
    await cleanUp(tally, fixture);
  }
};

/**
 * Files the agent package ships beside its build: the Node's build embeds
 * the digest of the whole package, so a Node built before a change to one
 * of them refuses that agent.
 */
const PACKAGE_FILES = [
  "packages/agent/README.md",
  "packages/agent/package.json",
];

/** The newest modification time of a build's sources, tests aside. */
const newestSource = () =>
  Math.max(
    ...PACKAGE_FILES.map(
      (file) => statSync(join(REPOSITORY_ROOT, file)).mtimeMs,
    ),
    newestTree(),
  );

/** The newest modification time of the source trees, tests aside. */
const newestTree = () =>
  SOURCE_TREES.flatMap((tree) =>
    readdirSync(join(REPOSITORY_ROOT, tree), {
      recursive: true,
      withFileTypes: true,
    }),
  )
    .filter((entry) => entry.isFile() && !entry.name.includes(".test."))
    .reduce(
      (newest, entry) =>
        Math.max(newest, statSync(join(entry.parentPath, entry.name)).mtimeMs),
      0,
    );

const BUILD = 'pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build';

/**
 * Why this machine cannot drive the flow, or undefined when it can. With
 * `build` false the run drives installed packages and needs no build.
 * @param {boolean} [build]
 */
export const cannotDrive = (build = true) => {
  if (process.platform !== "linux")
    return "the drive types answers through util-linux script(1), which Linux has and macOS lacks";
  const script = spawnSync("script", ["--version"], { encoding: "utf8" });
  if (!(script.stdout ?? "").includes("util-linux"))
    return "no util-linux script(1) on PATH to run the commands on a terminal";
  if (!build) return;
  const missing = [NODE_BIN, CLI_BIN].filter((path) => !existsSync(path));
  if (missing.length > 0)
    return `no build at ${missing.join(", ")}; run ${BUILD}`;
  const stale = [NODE_BIN, CLI_BIN].filter(
    (path) => statSync(path).mtimeMs < newestSource(),
  );
  return stale.length === 0
    ? undefined
    : `the build is older than its sources (${stale.join(", ")}), so the drive would run an old build; run ${BUILD}`;
};

/** Nearest-rank percentile. @param {ReadonlyArray<number>} samples @param {number} rank */
export const percentile = (samples, rank) =>
  [...samples].sort((left, right) => left - right)[
    Math.ceil((rank / 100) * samples.length) - 1
  ] ?? Number.NaN;

/**
 * One kind's p50 and p95 and how its p95 compares with the committed
 * baseline of the same kind. A trend, never a failure: wall time does not
 * gate (docs/contributing/benchmarks.mdx).
 * @param {ReadonlyArray<DriveResult>} results @param {RunKind} kind
 * @param {import("./onboarding-flow.mjs").FirstAnswer} baseline
 */
const summaryOf = (results, kind, baseline) => {
  const samples = results
    .filter((result) => result.kind === kind)
    .map(({ firstAnswerSeconds }) => firstAnswerSeconds);
  if (samples.length === 0) return;
  const p95 = percentile(samples, 95);
  const base =
    kind === "documented"
      ? baseline.documentedP95Seconds
      : baseline.substitutedP95Seconds;
  return {
    p50: percentile(samples, 50),
    p95,
    samples,
    trend: trendOf(p95, base ?? undefined, baseline),
  };
};

/**
 * @param {number} p95 @param {number | undefined} base
 * @param {import("./onboarding-flow.mjs").FirstAnswer} baseline
 */
const trendOf = (p95, base, { cpus, marginPercent }) => {
  if (base === undefined) return "no baseline of this kind";
  if (availableParallelism() !== cpus)
    return `not compared: the baseline ran on ${String(cpus)} CPUs, this run on ${String(availableParallelism())}`;
  const within = p95 <= base * (1 + marginPercent / 100);
  return `${within ? "within" : "over"} ${String(base)} s + ${String(marginPercent)}%`;
};

/** Drives the flow `--runs` times in a row and prints each result and, per kind, the p50 and p95. */
const main = async () => {
  const index = process.argv.indexOf("--runs");
  const runs = index === -1 ? 1 : Number(process.argv[index + 1]);
  if (!Number.isInteger(runs) || runs < 1)
    throw new Error("--runs takes a whole number, 1 or more");
  const reason = cannotDrive();
  if (reason !== undefined) throw new Error(reason);
  const { firstAnswer: baseline } =
    /** @type {import("./onboarding-flow.mjs").Budget} */ (
      JSON.parse(await readFile(join(REPOSITORY_ROOT, BUDGET_FILE), "utf8"))
    );
  /** @type {DriveResult[]} */
  const results = await Array.from({ length: runs }).reduce(
    (/** @type {Promise<DriveResult[]>} */ previous) =>
      previous.then(async (done) => [...done, await driveFlow()]),
    Promise.resolve([]),
  );
  const firstAnswerSeconds = {
    documented: summaryOf(results, "documented", baseline),
    substituted: summaryOf(results, "substituted", baseline),
  };
  process.stdout.write(
    `${JSON.stringify({ cpus: availableParallelism(), firstAnswerSeconds, results }, undefined, 2)}\n`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
