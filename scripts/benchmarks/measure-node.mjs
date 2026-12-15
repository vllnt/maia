import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";

import {
  at,
  CLI_BIN,
  killGroup,
  makeFixture,
  NODE_BIN,
  READY_LINE,
  recordsOf,
  removeFolders,
  sandboxRuns,
} from "./onboarding-drive.mjs";

/**
 * The Node side of `measure.mjs`: start a throwaway Node, drive it through
 * the CLI with `--json`, read the Node's own times off a Session's stream,
 * and stop what the run started, by its own PIDs.
 *
 * @typedef {import("./onboarding-drive.mjs").Fixture} Fixture
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {Readonly<{ child: ChildProcess; spawnedAt: number }>} RunningNode
 * @typedef {Readonly<{ fixture: Fixture; node: RunningNode; notes: string[]; placement: ReadonlyArray<string>; project: string }>} Ready a set-up Node and where its Sessions run
 */

const STEP_TIMEOUT_MS = 120_000;

export const ACTIVE_CAP =
  "the Node may run 64 active Sessions, not the default 8";
export const HEADROOM_OFF =
  "the Node's CPU headroom check is off, so a busy host cannot refuse a Session; busyHost and load1 say how busy the host was";
export const CAPACITY =
  "the stand-in account may run 64 Sessions, not the default 2, so earlier Sessions stay open";

/** @param {unknown} error */
export const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

/**
 * Rejects with `what` when `promise` has not settled in `milliseconds`.
 * @template T @param {Promise<T>} promise @param {string} what @param {number} [milliseconds]
 * @returns {Promise<T>}
 */
export const within = (promise, what, milliseconds = STEP_TIMEOUT_MS) => {
  /** @type {{ id?: NodeJS.Timeout }} */
  const timer = {};
  /** @type {Promise<never>} */
  const deadline = new Promise((_resolve, reject) => {
    timer.id = setTimeout(() => {
      reject(new Error(`${what} took longer than ${String(milliseconds)} ms`));
    }, milliseconds);
  });
  return Promise.race([promise, deadline]).finally(() => {
    clearTimeout(timer.id);
  });
};

/** A string at `path`, or a failure naming the path. @param {unknown} value @param {ReadonlyArray<string>} path */
export const textAt = (value, path) => {
  const found = at(value, path);
  if (typeof found !== "string" || found === "")
    throw new Error(
      `no ${path.join(".")} in ${JSON.stringify(value).slice(0, 300)}`,
    );
  return found;
};

/**
 * The `result` of one CLI body: the inner `result` when the CLI nests one.
 * A non-zero exit, a refusal or text that is not JSON throws the CLI's
 * message.
 * @param {string} name @param {number | null} code @param {string} text
 * @returns {Record<string, unknown>}
 */
export const resultOf = (name, code, text) => {
  /** @type {unknown} */
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(
      `${name} exited ${String(code)} without JSON: ${text.slice(0, 400)}`,
    );
  }
  const outer = at(body, ["result"]);
  const result = at(outer, ["result"]) ?? outer;
  if (
    code !== 0 ||
    at(body, ["ok"]) !== true ||
    typeof result !== "object" ||
    result === null
  )
    throw new Error(
      `${name} exited ${String(code)}: ${String(at(body, ["error", "message"]) ?? text.slice(0, 400))}`,
    );
  return /** @type {Record<string, unknown>} */ (result);
};

/**
 * The command that runs the CLI under test: `MAIA_BENCH_CLI` from the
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
 * `maia --json <arguments>` against a fixture's Node. The CLI prints its
 * body on standard output, or on standard error when it has none there.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Record<string, unknown>>}
 */
