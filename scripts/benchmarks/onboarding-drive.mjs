import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { CODEX_DRIVER_SOURCE } from "../../apps/web/e2e/codex-driver.ts";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  COPIED,
  FLOW_DOCUMENT,
  HOLDS_TERMINAL,
  OWN,
  parseFlow,
  placeholdersOf,
  programOf,
} from "./onboarding-flow.mjs";

/**
 * Drives the quick start's flow (`onboarding-flow.mjs`) against the built
 * Node and CLI, as a person at a terminal does, and times it from the Node's
 * start to the first answer on the Session's stream. The Node runs in test
 * mode on a fresh root: HOME, MAIA_HOME, XDG_STATE_HOME, XDG_RUNTIME_DIR and
 * TMPDIR all sit under one temporary folder, and the Codex it finds on its
 * PATH is the stand-in of `apps/web/e2e/codex-driver.ts`.
 *
 * Each command runs on a pseudo-terminal from util-linux `script(1)`, the
 * flavor that passes typed input, so the CLI asks its questions as it asks a
 * person; the drive answers `y` to each and counts them. What the drive
 * changes, listed in `substitutions`:
 *
 * - the `pnpm` install lines do not run: the Node and the CLI are this
 *   checkout's build, behind `maia` and `maia-node` programs on the PATH;
 * - `--harness claude-code` becomes `codex-cli`, the stand-in's executor;
 * - on a host that cannot run the Codex sandbox (no bubblewrap, or user
 *   namespaces restricted), `--base HEAD` becomes `--host-authority`, which
 *   runs no sandbox, so the flow still reaches an answer. The Node's
 *   `config.toml` allows host-authority Sessions for that case;
 * - the same `config.toml` turns the Node's CPU headroom check off, as the
 *   web end-to-end Node does, so a busy test host cannot refuse the Session.
 *
 *   node scripts/benchmarks/onboarding-drive.mjs [--runs <n>]
 *
 * Build first: `pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`.
 *
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {Readonly<{ firstAnswerSeconds: number; prompts: number; substitutions: ReadonlyArray<string>; terminals: number }>} DriveResult what the drive observed; commands and copied values come from the document alone
 * @typedef {Readonly<{ bin: string; environment: NodeJS.ProcessEnv; repository: string; root: string }>} Fixture
 * @typedef {Readonly<{ cwd: string; environment: NodeJS.ProcessEnv }>} Where
 * @typedef {{ held: ChildProcess[]; questions: number; sandbox: boolean; session: string; started?: number; substitutions: string[]; values: Map<string, string> }} Tally
 */

export const REPOSITORY_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const NODE_BIN = join(
  REPOSITORY_ROOT,
  "services/node/dist/bin/maia-node.mjs",
);
export const CLI_BIN = join(REPOSITORY_ROOT, "apps/cli/dist/bin/maia.mjs");

const READY_LINE = '"maia.node-api.ready"';
const STEP_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 15_000;
const STUB_VERSION = "0.153.4";
const QUESTION = "[y/N] ";

/** @param {string} text */
const plain = (text) => stripVTControlCharacters(text).replaceAll("\r", "");

/** @param {string} script */
const shimOf = (script) =>
  `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`;

/**
 * The Node's environment: everything it and the CLI write sits under the
 * root, and its PATH finds the stand-in Codex first.
 * @param {string} root @param {string} bin @param {string} source the stand-in, as written
 * @returns {NodeJS.ProcessEnv}
 */
const environmentOf = (root, bin, source) => ({
  ["HOME"]: root,
  ["LANG"]: "C.UTF-8",
  ["MAIA_CLI_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_HOME"]: join(root, "maia-home"),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE"]: join(root, "bin", "codex"),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256"]: createHash("sha256")
    .update(source)
    .digest("hex"),
  ["MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION"]: STUB_VERSION,
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION"]: "1",
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_TEST_MODE"]: "1",
  ["NODE_ENV"]: "test",
  ["PATH"]: [
    join(root, "bin"),
    bin,
    dirname(process.execPath),
    "/usr/bin",
    "/bin",
  ].join(":"),
  ["SHELL"]: "/bin/sh",
  ["TERM"]: "xterm-256color",
  ["TMPDIR"]: root,
  ["USER"]: process.env.USER ?? "maia",
  ["XDG_RUNTIME_DIR"]: join(root, "run"),
  ["XDG_STATE_HOME"]: join(root, "state"),
});

