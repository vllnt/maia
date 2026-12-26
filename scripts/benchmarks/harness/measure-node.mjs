import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { setTimeout as sleep } from "node:timers/promises";

import { readUsage } from "../../metrics/terminal/tools/usage.mjs";
import {
  at,
  cliCommand,
  firstAnswer,
  guardExit,
  isAnswer,
  killGroup,
  makeFixture,
  NO_LOAD_LIMIT,
  NODE_BIN,
  READY_LINE,
  removeFolders,
  sandboxRuns,
  stop,
  stopNode,
  StoryFailure,
  withinTime,
  withoutTestMode,
} from "../onboarding/drive.mjs";
import { load1 } from "../runs/kpi-result.mjs";

/**
 * The Node side of `measure.mjs`: start a throwaway Node, drive it through
 * the CLI with `--json`, read the Node's own times off a Session's stream,
 * and stop what the run started, by its own PIDs.
 *
 * @typedef {import("../onboarding/drive.mjs").Fixture} Fixture
 * @typedef {import("node:child_process").ChildProcess} ChildProcess
 * @typedef {Readonly<{ child?: ChildProcess; pid: number; spawnedAt: number }>} RunningNode a Node and the wall-clock time its start spawned; `child` when the runner spawned the Node itself, not through `maia node start`
 * @typedef {Fixture & Readonly<{ held: ChildProcess[]; nodeCommand: ReadonlyArray<string>; nodes: number[]; release: () => void }>} Guarded a fixture whose Nodes and folders an interrupt removes, until `tearDown`, and the command that runs its Node
 * @typedef {Readonly<{ cli: string; node: string }>} Product the installed `maia` and `maia-node` programs a run drives in place of this checkout's build
 * @typedef {Readonly<{ fixture: Guarded; node: RunningNode; notes: string[]; placement: ReadonlyArray<string>; project: string; settings: string[] }>} Ready a set-up Node, where its Sessions run, and each setting of the run that a user's default Node does not have
 */

export const ACTIVE_CAP =
  "the Node may run 64 active Sessions, not the default 8";
export const LOAD_LIMIT_OFF = `the Node runs with ${NO_LOAD_LIMIT}, not the default 1, so host load cannot refuse a Session; its memory and disk floors stay on, and busyHost and load1 say how busy the host was`;
export const CAPACITY =
  "the stand-in account may run 64 Sessions, not the default 2, so earlier Sessions stay open";

export const TEST_MODE =
  "the Node and the CLI run in test mode (MAIA_TEST_MODE, NODE_ENV=test) and take the stand-in through its test switch";

/** @param {unknown} error */
export const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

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
 * message, with its error's code as the error's `code`.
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
    throw Object.assign(
      new Error(
        `${name} exited ${String(code)}: ${String(at(body, ["error", "message"]) ?? text.slice(0, 400))}`,
      ),
      { code: at(body, ["error", "code"]) },
    );
  return /** @type {Record<string, unknown>} */ (result);
};

/** What watches a fixture's CLI calls (`watchCli`). @type {WeakMap<Fixture, (texts: ReadonlyArray<string>) => void>} */
const watchers = new WeakMap();

/**
 * Has `watch` see each later CLI call of `fixture`: its arguments and its
 * environment's values before it starts, then both streams it printed
 * once it ends. A throw fails the call with that error.
 * @param {Fixture} fixture @param {(texts: ReadonlyArray<string>) => void} watch
 */
export const watchCli = (fixture, watch) => {
  watchers.set(fixture, watch);
};

/**
 * A fixture's watch (`watchCli`), once it saw a call's arguments and its
 * environment's values, or nothing when no watch runs; a watch that
 * throws stops the call before it starts.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} arguments_
 */
const launched = (fixture, arguments_) => {
  const watch = watchers.get(fixture);
  watch?.([
    ...arguments_,
    ...Object.values(fixture.environment).flatMap((value) =>
      value === undefined ? [] : [value],
    ),
  ]);
  return watch;
};

/**
 * `maia --json <arguments>` against a fixture's Node. The CLI prints its
 * body on standard output, or on standard error when it has none there.
 * A watched fixture's call (`watchCli`) fails as its watch does.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} arguments_ @param {string} [input]
 * @returns {Promise<Record<string, unknown>>}
 */
export const cli = (fixture, arguments_, input) =>
  Promise.resolve().then(() =>
    cliCall(fixture, arguments_, {
      input,
      watch: launched(fixture, arguments_),
    }),
  );