export const cli = (fixture, arguments_, input) => {
  const name = `maia ${arguments_.join(" ")}`;
  const child = spawn(...cliCommand(fixture, arguments_), {
    cwd: fixture.repository,
    env: fixture.environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(input ?? "");
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  /** @type {Promise<Record<string, unknown>>} */
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          const text = Buffer.concat(out).toString("utf8");
          resolve(
            resultOf(
              name,
              code,
              text.trim() === "" ? Buffer.concat(error).toString("utf8") : text,
            ),
          );
        })
        .catch(reject);
    });
  });
  return within(done, name).finally(() => {
    if (child.exitCode === null) child.kill("SIGKILL");
  });
};

/**
 * Resolves once a starting Node prints its ready line; an exit first
 * rejects with the end of its standard error.
 * @param {ChildProcess} child @param {number} spawnedAt
 * @returns {Promise<RunningNode>}
 */
const readyOf = (child, spawnedAt) => {
  const seen = { stderr: "", stdout: "" };
  child.stderr?.on("data", (/** @type {Buffer} */ chunk) => {
    seen.stderr = (seen.stderr + chunk.toString("utf8")).slice(-4000);
  });
  return new Promise((resolve, reject) => {
    child.stdout?.on("data", (/** @type {Buffer} */ chunk) => {
      seen.stdout = (seen.stdout + chunk.toString("utf8")).slice(-4000);
      if (seen.stdout.includes(READY_LINE)) resolve({ child, spawnedAt });
    });
    child.once("exit", (code) => {
      reject(
        new Error(
          `the Node exited ${String(code)} before it was ready:\n${seen.stderr}`,
        ),
      );
    });
  });
};

/**
 * Starts a Node in its own process group and resolves once it printed its
 * ready line. `spawnedAt` holds the wall-clock time of the spawn.
 * `command` runs the Node: this checkout's build by default.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} [command]
 * @returns {Promise<RunningNode>}
 */
export const startNode = (fixture, command = [process.execPath, NODE_BIN]) => {
  const spawnedAt = Date.now();
  const [program = "", ...arguments_] = command;
  const child = spawn(program, [...arguments_, "--desktop"], {
    cwd: fixture.root,
    detached: true,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return within(readyOf(child, spawnedAt), "the Node to be ready").catch(
    (/** @type {unknown} */ error) => {
      killGroup(child, "SIGKILL");
      throw error;
    },
  );
};

/**
 * Stops a Node this run started: SIGTERM to its group with SIGKILL after
 * 15 s, or SIGKILL at once.
 * @param {RunningNode} node @param {"SIGKILL" | "SIGTERM"} signal
 */
export const stopNode = async ({ child }, signal) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  killGroup(child, signal);
  const timer = setTimeout(() => {
    killGroup(child, "SIGKILL");
  }, 15_000);
  await exited;
  clearTimeout(timer);
};

/** The numeric entries of a /proc folder. @param {string} proc */
const pidsOf = (proc) =>
  readdirSync(proc).filter((name) => /^\d+$/u.test(name));

/** A /proc file, or undefined once the process has ended. @param {string} proc @param {string} pid @param {string} file */
const procFile = (proc, pid, file) => {
  try {
    return readFileSync(join(proc, pid, file), "utf8");
  } catch {
    return;
  }
};

/**
 * The processes still running whose command line names the fixture's root:
 * a Session's worker can leave the Node's process group. The root comes from
 * a fresh temporary folder, so they belong to this run.
 * @param {string} root @param {string} [proc]
 * @returns {number[]}
 */
export const strayProcesses = (root, proc = "/proc") =>
  pidsOf(proc)
    .filter((pid) => Number(pid) !== process.pid)
    .filter((pid) => procFile(proc, pid, "cmdline")?.includes(root) === true)
    .map(Number);

/**
 * The PIDs of a process and every descendant, from the parent IDs in
 * `/proc/<pid>/stat`.
 * @param {number} pid @param {string} [proc]
 * @returns {number[]}
 */
export const processTree = (pid, proc = "/proc") => {
  /** @type {Map<number, number[]>} */
  const children = new Map();
  pidsOf(proc).forEach((name) => {
    const stat = procFile(proc, name, "stat");
    if (stat === undefined) return;
    const parent = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
    children.set(parent, [...(children.get(parent) ?? []), Number(name)]);
  });
  /** @param {number} id @returns {number[]} */
  const walk = (id) => [id, ...(children.get(id) ?? []).flatMap(walk)];
  return walk(pid);
};

/** Stops the Node and anything left from it, then removes the fixture. @param {Fixture} fixture @param {RunningNode | undefined} node */
export const tearDown = async (fixture, node) => {
  try {
    if (node !== undefined) await stopNode(node, "SIGTERM");
  } finally {
    strayProcesses(fixture.root).forEach((pid) => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // The process has ended.
      }
    });
    await removeFolders(fixture.root, fixture.bin);
  }
};