/**
 * Writes the root: the stand-in Codex inside it (the Node takes a test
 * executable there and nowhere else, its owner's alone), the `maia` and
 * `maia-node` programs outside it, where a Session cannot write, and a
 * repository with one commit.
 * @param {string} root @param {string} bin
 */
const writeFixture = async (root, bin) => {
  await Promise.all(
    ["bin", "maia-home", "repository", "run", "state"].map((name) =>
      mkdir(join(root, name), { mode: 0o700 }),
    ),
  );
  const source = `#!${process.execPath}\n${CODEX_DRIVER_SOURCE}`;
  await writeFile(join(root, "bin", "codex"), source, { mode: 0o700 });
  await writeFile(join(bin, "maia"), shimOf(CLI_BIN), { mode: 0o700 });
  await writeFile(join(bin, "maia-node"), shimOf(NODE_BIN), { mode: 0o700 });
  await writeFile(
    join(root, "maia-home", "config.toml"),
    '[node]\nheadroom_enabled = false\nhost_authority = "enabled"\n',
  );
  initializeFixtureRepository(join(root, "repository"));
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--allow-empty", "-m", "Start"],
    cwd: join(root, "repository"),
  });
  return source;
};

/** @param {ReadonlyArray<string>} folders */
const removeFolders = (...folders) =>
  Promise.all(
    folders.map((path) => rm(path, { force: true, recursive: true })),
  );

/** @returns {Promise<Fixture>} */
const makeFixture = async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-onboarding-")),
  );
  const bin = await realpath(
    await mkdtemp(join(tmpdir(), "maia-onboarding-bin-")),
  );
  const source = await writeFixture(root, bin).catch(
    async (/** @type {unknown} */ error) => {
      await removeFolders(root, bin);
      throw error;
    },
  );
  return {
    bin,
    environment: environmentOf(root, bin, source),
    repository: join(root, "repository"),
    root,
  };
};

/**
 * Rejects with `what` when `promise` has not settled in time.
 * @template T
 * @param {Promise<T>} promise @param {string} what @param {() => void} onTimeout
 * @returns {Promise<T>}
 */
const withinTime = (promise, what, onTimeout) => {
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

/**
 * Runs one command line on a pseudo-terminal, answers `y` to each question
 * it asks, and gives its output and the number of questions.
 * @param {string} line @param {Where} where
 * @returns {Promise<{ output: string; questions: number }>}
 */
const onTerminal = (line, { cwd, environment }) => {
  const child = spawn("script", ["-q", "-e", "-c", line, "/dev/null"], {
    cwd,
    env: environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const seen = { output: "", questions: 0 };
  child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
    seen.output += chunk.toString("utf8");
    const asked = plain(seen.output).split(QUESTION).length - 1;
    child.stdin.write("y\n".repeat(Math.max(0, asked - seen.questions)));
    seen.questions = Math.max(asked, seen.questions);
  });
  /** @type {Promise<{ output: string; questions: number }>} */
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      child.stdin.end();
      const output = plain(seen.output);
      if (code === 0) resolve({ output, questions: seen.questions });
      else
        reject(new Error(`'${line}' exited with ${String(code)}:\n${output}`));
    });
  });
  return withinTime(exited, `'${line}'`, () => child.kill("SIGKILL"));
};

/** Whether a child has ended, by an exit code or a signal. @param {ChildProcess} child */
const ended = (child) => child.exitCode !== null || child.signalCode !== null;

/**
 * Signals a held command's whole process group; a group already gone is
 * nothing to stop.
 * @param {ChildProcess} child @param {NodeJS.Signals} signal
 */
const killGroup = (child, signal) => {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (at(error, ["code"]) !== "ESRCH") throw error;
  }
};

/**
 * Starts a command that keeps its terminal, the Node, adds it to `held` at
 * once, so every failure path stops it, and resolves once it printed its
 * ready line.
 * @param {string} line @param {Where} where @param {ChildProcess[]} held
 * @returns {Promise<ChildProcess>}
 */