/**
 * What failed to write a child's standard input. A program that closes it
 * unread raises no error, because the write then ends in EPIPE and the
 * program's exit says what it made of its input; any other failure counts.
 * @param {ChildProcess} child
 * @returns {{ error?: NodeJS.ErrnoException }}
 */
const inputFailure = (child) => {
  const failed = /** @type {{ error?: NodeJS.ErrnoException }} */ ({});
  child.stdin?.on("error", (/** @type {NodeJS.ErrnoException} */ error) => {
    if (error.code !== "EPIPE") failed.error = error;
  });
  return failed;
};

/**
 * One CLI call of `cli`, whose watch, if any, sees both streams it printed.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} arguments_
 * @param {Readonly<{ input: string | undefined; watch: ((texts: ReadonlyArray<string>) => void) | undefined }>} call
 * @returns {Promise<Record<string, unknown>>}
 */
const cliCall = (fixture, arguments_, { input, watch }) => {
  const name = `maia ${arguments_.join(" ")}`;
  const child = spawn(...cliCommand(fixture, arguments_), {
    cwd: fixture.repository,
    env: fixture.environment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const failed = inputFailure(child);
  child.stdin.end(input ?? "");
  const [stdout, stderr] = [child.stdout.toArray(), child.stderr.toArray()];
  /** @type {Promise<Record<string, unknown>>} */
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      Promise.all([stdout, stderr])
        .then(([out, error]) => {
          if (failed.error !== undefined) throw failed.error;
          const text = Buffer.concat(out).toString("utf8");
          const errorText = Buffer.concat(error).toString("utf8");
          watch?.([text, errorText]);
          resolve(resultOf(name, code, text.trim() === "" ? errorText : text));
        })
        .catch(reject);
    });
  });
  return withinTime(done, name, () => child.kill("SIGKILL"));
};

/**
 * Resolves once a starting Node prints its ready line; an exit first
 * rejects with the end of its standard error.
 * @param {ChildProcess} child @param {number} spawnedAt
 * @returns {Promise<{ child: ChildProcess; spawnedAt: number }>}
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
 * Until released, an exit, SIGINT or SIGTERM kills each Node started on the
 * fixture and removes its folders (`guardExit`): the Node runs in its own
 * process group, which an interrupted run would leave behind. `nodeCommand`
 * runs the fixture's Node: this checkout's build by default.
 * @param {Fixture} fixture @param {ReadonlyArray<string>} [nodeCommand]
 * @returns {Guarded}
 */
export const guard = (fixture, nodeCommand = [process.execPath, NODE_BIN]) => {
  /** @type {ChildProcess[]} */
  const held = [];
  /** @type {number[]} */
  const nodes = [];
  return {
    ...fixture,
    held,
    nodeCommand,
    nodes,
    release: guardExit({ held, nodes }, fixture, () =>
      strayProcesses(fixture.root),
    ),
  };
};

/**
 * Starts a Node in its own process group and resolves once it printed its
 * ready line. `spawnedAt` holds the wall-clock time of the spawn.
 * `command` runs the Node: the fixture's own by default.
 * @param {Guarded} fixture @param {ReadonlyArray<string>} [command]
 * @returns {Promise<RunningNode>}
 */