/**
 * `maia setup --yes` in the fixture's repository registers it as a Project
 * and grants it the agent's account; each account then may run 64 Sessions,
 * so earlier Sessions can stay open. Resolves with the Project's ID.
 * @param {Fixture} fixture
 */
export const setUp = async (fixture) => {
  const setup = await cli(fixture, ["setup", "--yes"]);
  const connections = at(await cli(fixture, ["connection", "list"]), ["items"]);
  await Promise.all(
    (Array.isArray(connections) ? connections : []).map((connection) =>
      cli(fixture, [
        "connection",
        "capacity",
        "set",
        textAt(connection, ["connectionId"]),
        "--max-sessions",
        "64",
        "--expected-revision",
        String(at(connection, ["revision"])),
      ]),
    ),
  );
  return textAt(setup, ["project", "projectId"]);
};

/** The text of a message item, from its text or its text parts. @param {unknown} record */
export const itemText = (record) => {
  const textValue = at(record, ["item", "text"]);
  if (typeof textValue === "string") return textValue;
  const content = at(record, ["item", "content"]);
  return Array.isArray(content)
    ? content
        .map((part) => at(part, ["text"]))
        .filter((part) => typeof part === "string")
        .join("")
    : "";
};

/**
 * A matcher of the first assistant record, of one turn when named, whose
 * text passes `text`.
 * @param {string} [turn] @param {(text: string) => boolean} [text]
 */
export const answerOf =
  (turn, text = () => true) =>
  (/** @type {unknown} */ record) =>
    at(record, ["item", "kind"]) === "message" &&
    at(record, ["item", "role"]) === "assistant" &&
    (turn === undefined || at(record, ["turnId"]) === turn) &&
    text(itemText(record));

/** The `recordedAt` of the first record a stream chunk holds that matches. @param {string} lines @param {(record: unknown) => boolean} matches */
const matchedTime = (lines, matches) => {
  const record = lines
    .split("\n")
    .filter((line) => line.trim() !== "")
    .flatMap(recordsOf)
    .find(matches);
  if (record === undefined) return;
  const time = Date.parse(String(at(record, ["recordedAt"])));
  if (Number.isNaN(time)) throw new Error("a stream record without recordedAt");
  return time;
};

/**
 * Resolves with the `recordedAt` of the first matching record a stream
 * prints; an end of the stream first rejects.
 * @param {ChildProcess} child @param {string} session @param {(record: unknown) => boolean} matches
 * @returns {Promise<number>}
 */