const inForeground = (line, { cwd, environment }, held) => {
  const child = spawn("/bin/sh", ["-c", `exec ${line}`], {
    cwd,
    detached: true,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  held.push(child);
  const seen = { stderr: "", stdout: "" };
  child.stderr.on("data", (/** @type {Buffer} */ chunk) => {
    seen.stderr = (seen.stderr + chunk.toString("utf8")).slice(-4000);
  });
  /** @type {Promise<ChildProcess>} */
  const ready = new Promise((resolve, reject) => {
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      seen.stdout = (seen.stdout + chunk.toString("utf8")).slice(-4000);
      if (seen.stdout.includes(READY_LINE)) resolve(child);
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

/** Stops a held command and its process group. @param {ChildProcess} child */
const stop = async (child) => {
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
 * The CLI with `--json` and its standard output, for what the drive reads
 * beside the flow; it counts nothing.
 * @param {ReadonlyArray<string>} arguments_ @param {Fixture} fixture
 */
const cliJson = (arguments_, fixture) =>
  spawn(process.execPath, [CLI_BIN, "--json", ...arguments_], {
    cwd: fixture.root,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** @param {unknown} value @param {ReadonlyArray<string>} path @returns {unknown} */
const at = (value, path) =>
  path.reduce(
    (/** @type {unknown} */ current, key) =>
      typeof current === "object" && current !== null
        ? Reflect.get(current, key)
        : undefined,
    value,
  );

/**
 * Whether this Node's host can run the Codex sandbox, by its status.
 * @param {Fixture} fixture @returns {Promise<boolean>}
 */
const sandboxRuns = async (fixture) => {
  const child = cliJson(["status"], fixture);
  const chunks = await withinTime(child.stdout.toArray(), "maia status", () =>
    child.kill("SIGKILL"),
  );
  const status = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const host = at(status, ["result", "executorHost"]);
  return !(
    at(host, ["bubblewrap"]) === "missing" ||
    at(host, ["userNamespaces"]) === "restricted"
  );
};

/** @param {unknown} record */
const isAnswer = (record) =>
  at(record, ["type"]) === "item.completed" &&
  at(record, ["item", "kind"]) === "message" &&
  at(record, ["item", "role"]) === "assistant";

/** The stream records one JSON line of `session attach` holds. @param {string} line @returns {unknown[]} */
const recordsOf = (line) => {
  const records = at(JSON.parse(line), ["data", "records"]);
  return Array.isArray(records) ? records : [];
};

/**
 * Follows the Session's stream until its first answer item.
 * @param {string} session @param {Fixture} fixture
 */
const firstAnswer = (session, fixture) => {
  const child = cliJson(["session", "attach", session], fixture);
  const buffer = { text: "" };
  /** @type {Promise<true>} */
  const answered = new Promise((resolve, reject) => {
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      const lines = (buffer.text + chunk.toString("utf8")).split("\n");
      buffer.text = lines.pop() ?? "";
      try {
        const records = lines
          .filter((line) => line.trim() !== "")
          .flatMap(recordsOf);
        if (records.some(isAnswer)) resolve(true);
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
  return withinTime(answered, "the first answer", () =>
    child.kill("SIGKILL"),
  ).finally(() => {
    child.kill("SIGTERM");
  });
};

/**
 * What the drive runs for one documented line, or undefined for an install
 * line it does not run.
 * @param {string} line @param {Tally} tally @param {string} repository
 */
const lineToRun = (line, tally, repository) => {
  if (programOf(line) === "pnpm") {
    tally.substitutions.push(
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
    tally.substitutions.push(
      "--harness claude-code ran as --harness codex-cli, the stand-in's executor",
    );
  if (tally.sandbox) return codex;
  tally.substitutions.push(
    "--base HEAD ran as --host-authority: this host cannot run the Codex sandbox",
  );
  return codex.replace("--base HEAD", "--host-authority");
};

/**
 * Runs one documented line and adds what it showed to the tally: the
 * questions it asked and the values a later line copies.
 * @param {Tally} tally @param {string} line @param {Fixture} fixture
 */
const runLine = async (tally, line, fixture) => {
  const run = lineToRun(line, tally, fixture.repository);
  if (run === undefined || programOf(run) === "cd") return;
  const where = { cwd: fixture.repository, environment: fixture.environment };
  if (HOLDS_TERMINAL.has(programOf(run))) {
    tally.started ??= performance.now();
    await inForeground(run, where, tally.held);
    tally.sandbox = await sandboxRuns(fixture);
    return;
  }
  const { output, questions } = await onTerminal(run, where);
  tally.questions += questions;
  Object.entries(COPIED).forEach(([name, pattern]) => {
    const value = pattern.exec(output)?.[1];
    if (value !== undefined) tally.values.set(name, value);
  });
  tally.session = /^session:\s+(\S+)$/mu.exec(output)?.[1] ?? tally.session;
};

/**
 * Runs the lines in order, then waits for the first answer.
 * @param {ReadonlyArray<string>} lines @param {Tally} tally @param {Fixture} fixture
 */
const runFlow = async (lines, tally, fixture) => {
  await lines.reduce(
    (previous, line) => previous.then(() => runLine(tally, line, fixture)),
    Promise.resolve(),
  );
  if (tally.session === "")
    throw new Error("'maia session create' printed no session");
  await firstAnswer(tally.session, fixture);
};

/** @returns {Tally} */
const newTally = () => ({
  held: [],
  questions: 0,
  sandbox: true,
  session: "",
  substitutions: [],
  values: new Map(),
});

/**
 * What a finished drive observed: the questions the CLI asked, the
 * terminals still held, and the seconds from the Node's start.
 * @param {Tally} tally
 * @returns {DriveResult}
 */
const resultOf = (tally) => ({
  firstAnswerSeconds:
    Math.round((performance.now() - (tally.started ?? Number.NaN)) / 10) / 100,
  prompts: tally.questions,
  substitutions: [...new Set(tally.substitutions)],
  terminals: 1 + tally.held.filter((child) => !ended(child)).length,
});

/** Stops what the drive holds and removes its folders. @param {Tally} tally @param {Fixture} fixture */
const cleanUp = async (tally, fixture) => {
  try {
    await Promise.all(tally.held.map(stop));
  } finally {
    await removeFolders(fixture.root, fixture.bin);
  }
};

/**
 * One drive of the documented flow on a fresh root.
 * @param {string} [markdown] the quick start; the committed one by default
 * @returns {Promise<DriveResult>}
 */
export const driveFlow = async (markdown) => {
  const flow = parseFlow(
    markdown ?? (await readFile(join(REPOSITORY_ROOT, FLOW_DOCUMENT), "utf8")),
  );
  const fixture = await makeFixture();
  const tally = newTally();
  const killHeld = () => {
    tally.held.forEach((child) => {
      killGroup(child, "SIGKILL");
    });
  };
  process.once("exit", killHeld);
  try {
    await runFlow(
      flow.commands.map(({ line }) => line),
      tally,
      fixture,
    );
    return resultOf(tally);
  } finally {
    process.off("exit", killHeld);
    await cleanUp(tally, fixture);
  }
};

/** Why this machine cannot drive the flow, or undefined when it can. */
export const cannotDrive = () => {
  if (process.platform !== "linux")
    return "the drive types answers through util-linux script(1), which Linux has and macOS lacks";
  const script = spawnSync("script", ["--version"], { encoding: "utf8" });
  if (!(script.stdout ?? "").includes("util-linux"))
    return "no util-linux script(1) on PATH to run the commands on a terminal";
  const missing = [NODE_BIN, CLI_BIN].filter((path) => !existsSync(path));
  return missing.length === 0
    ? undefined
    : `no build at ${missing.join(", ")}; run pnpm --filter "@maiaos/node..." --filter "@maiaos/cli..." build`;
};

/** Nearest-rank percentile. @param {ReadonlyArray<number>} samples @param {number} rank */
const percentile = (samples, rank) =>
  [...samples].sort((left, right) => left - right)[
    Math.ceil((rank / 100) * samples.length) - 1
  ] ?? Number.NaN;

/** Drives the flow `--runs` times in a row and prints each result and the p50 and p95. */
const main = async () => {
  const index = process.argv.indexOf("--runs");
  const runs = index === -1 ? 1 : Number(process.argv[index + 1]);
  if (!Number.isInteger(runs) || runs < 1)
    throw new Error("--runs takes a whole number, 1 or more");
  const reason = cannotDrive();
  if (reason !== undefined) throw new Error(reason);
  /** @type {DriveResult[]} */
  const results = await Array.from({ length: runs }).reduce(
    (/** @type {Promise<DriveResult[]>} */ previous) =>
      previous.then(async (done) => [...done, await driveFlow()]),
    Promise.resolve([]),
  );
  const samples = results.map(({ firstAnswerSeconds }) => firstAnswerSeconds);
  const firstAnswerSeconds = {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    samples,
  };
  process.stdout.write(
    `${JSON.stringify({ firstAnswerSeconds, results }, undefined, 2)}\n`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