export const startNode = (fixture, command = fixture.nodeCommand) => {
  const spawnedAt = Date.now();
  const [program = "", ...arguments_] = command;
  const child = spawn(program, [...arguments_, "--desktop"], {
    cwd: fixture.root,
    detached: true,
    env: fixture.environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  fixture.held.push(child);
  const stopAll = () => {
    killGroup(child, "SIGKILL");
  };
  return withinTime(
    readyOf(child, spawnedAt),
    "the Node to be ready",
    stopAll,
  ).then(
    (node) => ({ ...node, pid: child.pid ?? 0 }),
    (/** @type {unknown} */ error) => {
      stopAll();
      throw error;
    },
  );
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
 * The processes still running whose command line names the fixture's root,
 * or whose environment does too when `files` lists `environ`: a Session's
 * worker can leave the Node's process group, and a Node a start detached
 * names the root in its environment alone. The root comes from a fresh
 * temporary folder, so they belong to this run.
 * @param {string} root @param {string} [proc] @param {ReadonlyArray<"cmdline" | "environ">} [files]
 * @returns {number[]}
 */
export const strayProcesses = (root, proc = "/proc", files = ["cmdline"]) =>
  pidsOf(proc)
    .filter((pid) => Number(pid) !== process.pid)
    .filter((pid) =>
      files.some((file) => procFile(proc, pid, file)?.includes(root) === true),
    )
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

/**
 * The resident set of each process (`VmRSS` in `/proc/<pid>/status`),
 * summed; a process that has ended counts 0.
 * @param {Iterable<number>} pids @param {string} [proc]
 */
export const rssOf = (pids, proc = "/proc") =>
  [...pids].reduce((sum, pid) => {
    const status = procFile(proc, String(pid), "status") ?? "";
    const kib = /^VmRSS:\s+(\d+) kB$/mu.exec(status)?.[1] ?? "0";
    return sum + Number(kib) * 1024;
  }, 0);

/**
 * The memory of a Node and of its tree: the Node, its descendants and the
 * stray processes of its root. `node` and `tree` are PSS, the proportional
 * share; `treeRss` is the resident set the story's `rssMiB` budget judges.
 * A Node that has ended throws: it measured nothing.
 * @param {number} pid @param {string} root @param {string} [proc]
 */
export const memoryOf = (pid, root, proc = "/proc") => {
  const node = readUsage(pid, proc)?.pssBytes;
  if (node === undefined)
    throw new Error(
      `the Node (PID ${String(pid)}) ended before the run read its PSS`,
    );
  const ids = new Set([
    ...processTree(pid, proc),
    ...strayProcesses(root, proc),
  ]);
  const pss = [...ids].map((id) => readUsage(id, proc)?.pssBytes ?? 0);
  const tree = pss.reduce((sum, value) => sum + value, 0);
  return { node, tree, treeRss: rssOf(ids, proc) };
};

/**
 * Stops the Node, every Node the fixture still tracks and anything left
 * from them, removes the fixture, then releases its guard.
 * @param {Guarded} fixture @param {RunningNode} [node]
 */
export const tearDown = async (fixture, node) => {
  try {
    if (node?.child !== undefined) await stop(node.child);
    // A Node the fixture forgot has stopped, and its PID may name another
    // process by now; a Node it still tracks, such as one a story started
    // after `node`, gets SIGTERM and time to exit before the SIGKILL below.
    await [...fixture.nodes].reduce(async (previous, pid) => {
      await previous;
      await stopNode(pid);
      forget(fixture, pid);
    }, Promise.resolve());
  } finally {
    fixture.nodes.forEach((pid) => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // The Node has ended.
      }
    });
    strayProcesses(fixture.root, "/proc", ["cmdline", "environ"]).forEach(
      (pid) => {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // The process has ended.
        }
      },
    );
    await removeFolders(fixture.root, fixture.bin);
    fixture.release();
  }
};

/**
 * `maia setup --yes` in the fixture's repository registers it as a Project
 * and grants it the agent's account. Resolves with the Project's ID.
 * @param {Fixture} fixture
 */
export const setUp = async (fixture) =>
  textAt(await cli(fixture, ["setup", "--yes"]), ["project", "projectId"]);

/**
 * Each agent account may run 64 Sessions, not 2, so earlier Sessions can
 * stay open.
 * @param {Fixture} fixture
 */