const firstMatch = (child, session, matches) => {
  const buffer = { text: "" };
  return new Promise((resolve, reject) => {
    child.stdout?.on("data", (/** @type {Buffer} */ chunk) => {
      const lines = buffer.text + chunk.toString("utf8");
      const end = lines.lastIndexOf("\n") + 1;
      buffer.text = lines.slice(end);
      try {
        const time = matchedTime(lines.slice(0, end), matches);
        if (time !== undefined) resolve(time);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    child.once("close", (code) => {
      reject(
        new Error(
          `the stream of ${session} ended (${String(code)}) before the record`,
        ),
      );
    });
  });
};

/**
 * Follows a Session's stream (`maia --json session attach`) until a record
 * matches, and resolves with the Node's own `recordedAt` of that record, so
 * the time the reader takes to see the record does not count.
 * @param {Fixture} fixture @param {string} session @param {(record: unknown) => boolean} matches
 * @returns {Promise<number>}
 */
export const recordTime = (fixture, session, matches) => {
  const child = spawn(...cliCommand(fixture, ["session", "attach", session]), {
    cwd: fixture.repository,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return within(
    firstMatch(child, session, matches),
    `a record on ${session}`,
  ).finally(() => {
    child.kill("SIGTERM");
  });
};

/**
 * A Session's failure, `<code>: <message>`, or undefined while it has none.
 * @param {Fixture} fixture @param {string} session
 */
export const sessionFailure = async (fixture, session) => {
  const shown = await cli(fixture, ["session", "show", session]);
  const failure = at(shown, ["session", "failure"]);
  return failure === undefined || failure === null
    ? undefined
    : `${String(at(failure, ["code"]))}: ${String(at(failure, ["message"]))}`;
};

/**
 * Stops a Session at its current revision, so the next run starts with no
 * Session running.
 * @param {Fixture} fixture @param {string} session
 */
export const stopSession = async (fixture, session) => {
  const shown = await cli(fixture, ["session", "show", session]);
  const revision = String(at(shown, ["session", "revision"]));
  await cli(fixture, [
    "session",
    "stop",
    session,
    "--expected-revision",
    revision,
  ]);
};

/**
 * A Session with a first message, through the stand-in's executor; resolves
 * with its ID and first turn.
 * @param {Ready} ready @param {string} text @param {string} [harness]
 */
export const createSession = async (
  { fixture, placement, project },
  text,
  harness = "codex-cli",
) => {
  const created = await cli(fixture, [
    "session",
    "create",
    "--project",
    project,
    ...placement,
    "--harness",
    harness,
    "--text",
    text,
  ]);
  return {
    session: textAt(created, ["items", "0", "sessionId"]),
    turn: textAt(created, ["items", "0", "turnId"]),
  };
};

/**
 * Sends a message and resolves with its turn; `now` makes it reach the
 * running turn.
 * @param {Fixture} fixture @param {string} session @param {Readonly<{ now?: boolean; text: string }>} message
 */
export const sendTurn = async (fixture, session, { now = false, text }) =>
  textAt(
    await cli(
      fixture,
      [
        "session",
        "turn",
        "send",
        "--session",
        session,
        "--prompt-stdin",
        ...(now ? ["--now"] : []),
      ],
      text,
    ),
    ["turnId"],
  );

/**
 * A fresh fixture with a running, set-up Node. `warm` starts the Node once
 * first, uncounted, to fill its compile cache. Sessions get their own
 * worktree, or run on the host when the host cannot run the agent sandbox.
 * @param {boolean} [warm]
 * @returns {Promise<Ready>}
 */
export const readyNode = async (warm = false) => {
  const fixture = await makeFixture(false);
  /** @type {RunningNode | undefined} */
  let node;
  try {
    const config = join(fixture.root, "maia-home", "config.toml");
    const settings = await readFile(config, "utf8");
    await writeFile(
      config,
      settings.replace("[node]\n", "[node]\nmax_active_sessions = 64\n"),
    );
    if (warm) await stopNode(await startNode(fixture), "SIGTERM");
    node = await startNode(fixture);
    const project = await setUp(fixture);
    const notes = [HEADROOM_OFF, ACTIVE_CAP, CAPACITY];
    if (await sandboxRuns(fixture))
      return { fixture, node, notes, placement: ["--base", "HEAD"], project };
    notes.push(
      "--base HEAD ran as --host-authority: this host cannot run the agent sandbox",
    );
    return { fixture, node, notes, placement: ["--host-authority"], project };
  } catch (error) {
    await tearDown(fixture, node);
    throw error;
  }
};