export const raiseCapacity = async (fixture) => {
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
 * A matcher of the first completed assistant message (`isAnswer`), of one
 * turn when named, whose text passes `text`.
 * @param {string} [turn] @param {(text: string) => boolean} [text]
 */
export const answerOf =
  (turn, text = () => true) =>
  (/** @type {unknown} */ record) =>
    isAnswer(record) &&
    (turn === undefined || at(record, ["turnId"]) === turn) &&
    text(itemText(record));

/**
 * Follows a Session's stream (`maia --json session attach`) until a record
 * matches, and resolves with the Node's own `recordedAt` of that record, so
 * the time the reader takes to see the record does not count. A watched
 * fixture's stream (`watchCli`) fails as its watch does, on its arguments
 * and environment before it starts and on both streams it printed.
 * @param {Fixture} fixture @param {string} session @param {(record: unknown) => boolean} matches
 * @returns {Promise<number>}
 */
export const recordTime = async (fixture, session, matches) => {
  const watch = launched(fixture, ["session", "attach", session]);
  const record = await firstAnswer(session, fixture, { matches, watch });
  const time = Date.parse(String(at(record, ["recordedAt"])));
  if (Number.isNaN(time)) throw new Error("a stream record without recordedAt");
  return time;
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

/** @param {string} program */
export const execShim = (program) => `#!/bin/sh\nexec "${program}" "$@"\n`;

/**
 * A new fixture (`makeFixture`, which refuses a folder outside its root).
 * With a product, its `maia` and `maia-node` run the
 * installed programs: the fixture's programs and `MAIA_BENCH_CLI` lead to
 * them, and so does its Node command. Its environment drops test mode, and
 * the stand-in Codex stays first on the PATH, so an installed Node finds it
 * as a user's Node finds an agent CLI.
 * @param {Product} [product] @returns {Promise<Guarded>}
 */
export const sandboxFixture = async (product) => {
  const made = await makeFixture(false);
  try {
    if (product === undefined) return guard(made);
    const programs = /** @type {const} */ ([
      ["maia", product.cli],
      ["maia-node", product.node],
    ]);
    await Promise.all(
      programs.map(([name, program]) =>
        writeFile(join(made.bin, name), execShim(program), { mode: 0o700 }),
      ),
    );
    const environment = {
      ...withoutTestMode(made.environment),
      ["MAIA_BENCH_CLI"]: join(made.bin, "maia"),
    };
    return guard({ ...made, environment }, [join(made.bin, "maia-node")]);
  } catch (error) {
    await removeFolders(made.root, made.bin);
    throw error;
  }
};

/**
 * Sends SIGKILL to `child` if it still runs after `deadline` ms; `clear`
 * cancels that, and `timedOut` tells whether it happened.
 * @param {ChildProcess} child @param {number} deadline
 */
const killAt = (child, deadline) => {
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    child.kill("SIGKILL");
  }, deadline);
  return {
    clear: () => {
      clearTimeout(timer);
    },
    timedOut: () => state.timedOut,
  };
};

/**
 * What a spawned program printed once it exits: its exit code, its whole
 * standard output, the end of its standard error, and whether it still
 * ran at its deadline (two minutes unless given), when it gets SIGKILL
 * (`killAt`). A program that closes its standard input unread raises no
 * error; any other failure to write the input does.
 * @param {ChildProcess} child @param {number} [deadline]
 * @returns {Promise<{ code: number | null; stderr: string; stdout: string; timedOut: boolean }>}
 */
const printedBy = (child, deadline = 120_000) => {
  const failed = inputFailure(child);
  const streams = [child.stdout, child.stderr].map((stream) =>
    stream === null ? Promise.resolve([]) : stream.toArray(),
  );
  const kill = killAt(child, deadline);
  return new Promise((resolve, reject) => {
    child.once("error", (error) => {
      kill.clear();
      reject(error);
    });
    child.once("close", (code) => {
      kill.clear();
      Promise.all(streams)
        .then(([out = [], error = []]) => {
          if (failed.error !== undefined) throw failed.error;
          resolve({
            code,
            stderr: Buffer.concat(error).toString("utf8").slice(-4000),
            stdout: Buffer.concat(out).toString("utf8"),
            timedOut: kill.timedOut(),
          });
        })
        .catch(reject);
    });
  });
};

/**
 * Runs a program in the fixture's repository with its environment
 * (`printedBy`): `command` holds the program, one of the fixture's by name
 * or any by absolute path, then its arguments; `input`, when given, goes
 * to its standard input, and `deadline` bounds how long it may run.
 * @param {Pick<Guarded, "bin" | "environment" | "repository">} fixture @param {readonly [string, ...string[]]} command
 * @param {Readonly<{ deadline?: number; input?: string }>} [options]
 */
export const runProgram = (
  fixture,
  [program, ...arguments_],
  { deadline, input } = {},
) => {
  const child = spawn(
    isAbsolute(program) ? program : join(fixture.bin, program),
    arguments_,
    {
      cwd: fixture.repository,
      env: fixture.environment,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    },
  );
  const printed = printedBy(child, deadline);
  child.stdin?.end(input);
  return printed;
};

/** The longest reason a failed command's first line gives a story. */
const MAX_REASON = 400;

/**
 * The first line of `text` with words on it, cut to `MAX_REASON` with
 * `...`, never between the halves of a surrogate pair: a CLI states its
 * reason first, so a long one keeps its start.
 * @param {string} text
 */
const firstLine = (text) => {
  const line = (
    text.split("\n").find((each) => each.trim() !== "") ?? ""
  ).trim();
  return line.length > MAX_REASON
    ? `${line.slice(0, MAX_REASON - 3).replace(/[\uD800-\uDBFF]$/u, "")}...`
    : line;
};

/**
 * Starts the fixture's Node the documented way, `maia node start`, which
 * returns once the Node answers ready, and keeps the PID its status names;
 * `profile` starts that profile's Node instead of the default one.
 * A non-zero exit fails the story with the first line of the command's
 * own words (`firstLine`).
 * @param {Guarded} fixture @param {string} [profile] @returns {Promise<RunningNode>}
 */
export const startDocumented = async (fixture, profile) => {
  const spawnedAt = Date.now();
  const chosen = profile === undefined ? [] : ["--profile", profile];
  const { code, stderr, stdout } = await runProgram(fixture, [
    "maia",
    ...chosen,
    "node",
    "start",
  ]);
  if (code !== 0)
    throw new StoryFailure(
      `maia node start exited ${String(code)}: ${firstLine(`${stderr}\n${stdout}`)}`,
    );
  const pid = at(await cli(fixture, [...chosen, "status"]), ["pid"]);
  if (typeof pid !== "number")
    throw new StoryFailure("maia status named no PID after maia node start");
  fixture.nodes.push(pid);
  return { pid, spawnedAt };
};

/**
 * Drops a Node that has exited from the ones an interrupt or `tearDown`
 * kills, so a reused PID never takes their SIGKILL.
 * @param {Guarded} fixture @param {number} pid
 */
export const forget = (fixture, pid) => {
  const index = fixture.nodes.indexOf(pid);
  if (index !== -1) fixture.nodes.splice(index, 1);
};

/** Whether a process still runs. @param {number} pid */
const running = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Resolves once the process has exited, or throws after `seconds`.
 * @param {number} pid @param {number} seconds @param {string} what
 * @returns {Promise<void>}
 */
const exitWithin = async (pid, seconds, what) => {
  if (!running(pid)) return;
  if (seconds <= 0) throw new StoryFailure(`${what} did not exit`);
  await sleep(250);
  await exitWithin(pid, seconds - 0.25, what);
};

/**
 * Stops a Node as a restart or a crash does: SIGTERM, which it must answer
 * by draining and exiting within a minute, or SIGKILL to the Node and every
 * descendant, its agents included.
 * @param {RunningNode} node @param {"SIGKILL" | "SIGTERM"} signal
 */
export const signalNode = async ({ pid }, signal) => {
  if (signal === "SIGTERM") {
    process.kill(pid, "SIGTERM");
    await exitWithin(pid, 60, "the Node, a minute after SIGTERM,");
    return;
  }
  processTree(pid).forEach((id) => {
    try {
      process.kill(id, "SIGKILL");
    } catch {
      // The process has ended.
    }
  });
  await exitWithin(pid, 10, "the Node, after SIGKILL,");
};

/**
 * The Node's `config.toml` and the settings a run needs beyond a user's
 * default. This checkout's build keeps the settings it always had; the
 * published packages run a default Node, the runtime folder aside; `wide`
 * lets 64 Sessions stay open, and `loadLimitOff` keeps host load from
 * refusing a Session (`crowdedHost`).
 * @param {Guarded} fixture @param {boolean} published @param {Readonly<{ hostAuthority: boolean; loadLimitOff: boolean; wide: boolean }>} options
 * @returns {Promise<string[]>} the settings
 */
export const configure = async (
  fixture,
  published,
  { hostAuthority, loadLimitOff, wide },
) => {
  const config = join(fixture.root, "maia-home", "config.toml");
  if (!published) {
    const settings = await readFile(config, "utf8");
    await writeFile(
      config,
      settings.replace("[node]\n", "[node]\nmax_active_sessions = 64\n"),
    );
    return [LOAD_LIMIT_OFF, ACTIVE_CAP, CAPACITY, TEST_MODE];
  }
  const node = [
    ...(loadLimitOff ? [NO_LOAD_LIMIT] : []),
    ...(wide ? ["max_active_sessions = 64"] : []),
    ...(hostAuthority ? ['host_authority = "enabled"'] : []),
  ];
  const runtime = `[runtime]\nroot = ${JSON.stringify(fixture.root)}\n`;
  await writeFile(
    config,
    node.length === 0 ? runtime : `[node]\n${node.join("\n")}\n${runtime}`,
  );
  return [
    ...(loadLimitOff ? [LOAD_LIMIT_OFF] : []),
    ...(wide ? [ACTIVE_CAP, CAPACITY] : []),
    ...(hostAuthority ? [HOST_AUTHORITY] : []),
  ];
};

/**
 * Whether the host's load has reached 1 per CPU, a default Node's
 * `max_load_per_cpu`, at or above which it refuses new Sessions. The load
 * counts the run's own earlier steps as well as the host's other work.
 * @param {number} [load] the one-minute load @param {number} [cpus]
 */
export const crowdedHost = (load = load1(), cpus = availableParallelism()) =>
  load / cpus >= 1;

export const HOST_AUTHORITY =
  "the Node allows host-authority Sessions and they run with --host-authority: this host cannot run the agent sandbox";

/**
 * Starts the fixture's Node with `maia node start`; `warm` starts and stops
 * it once first, uncounted, to fill its compile cache.
 * @param {Guarded} fixture @param {boolean} warm @returns {Promise<RunningNode>}
 */
const startWarm = async (fixture, warm) => {
  if (warm) {
    const first = await startDocumented(fixture);
    await stopNode(first.pid);
    forget(fixture, first.pid);
  }
  return startDocumented(fixture);
};

/**
 * Restarts the Node of a host that cannot run the agent sandbox so it
 * allows host-authority Sessions, and resolves with it and the settings
 * that now differ from a user's default. This checkout's build allows them
 * from the start.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 * @param {Readonly<{ loadLimitOff: boolean; published: boolean; settings: ReadonlyArray<string>; wide: boolean }>} options
 * @returns {Promise<{ node: RunningNode; settings: string[] }>}
 */
const allowHostAuthority = async (
  fixture,
  state,
  { loadLimitOff, published, settings, wide },
) => {
  if (state.node !== undefined) {
    await stopNode(state.node.pid);
    forget(fixture, state.node.pid);
  }
  state.node = undefined;
  const allowed = published
    ? await configure(fixture, true, {
        hostAuthority: true,
        loadLimitOff,
        wide,
      })
    : [...settings, HOST_AUTHORITY];
  const node = await startDocumented(fixture);
  state.node = node;
  return { node, settings: allowed };
};

/**
 * Configures, starts and sets up the fixture's Node for `readyNode`,
 * keeping the running Node in `state` so a failure can stop it.
 * @param {Guarded} fixture @param {{ node?: RunningNode }} state
 * @param {Readonly<{ published: boolean; warm: boolean; wide: boolean }>} options
 * @returns {Promise<Ready>}
 */
const setUpNode = async (fixture, state, { published, warm, wide }) => {
  const loadLimitOff = published && crowdedHost();
  const settings = await configure(fixture, published, {
    hostAuthority: false,
    loadLimitOff,
    wide,
  });
  state.node = await startWarm(fixture, warm);
  const project = await setUp(fixture);
  if (!published || wide) await raiseCapacity(fixture);
  const ready = { fixture, notes: [], project };
  if (await sandboxRuns(fixture))
    return {
      ...ready,
      node: state.node,
      placement: ["--base", "HEAD"],
      settings,
    };
  const allowed = await allowHostAuthority(fixture, state, {
    loadLimitOff,
    published,
    settings,
    wide,
  });
  return { ...ready, ...allowed, placement: ["--host-authority"] };
};

/**
 * A fresh fixture with a running, set-up Node, started with `maia node
 * start` (`startWarm`). Sessions get their own worktree, or run on the host
 * when the host cannot run the agent sandbox; for the published packages,
 * the Node then starts again with host authority allowed, and the settings
 * say so. `product` runs installed programs in place of this checkout's
 * build; `wide` lets 64 Sessions stay open; `prepare` runs on the fixture
 * before its Node first starts.
 * @param {Readonly<{ prepare?: (fixture: Guarded) => Promise<void>; product?: Product; warm?: boolean; wide?: boolean }>} [options]
 * @returns {Promise<Ready>}
 */
export const readyNode = async ({
  prepare,
  product,
  warm = false,
  wide = false,
} = {}) => {
  const fixture = await sandboxFixture(product);
  /** @type {{ node?: RunningNode }} */
  const state = {};
  try {
    await prepare?.(fixture);
    return await setUpNode(fixture, state, {
      published: product !== undefined,
      warm,
      wide,
    });
  } catch (error) {
    await tearDown(fixture, state.node);
    throw error;
  }
};
