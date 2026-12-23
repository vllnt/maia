import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { createSnapshot } from "../../../metrics/collect/index.mjs";
import { readSnapshot } from "../../../metrics/history/index.mjs";
import { nearestRank, summarize } from "../../../metrics/statistics/index.mjs";
import { compareSnapshots } from "../../../metrics/verdict/index.mjs";
import { approveIntegration, failure } from "../nodes/connect.mjs";
import { parseJson, pick, text } from "../nodes/json.mjs";
import { makeDirectory, writeLeaf } from "../nodes/record.mjs";

import { failureModes, replyUsage, startGateway } from "./gateway.mjs";
import {
  createArguments,
  ensureFixture,
  registerFixture,
  sessionOf,
  stopArguments,
  writeManifest,
} from "./smoke.mjs";

/**
 * `pnpm dev:lab scenario stress` loads the running lab Nodes with Codex turns
 * against an offline gateway on loopback: no model, no key, no network egress.
 * It times each turn, watches the Nodes' memory and CPU, checks how each
 * injected failure ends and what the Nodes leave behind, and records a
 * `maia.metrics/v1` snapshot of the `lab` suite (D-133). Whatever happens, it
 * stops every Session it created before it closes the gateway.
 */

/** @typedef {import("../nodes/record.mjs").LabNode} LabNode */
/** @typedef {LabNode & Readonly<{ pid: number }>} RunningNode */
/** @typedef {"http5xx" | "malformed" | "timeout"} FailureMode */
/** @typedef {"none" | FailureMode} Failure */
/** @typedef {Readonly<{ baseline?: string; concurrency: number; inject: Readonly<Partial<Record<FailureMode, number>>>; turns: number }>} StressOptions */
/** @typedef {Readonly<{ cpuMilliseconds: number; pid: number; ppid: number; rssBytes: number; started: string }>} ProcessRow */
/** @typedef {Readonly<{ listeners: (pids: ReadonlyArray<number>) => ReadonlyArray<string>; processes: () => ReadonlyArray<ProcessRow> }>} System */
/** @typedef {Readonly<{ cpuMilliseconds: number; name: string; peakRssBytes: number }>} NodeUsage */
/** @typedef {Readonly<{ ports: ReadonlyArray<string>; processes: ReadonlyArray<string> }>} Leftovers */
/** @typedef {Readonly<{ expected: string; injected: Failure; latencyMilliseconds?: number | undefined; node: string; ordinal: number; outcome: string; sessionId?: string | undefined; turnId?: string | undefined; unexpected: boolean }>} TurnResult */
/** @typedef {Readonly<{ directory: string; results: Array<TurnResult>; run: string; unresolved: Array<string> }>} Ledger */
/** @typedef {Readonly<{ failure: Failure; ordinal: number }>} PlannedTurn */
/** @typedef {Readonly<{ cli: import("../nodes/cli.mjs").CliAsync; ledger: Ledger; node: LabNode; projectId: string; queue: Array<PlannedTurn>; receipts: Receipts; signal: AbortSignal }>} Lane */
/** @typedef {Lane & Readonly<{ item: PlannedTurn }>} TurnContext */
/** @typedef {Readonly<{ first: number; identity: string; last: number; peak: number }>} Usage */
/** @typedef {Readonly<{ nodes: ReadonlyArray<RunningNode>; observed: Map<string, number>; problems: Set<string>; system: System; usage: Map<string, Usage> }>} Watch */
/** @typedef {Readonly<{ listeners: ReadonlyArray<string>; rows: ReadonlyArray<ProcessRow> }>} Host */
/** @typedef {Readonly<{ code?: string | undefined; sessionId?: string | undefined; stage?: string | undefined; turnId?: string | undefined }>} Created */
/** @typedef {Readonly<{ now: () => number; sleep: (milliseconds: number) => Promise<unknown> }>} Clock A monotonic clock in milliseconds, and a pause on it. */
/** @typedef {Readonly<{ clock: Clock; milliseconds: number }>} Receipts How long, on which clock, a create may look for its receipt. */
/** @typedef {Readonly<{ code?: string | undefined; exit: number; latencyMilliseconds: number; state?: string | undefined }>} Waited */
/** @typedef {Readonly<{ state?: string | undefined; usage?: unknown }>} Kept */
/** @typedef {Readonly<{ concurrency: number; inject: Readonly<Record<string, number>>; nodes: number; turns: number }>} Workload */
/** @typedef {Readonly<{ directory: string; manifest: Readonly<Record<string, unknown>>; run: string }>} Started */
/** @typedef {Readonly<{ before: Host; watch: Watch }>} Settling */
/** @typedef {Readonly<{ gateway: unknown; interrupted: boolean; latency: Readonly<{ count: number; p50?: number; p95?: number; p99?: number }>; leftovers: Leftovers; nodes: ReadonlyArray<NodeUsage>; observation: ReadonlyArray<string>; outcomes: Readonly<Record<string, number>>; settled: number; turns: number; turnsPerMinute: number; unexpected: number; unresolved: ReadonlyArray<string>; wallMilliseconds: number }>} Summary */
/** @typedef {Readonly<{ comparison: ReadonlyArray<import("../../../metrics/verdict/verdict.mjs").ComparisonRow> | undefined; directory: string; failed: boolean; run: string; summary: Summary }>} StressResult */
/** @typedef {Readonly<{ cli: import("../nodes/cli.mjs").Cli; cliAsync: import("../nodes/cli.mjs").CliAsync; clock?: Clock; gatewayPort: number; nodes: ReadonlyArray<RunningNode>; now?: () => Date; options: StressOptions; receiptWindowMilliseconds?: number; root: string; sampleMilliseconds?: number; settleMilliseconds?: number; signal?: AbortSignal; system?: System }>} StressInput */

const caps = { concurrency: 4, turns: 40 };
/** The offline gateway Connection every lab scenario logs its Nodes in to. */
export const connectionName = "lab-stress";
const offlineKey = "maia-lab-offline-key";
const deadline = "60s";
const deadlineMilliseconds = 60_000;
const cleanupMilliseconds = 30_000;
const stopAttempts = 3;
const defaultSampleMilliseconds = 500;
const defaultSettleMilliseconds = 10_000;
const defaultReceiptWindowMilliseconds = 5000;
const receiptPolls = 5;
const terminalOutcome = /^(?:completed|deadline|failed:)/u;

/** The clock the receipt search waits by. Tests replace it to run slow Nodes in virtual time. @type {Clock} */
const realClock = { now: () => performance.now(), sleep: delay };

/** @param {string} name @param {string} value @param {number} limit */
const wholeNumber = (name, value, limit) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > limit) {
    throw new Error(
      `--${name} must be a whole number from 1 to ${String(limit)}.`,
    );
  }
  return number;
};

/** `http5xx=2,timeout=1`: the turns per Node that meet each failure. @param {string} value @param {number} turns */
const parseInject = (value, turns) => {
  const pairs = value.split(",").map((pair) => pair.split("="));
  const modes = pairs.map(([mode = ""]) => mode);
  const known = /** @type {ReadonlyArray<string>} */ (failureModes);
  if (
    !modes.every((mode) => known.includes(mode)) ||
    new Set(modes).size !== modes.length
  ) {
    throw new Error(
      `--inject takes each of ${failureModes.join(", ")} once, as <failure>=<turns>.`,
    );
  }
  const counts = pairs.map(
    ([mode = "", count = ""]) =>
      /** @type {[string, number]} */ ([
        mode,
        wholeNumber("inject", count, turns),
      ]),
  );
  if (counts.reduce((sum, [, count]) => sum + count, 0) > turns) {
    throw new Error("--inject names more turns than --turns.");
  }
  return Object.fromEntries(counts);
};

/** The stress flags, each within its cap. @param {ReadonlyArray<string>} arguments_ @returns {StressOptions} */
export const parseStressOptions = (arguments_) => {
  const { values } = parseArgs({
    allowPositionals: false,
    args: [...arguments_],
    options: {
      baseline: { type: "string" },
      concurrency: { type: "string" },
      inject: { type: "string" },
      turns: { type: "string" },
    },
    strict: true,
  });
  const turns = wholeNumber("turns", values.turns ?? "6", caps.turns);
  return {
    ...(values.baseline === undefined ? {} : { baseline: values.baseline }),
    concurrency: wholeNumber(
      "concurrency",
      values.concurrency ?? "2",
      caps.concurrency,
    ),
    inject:
      values.inject === undefined ? {} : parseInject(values.inject, turns),
    turns,
  };
};

/** The turns of one Node, the injected failures first so they overlap healthy turns. @param {Pick<StressOptions, "inject" | "turns">} plan @returns {Array<PlannedTurn>} */
export const planTurns = ({ inject, turns }) => {
  const failures = failureModes.flatMap((mode) =>
    Array.from({ length: inject[mode] ?? 0 }, () => mode),
  );
  return Array.from({ length: turns }, (_, index) => ({
    failure: failures[index] ?? "none",
    ordinal: index + 1,
  }));
};

/** The prompt of a turn; its marker makes the gateway inject the failure. @param {Readonly<{ failure: Failure; ordinal: number; run: string }>} turn */
export const promptFor = ({ failure: mode, ordinal, run }) =>
  `Reply with one short sentence. maia-stress run=${run} turn=${String(ordinal)}${mode === "none" ? "" : ` maia-stress-fail=${mode}`}`;

/** @param {ReadonlyArray<number>} values @returns {Readonly<{ count: number; p50?: number; p95?: number; p99?: number }>} */
export const latencySummary = (values) => {
  if (values.length === 0) return { count: 0 };
  const sorted = values.toSorted((left, right) => left - right);
  return {
    count: sorted.length,
    p50: summarize(sorted).median,
    p95: nearestRank(sorted, 0.95),
    p99: nearestRank(sorted, 0.99),
  };
};

/** How a turn must end, given the failure its prompt carries. @param {Failure} mode */
export const expectedOutcome = (mode) =>
  ({
    http5xx: "failed:provider_unavailable",
    malformed: "failed:runtime_failed",
    none: "completed",
    timeout: "deadline",
  })[mode];

/**
 * How a turn ended: refused before it started, completed, failed with the
 * Node's code, a verified deadline (still running at the wait, its Session
 * stopped, then `outcome-unknown`), or something that needs a look (`error`,
 * `unsettled`, `ended`).
 * @param {Readonly<{ code?: string | undefined; created: boolean; exit?: number | undefined; finalState?: string | undefined; state?: string | undefined; stopped?: boolean | undefined }>} turn
 */
export const outcomeOf = ({
  code,
  created,
  exit,
  finalState,
  state,
  stopped,
}) => {
  if (!created) return `refused:${code ?? "unknown"}`;
  if (state === undefined) return `error:${code ?? "unknown"}`;
  if (state === "running" && exit === 74) {
    if (stopped !== true) return "unsettled:unstopped";
    return finalState === "outcome-unknown"
      ? "deadline"
      : `unsettled:${finalState ?? "missing"}`;
  }
  if (state === "completed" && exit === 0) return state;
  return state === "failed" ? `failed:${code ?? "unknown"}` : `ended:${state}`;
};

/** ps CPU time, `[[d-]h:]m:ss[.ff]`, in milliseconds. @param {string} time */
export const parseCpuTime = (time) => {
  const [days, clock = ""] = time.includes("-") ? time.split("-") : ["0", time];
  const seconds = clock
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0);
  return Math.round((Number(days) * 86_400 + seconds) * 1000);
};

/** `ps -axo pid=,ppid=,rss=,time=,lstart=` output; a row it cannot read throws, so the observation fails. @param {string} output @returns {ReadonlyArray<ProcessRow>} */
export const parseProcesses = (output) =>
  output
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/u.exec(
        line,
      );
      if (match === null)
        throw new Error(`ps gave a row it cannot read: ${line}`);
      const [, pid = "", ppid = "", kilobytes = "", time = "", started = ""] =
        match;
      return {
        cpuMilliseconds: parseCpuTime(time),
        pid: Number(pid),
        ppid: Number(ppid),
        rssBytes: Number(kilobytes) * 1024,
        started,
      };
    });

/** `lsof -Fpn` output as `<pid> <address>` per listening socket. @param {string} output @returns {ReadonlyArray<string>} */
export const parseListeners = (output) =>
  output.split("\n").reduce(
    (state, line) => {
      if (line.startsWith("p")) return { ...state, pid: line.slice(1) };
      return line.startsWith("n")
        ? {
            ...state,
            found: [...state.found, `${state.pid} ${line.slice(1)}`],
          }
        : state;
    },
    { found: /** @type {ReadonlyArray<string>} */ ([]), pid: "" },
  ).found;

/** The output of a command that ran; `lsof` exits 1 with no message when nothing matched, and every other failure throws. @param {Readonly<{ error?: Error | undefined; signal?: string | null | undefined; status: number | null; stderr: string; stdout: string }>} result @param {string} command */
export const commandOutput = (result, command) => {
  const { error, signal, status, stderr, stdout } = result;
  if (error !== undefined) {
    throw new Error(`${command} failed: ${error.message}`);
  }
  const detail = stderr.trim();
  if (status === 0 || (command === "lsof" && status === 1 && detail === "")) {
    return stdout;
  }
  throw new Error(
    `${command} failed (${signal ?? `exit ${String(status)}`})${detail === "" ? "" : `: ${detail}`}.`,
  );
};

/** @param {string} command @param {ReadonlyArray<string>} arguments_ */
const hostOutput = (command, arguments_) =>
  commandOutput(
    spawnSync(command, [...arguments_], { encoding: "utf8" }),
    command,
  );

/** @type {System} */
export const hostSystem = {
  listeners: (pids) =>
    parseListeners(
      hostOutput("lsof", [
        "-nP",
        "-a",
        "-p",
        pids.join(","),
        "-iTCP",
        "-sTCP:LISTEN",
        "-Fpn",
      ]),
    ),
  processes: () =>
    parseProcesses(hostOutput("ps", ["-axo", "pid=,ppid=,rss=,time=,lstart="])),
};

/** @param {ReadonlyArray<ProcessRow>} rows @param {ReadonlyArray<number>} frontier @param {ReadonlySet<number>} seen @returns {ReadonlyArray<number>} */
const walk = (rows, frontier, seen) => {
  const next = rows
    .filter(({ pid, ppid }) => frontier.includes(ppid) && !seen.has(pid))
    .map(({ pid }) => pid);
  return next.length === 0
    ? [...seen]
    : walk(rows, next, new Set([...seen, ...next]));
};

/** Every process below the given ones. @param {ReadonlyArray<ProcessRow>} rows @param {ReadonlyArray<number>} roots */
export const descendantPids = (rows, roots) => walk(rows, roots, new Set());

/** A process named by its start time as well as its number, since a number can return to another process. @param {ProcessRow} row */
export const identityOf = ({ pid, started }) => `${String(pid)} ${started}`;

/** @param {unknown} error */
export const messageOf = (error) =>
  error instanceof Error ? error.message : String(error);

/** Runs a read of the host. A failure goes on the watch and fails the run; nothing hides it. @template T @param {Watch} watch @param {() => T} read @returns {T | undefined} */
const attempted = (watch, read) => {
  try {
    return read();
  } catch (error) {
    watch.problems.add(messageOf(error));
    return;
  }
};

/** A Node's row while the process under its pid is the one the run first saw there; a replacement or a missing row gives none. @param {Watch} watch @param {RunningNode} node @param {ReadonlyArray<ProcessRow>} rows */
const intactRow = (watch, { name, pid }, rows) => {
  const row = rows.find((candidate) => candidate.pid === pid);
  const pinned = watch.usage.get(name)?.identity;
  return row !== undefined && (pinned ?? identityOf(row)) === identityOf(row)
    ? row
    : undefined;
};

/** The pids of the Nodes that still run under the identity they started with. @param {Watch} watch @param {ReadonlyArray<ProcessRow>} rows */
const intactPids = (watch, rows) =>
  watch.nodes
    .filter((node) => intactRow(watch, node, rows) !== undefined)
    .map(({ pid }) => pid);

/** Folds a Node's CPU and peak memory into the watch. A missing or replaced Node fails the run. @param {Watch} watch @param {RunningNode} node @param {ReadonlyArray<ProcessRow>} rows */
const recordNode = (watch, node, rows) => {
  const row = intactRow(watch, node, rows);
  const seen = watch.usage.get(node.name);
  if (row === undefined) {
    const present = rows.some(({ pid }) => pid === node.pid);
    watch.problems.add(
      `Node ${node.name} (pid ${String(node.pid)}) ${present ? "was replaced by another process" : "is not in the process table"}.`,
    );
    return;
  }
  watch.usage.set(node.name, {
    first: seen?.first ?? row.cpuMilliseconds,
    identity: identityOf(row),
    last: row.cpuMilliseconds,
    peak: Math.max(seen?.peak ?? 0, row.rssBytes),
  });
};

/** Folds a process table into the watch: each Node's usage, and the identity of every process seen below a Node that is still itself. @param {Watch} watch @param {ReadonlyArray<ProcessRow>} rows */
const record = (watch, rows) => {
  watch.nodes.forEach((node) => {
    recordNode(watch, node, rows);
  });
  const below = new Set(descendantPids(rows, intactPids(watch, rows)));
  rows
    .filter(({ pid }) => below.has(pid))
    .forEach((row) => {
      watch.observed.set(identityOf(row), row.pid);
    });
};

/** The pids whose sockets count as the run's: the Nodes that still run under their identity, the processes seen below them that still run under the identity they had, and this process, which holds the gateway. @param {Watch} watch @param {ReadonlyArray<ProcessRow>} rows */
const ownedPids = (watch, rows) => {
  const alive = new Set(rows.map((row) => identityOf(row)));
  return [
    process.pid,
    ...intactPids(watch, rows),
    ...[...watch.observed]
      .filter(([identity]) => alive.has(identity))
      .map(([, pid]) => pid),
  ];
};

/** Reads the process table into the watch, then the listening sockets of the run's processes. @param {Watch} watch @returns {Host} */
const readHost = (watch) => {
  const rows = watch.system.processes();
  record(watch, rows);
  return { listeners: watch.system.listeners(ownedPids(watch, rows)), rows };
};

/** @param {Watch} watch */
const sample = (watch) => {
  const rows = attempted(watch, () => watch.system.processes());
  if (rows !== undefined) record(watch, rows);
};

/** Runs the work while sampling the Nodes. @template T @param {Watch} watch @param {number} interval @param {() => Promise<T>} work */
const watching = async (watch, interval, work) => {
  const timer = setInterval(() => {
    sample(watch);
  }, interval);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    sample(watch);
  }
};

/** @param {Watch} watch @returns {ReadonlyArray<NodeUsage>} */
const usageOf = (watch) =>
  watch.nodes.map(({ name }) => {
    const seen = watch.usage.get(name);
    return {
      cpuMilliseconds: Math.max(0, (seen?.last ?? 0) - (seen?.first ?? 0)),
      name,
      peakRssBytes: seen?.peak ?? 0,
    };
  });

/** What remains of the run: processes seen below the Nodes that still run (matched by identity, so a parent that exited does not hide them) and listening sockets of the run's processes that were not there before. @param {Settling} context @returns {Leftovers} */
const leftoversOf = ({ before, watch }) => {
  const after = readHost(watch);
  const alive = new Set(after.rows.map((row) => identityOf(row)));
  const known = new Set(before.rows.map((row) => identityOf(row)));
  const listening = new Set(before.listeners);
  return {
    ports: after.listeners.filter((entry) => !listening.has(entry)),
    processes: [...watch.observed.keys()].filter(
      (identity) => alive.has(identity) && !known.has(identity),
    ),
  };
};

/** @type {Leftovers} */
const nothingLeft = { ports: [], processes: [] };

/** Reads the leftovers until none remain or the time ends. @param {Settling} context @param {number} milliseconds @returns {Promise<Leftovers>} */
const settle = async (context, milliseconds) => {
  const found =
    attempted(context.watch, () => leftoversOf(context)) ?? nothingLeft;
  if (milliseconds <= 0 || Object.values(found).every((x) => x.length === 0)) {
    return found;
  }
  await delay(250);
  return settle(context, milliseconds - 250);
};

/** Everything that decides whether two runs compare: the bounds that shape the load. @param {StressOptions} options @param {number} nodes @returns {Workload} */
const workloadOf = ({ concurrency, inject, turns }, nodes) => ({
  concurrency,
  inject: Object.fromEntries(
    failureModes.map((mode) => [mode, inject[mode] ?? 0]),
  ),
  nodes,
  turns,
});

/** The manifest beside a snapshot, or undefined. @param {string} snapshotPath */
const manifestBeside = (snapshotPath) => {
  try {
    return parseJson(
      readFileSync(join(dirname(snapshotPath), "manifest.json"), "utf8"),
    );
  } catch {
    return;
  }
};

/** The stored snapshot, once the manifest beside it shows the same workload. @param {string} path @param {Workload} workload */
const readBaseline = (path, workload) => {
  if (!isDeepStrictEqual(pick(manifestBeside(path), "bounds"), workload)) {
    throw new Error(
      `--baseline ${path} is not the same workload: its manifest.json beside it must show the same Node count, concurrency, turns and injected failures.`,
    );
  }
  return readSnapshot(path);
};

/** @param {ReadonlyArray<string>} values */
const tally = (values) =>
  values.reduce(
    (counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }),
    /** @type {Record<string, number>} */ ({}),
  );

/** The run as `maia.metrics/v1` measurements of the `lab` suite: every completed turn's latency is a sample, so a later run compares by trend. @param {ReadonlyArray<number>} latencies @param {Readonly<{ nodes: ReadonlyArray<NodeUsage>; turnsPerMinute: number }>} run */
export const measurementsOf = (latencies, { nodes, turnsPerMinute }) => {
  const [first, ...rest] = latencies;
  return [
    first === undefined
      ? {
          metric: "lab.stress.turn.ms",
          reason: "no turn completed",
          status: /** @type {const} */ ("unavailable"),
        }
      : {
          metric: "lab.stress.turn.ms",
          samples: /** @type {[number, ...number[]]} */ ([first, ...rest]),
          value: summarize(latencies).median,
        },
    { metric: "lab.stress.turns_per_minute", value: turnsPerMinute },
    {
      metric: "lab.stress.node.rss.bytes",
      value: Math.max(0, ...nodes.map((node) => node.peakRssBytes)),
    },
    {
      metric: "lab.stress.node.cpu.ms",
      value: nodes.reduce((sum, node) => sum + node.cpuMilliseconds, 0),
    },
  ];
};

/** Whether the Node counted the tokens the gateway sent. @param {unknown} usage */
const tokensMatch = (usage) =>
  pick(usage, "inputTokens") === replyUsage.inputTokens &&
  pick(usage, "outputTokens") === replyUsage.outputTokens;

/** Whether a create that named no Session may still have happened: the CLI did not run to completion, the Node was unreachable, its answer was unreadable or lost after the request went out (`outcome_unknown`, stage `unknown`). A refusal from the Node is final. @param {Created} created */
const mayHaveCreated = ({ code, stage }) =>
  code === undefined ||
  stage === "unknown" ||
  code === "node_unavailable" ||
  code === "outcome_unknown" ||
  code.startsWith("cli_");

/** Reads the receipt of a command ID until it names a Session or the deadline. The Node finishes a create after its client left, so a receipt that is not there yet proves nothing until then. A lookup gets a whole-millisecond timeout that ends within the deadline, and none starts with less than a millisecond left. `answered` is false when the Node gave no usable answer. @param {TurnContext} context @param {string} commandId @param {Readonly<{ deadline: number; retry: boolean }>} search @returns {Promise<Readonly<{ answered: boolean; sessionId?: string | undefined }>>} */
const receiptSession = async (context, commandId, search) => {
  const { cli, node, receipts } = context;
  const timeout = Math.floor(
    Math.min(cleanupMilliseconds, search.deadline - receipts.clock.now()),
  );
  if (timeout < 1) return { answered: true };
  const receipt = await cli(node, ["receipt", "show", commandId], { timeout });
  const target = pick(receipt.value, "result", "result", "receipt", "target");
  const sessionId =
    pick(target, "type") === "session" ? text(pick(target, "id")) : undefined;
  if (sessionId !== undefined) return { answered: true, sessionId };
  if (pick(receipt.value, "error", "code") !== "resource_not_found") {
    return { answered: false };
  }
  if (!search.retry) return { answered: true };
  await receipts.clock.sleep(
    Math.max(
      0,
      Math.min(
        Math.ceil(receipts.milliseconds / receiptPolls),
        search.deadline - receipts.clock.now(),
      ),
    ),
  );
  return receiptSession(context, commandId, search);
};

/** Finds the Session of a create that named none, through its receipt, within one deadline for lookups and pauses together. A create that may have happened and left no receipt by then, or a receipt that does not answer, leaves the command ID unresolved. @param {TurnContext} context @param {string} commandId @param {Created} created @returns {Promise<Created>} */
const reconciled = async (context, commandId, created) => {
  const uncertain = mayHaveCreated(created);
  const { clock, milliseconds } = context.receipts;
  const found = await receiptSession(context, commandId, {
    deadline: clock.now() + milliseconds,
    retry: uncertain,
  });
  if (found.sessionId !== undefined) {
    return { ...created, sessionId: found.sessionId };
  }
  if (uncertain || !found.answered) {
    context.ledger.unresolved.push(
      `Create ${commandId} on Lab Node ${context.node.name} could not be reconciled; a Session may still run.`,
    );
  }
  return created;
};

/** Creates the Session of a turn under a command ID of the run's own, so a lost answer cannot hide a running Session. @param {TurnContext} context @returns {Promise<Created>} */
const createSession = async (context) => {
  const { cli, item, ledger, node, projectId } = context;
  const commandId = `${ledger.run}-${node.name}-${String(item.ordinal)}`;
  const created = sessionOf(
    await cli(node, [
      ...createArguments({
        connection: connectionName,
        executor: "codex-cli",
        message: promptFor({ ...item, run: ledger.run }),
        model: "stress-model",
        projectId,
      }),
      "--command-id",
      commandId,
    ]),
  );
  return created.sessionId === undefined
    ? reconciled(context, commandId, created)
    : created;
};

/** Waits for the turn up to the deadline, or until the run halts. @param {TurnContext} context @param {string} turnId */
const waitTurn = async ({ cli, node, signal }, turnId) => {
  const waited = await cli(
    node,
    ["session", "turn", "wait", turnId, "--timeout", deadline],
    { signal, timeout: deadlineMilliseconds + 20_000 },
  );
  const turn = pick(waited.value, "result", "result", "turns", "0");
  return {
    code:
      text(pick(turn, "failure", "code")) ??
      text(pick(waited.value, "error", "code")),
    exit: waited.status,
    state: text(pick(turn, "state")),
  };
};

/** Stops a Session and confirms that the Node reports `stopped`, re-reading the revision when a stop fails. Never throws; `false` means the Session may still run. @param {Pick<Lane, "cli" | "node">} lane @param {string} sessionId @param {number} [attempts] @returns {Promise<boolean>} */
export const stopSession = async (
  { cli, node },
  sessionId,
  attempts = stopAttempts,
) => {
  if (attempts === 0) return false;
  const options = { timeout: cleanupMilliseconds };
  try {
    const shown = await cli(node, ["session", "show", sessionId], options);
    const session = pick(shown.value, "result", "result", "session");
    if (pick(session, "state") === "stopped") return true;
    const revision = text(pick(session, "revision"));
    const stopped =
      revision === undefined
        ? undefined
        : await cli(node, stopArguments(sessionId, revision), options);
    return (
      pick(stopped?.value, "result", "result", "state") === "stopped" ||
      (await stopSession({ cli, node }, sessionId, attempts - 1))
    );
  } catch {
    return false;
  }
};

/** @param {TurnContext} context @param {string} turnId @returns {Promise<Kept>} */
const keptTurn = async ({ cli, node }, turnId) => {
  const shown = await cli(node, ["session", "turn", "show", turnId], {
    timeout: cleanupMilliseconds,
  });
  const turn = pick(shown.value, "result", "result", "turn");
  return { state: text(pick(turn, "state")), usage: pick(turn, "tokenUsage") };
};

/** @param {TurnContext} context @param {Readonly<{ created: Created; kept?: Kept; stopped?: boolean; waited?: Waited }>} parts @returns {TurnResult} */
const resultOf = ({ item, node }, { created, kept, stopped, waited }) => {
  const outcome = outcomeOf({
    code: created.code ?? waited?.code,
    created: created.turnId !== undefined,
    exit: waited?.exit,
    finalState: kept?.state,
    state: waited?.state,
    stopped,
  });
  const expected = expectedOutcome(item.failure);
  return {
    expected,
    injected: item.failure,
    latencyMilliseconds: waited?.latencyMilliseconds,
    node: node.name,
    ordinal: item.ordinal,
    outcome,
    sessionId: created.sessionId,
    turnId: created.turnId,
    unexpected:
      outcome !== expected ||
      (outcome === "completed" && !tokensMatch(kept?.usage)),
  };
};

/** Stops a Session; one that stays up goes on the ledger. @param {TurnContext} context @param {string} sessionId */
const stopOrNote = async ({ cli, ledger, node }, sessionId) => {
  const stopped = await stopSession({ cli, node }, sessionId);
  if (!stopped) {
    ledger.unresolved.push(
      `Session ${sessionId} on Lab Node ${node.name} may still run.`,
    );
  }
  return stopped;
};

/** One turn from the Session's creation to the Node's final word; its latency ends when the wait does. The Session stops whether the wait finishes, halts or throws, as soon as a Session ID exists, with or without a turn. @param {TurnContext} context */
const runTurn = async (context) => {
  const started = Date.now();
  const created = await createSession(context);
  const { sessionId, turnId } = created;
  if (sessionId === undefined) return resultOf(context, { created });
  /** @type {{ stopped?: boolean; waited?: Waited }} */
  const evidence = {};
  try {
    if (turnId !== undefined) {
      const waited = await waitTurn(context, turnId);
      evidence.waited = {
        ...waited,
        latencyMilliseconds: Date.now() - started,
      };
    }
  } finally {
    evidence.stopped = await stopOrNote(context, sessionId);
  }
  const kept =
    turnId === undefined ? undefined : await keptTurn(context, turnId);
  return resultOf(context, { created, kept, ...evidence });
};

/** Takes turns off a Node's queue one at a time, until the queue is empty or the run halts. @param {Lane} lane @returns {Promise<void>} */
const work = async (lane) => {
  const item = lane.signal.aborted ? undefined : lane.queue.shift();
  if (item === undefined) return;
  const result = await runTurn({ ...lane, item });
  lane.ledger.results.push(result);
  writeLeaf(
    join(lane.ledger.directory, "results.ndjson"),
    `${JSON.stringify(result)}\n`,
    true,
  );
  await work(lane);
};

/** The error for a failed worker, naming everything that may still run. @param {unknown} reason @param {ReadonlyArray<string>} unresolved */
const failureOf = (reason, unresolved) => {
  const error = reason instanceof Error ? reason : new Error(String(reason));
  return unresolved.length === 0
    ? error
    : new Error(`${error.message} Unresolved: ${unresolved.join(" ")}`, {
        cause: error,
      });
};

/** How long a create may look for its receipt, and the clock that measures it. @param {StressInput} input @returns {Receipts} */
const receiptsOf = ({
  clock = realClock,
  receiptWindowMilliseconds = defaultReceiptWindowMilliseconds,
}) => ({ clock, milliseconds: receiptWindowMilliseconds });

/** Runs every Node's workers (`concurrency` per Node) to the end. The first failure halts the others. The run joins them all, each Session has stopped, and then the failure surfaces. @param {Readonly<{ ledger: Ledger; prepared: ReadonlyArray<Readonly<{ node: LabNode; projectId: string }>> }>} load @param {StressInput} input */
const runWorkers = async ({ ledger, prepared }, input) => {
  const { cliAsync, options, signal } = input;
  const receipts = receiptsOf(input);
  const halt = new globalThis.AbortController();
  const joined = globalThis.AbortSignal.any([
    signal ?? halt.signal,
    halt.signal,
  ]);
  /** @type {Array<unknown>} */
  const failures = [];
  await Promise.all(
    prepared.flatMap(({ node, projectId }) => {
      const lane = {
        cli: cliAsync,
        ledger,
        node,
        projectId,
        queue: planTurns(options),
        receipts,
        signal: joined,
      };
      return Array.from({ length: options.concurrency }, () =>
        work(lane).catch((/** @type {unknown} */ error) => {
          failures.push(error);
          halt.abort(error);
        }),
      );
    }),
  );
  if (failures.length > 0) throw failureOf(failures[0], ledger.unresolved);
};

/** Refuses a Node unless its `lab-stress` Connection is the enabled gateway Connection to this run's gateway, since a Connection kept from an earlier run could point anywhere. @param {import("../nodes/cli.mjs").Cli} cli @param {LabNode} node @param {string} gatewayUrl */
const assertOfflineConnection = (cli, node, gatewayUrl) => {
  const shown = cli(node, ["connection", "show", connectionName]);
  const connection = pick(shown.value, "result", "result", "connection");
  if (
    shown.status !== 0 ||
    pick(connection, "name") !== connectionName ||
    pick(connection, "executor") !== "gateway" ||
    pick(connection, "state") !== "enabled" ||
    pick(connection, "gateway", "baseUrl") !== gatewayUrl
  ) {
    throw new Error(
      `Lab Node ${node.name}: Connection ${connectionName} is not the enabled gateway Connection to ${gatewayUrl}.`,
    );
  }
};

/** Adds the offline gateway Connection (a repeat replays), then checks it. @param {import("../nodes/cli.mjs").Cli} cli @param {LabNode} node @param {string} gatewayUrl */
const connectOffline = (cli, node, gatewayUrl) => {
  const login = cli(
    node,
    [
      "login",
      "gateway",
      "--name",
      connectionName,
      "--base-url",
      gatewayUrl,
      "--api-key-stdin",
      "--max-sessions",
      String(caps.concurrency),
      "--command-id",
      `lab-stress-${node.profile}`,
    ],
    { input: offlineKey },
  );
  if (login.status !== 0) {
    throw new Error(`Lab Node ${node.name}: login ${failure(login)}`);
  }
  assertOfflineConnection(cli, node, gatewayUrl);
};

/** Connects the Node to the offline gateway, approves Codex and registers the fixture; returns the Project ID. @param {Readonly<{ cli: import("../nodes/cli.mjs").Cli; gatewayUrl: string; node: LabNode; root: string }>} setup */
export const prepareNode = ({ cli, gatewayUrl, node, root }) => {
  connectOffline(cli, node, gatewayUrl);
  const approved = approveIntegration(cli, node, "codex");
  if (approved.startsWith("blocked")) {
    throw new Error(`Lab Node ${node.name}: ${approved}`);
  }
  const project = registerFixture(cli, node, ensureFixture(root, node));
  if ("reason" in project) {
    throw new Error(`Lab Node ${node.name}: ${project.reason}`);
  }
  return { node, projectId: project.projectId };
};

/** Runs the work with the gateway up; returns its value and the gateway's request counts after it closed. The gateway closes when the work ends, by return or by throw. @template T @param {number} port @param {(url: string) => Promise<T>} work */
export const withGateway = async (port, work) => {
  const gateway = await startGateway({ port });
  try {
    const value = await work(gateway.url);
    return { counts: await gateway.stop(), value };
  } catch (error) {
    await gateway.stop();
    throw error;
  }
};

/** A run ID: the start time and a random suffix, so two runs never share a folder or a command ID. @param {string} startedAt An ISO time. */
export const runIdOf = (startedAt) =>
  `${startedAt.replaceAll(/[:.]/gu, "-")}-${randomBytes(4).toString("hex")}`;

/** Creates the run's folder and writes its plan before anything starts. The run ID is the start time and a random suffix, so two runs never share a folder or a command ID. @param {StressInput} input @param {Readonly<{ startedAt: string; workload: Workload }>} plan @returns {Started} */
const startRun = ({ nodes, root }, { startedAt, workload }) => {
  const run = runIdOf(startedAt);
  const directory = join(root, ".artifacts", "lab", "stress", run);
  makeDirectory(root, directory);
  const manifest = {
    bounds: workload,
    cleanup: "pnpm dev:lab down --purge",
    deadline,
    nodes: nodes.map(({ name, profile }) => ({ name, profile })),
    run,
    scenario: "stress",
    schemaVersion: 1,
    startedAt,
  };
  writeManifest(directory, manifest);
  return { directory, manifest, run };
};

/** The latency of each completed turn. @param {ReadonlyArray<TurnResult>} results */
const completedLatencies = (results) =>
  results.flatMap(({ latencyMilliseconds, outcome }) =>
    outcome === "completed" && latencyMilliseconds !== undefined
      ? [latencyMilliseconds]
      : [],
  );

/** The one summary of a run; the manifest carries it. @param {Readonly<{ counts: unknown; interrupted: boolean; ledger: Ledger; leftovers: Leftovers; wallMilliseconds: number; watch: Watch }>} run @returns {Summary} */
const summaryOf = ({
  counts,
  interrupted,
  ledger,
  leftovers,
  wallMilliseconds,
  watch,
}) => {
  const { results, unresolved } = ledger;
  const settled = results.filter(({ outcome }) =>
    terminalOutcome.test(outcome),
  );
  return {
    gateway: counts,
    interrupted,
    latency: latencySummary(completedLatencies(results)),
    leftovers,
    nodes: usageOf(watch),
    observation: [...watch.problems],
    outcomes: tally(results.map(({ outcome }) => outcome)),
    settled: settled.length,
    turns: results.length,
    turnsPerMinute: (settled.length * 60_000) / Math.max(1, wallMilliseconds),
    unexpected: results.filter(({ unexpected }) => unexpected).length,
    unresolved,
    wallMilliseconds,
  };
};

/** Opens the gateway, readies each Node against it, then loads all the Nodes at once under watch. Returns the requests the gateway served and the load's wall time. @param {StressInput} input @param {Ledger} ledger @param {Watch} watch */
const load = async (input, ledger, watch) => {
  const { cli, gatewayPort, nodes, root, sampleMilliseconds } = input;
  const { counts, value } = await withGateway(
    gatewayPort,
    async (gatewayUrl) => {
      const prepared = nodes.map((node) =>
        prepareNode({ cli, gatewayUrl, node, root }),
      );
      const begun = Date.now();
      await watching(
        watch,
        sampleMilliseconds ?? defaultSampleMilliseconds,
        () => runWorkers({ ledger, prepared }, input),
      );
      return Date.now() - begun;
    },
  );
  return { counts, wallMilliseconds: value };
};

/** @param {Summary} summary */
const hasProblems = (summary) =>
  summary.interrupted ||
  summary.unexpected > 0 ||
  summary.unresolved.length > 0 ||
  summary.observation.length > 0 ||
  Object.values(summary.leftovers).some((found) => found.length > 0);

/** Writes the snapshot and the final manifest; returns the run's verdict. @param {Readonly<{ base: import("../../../metrics/snapshot/index.mjs").Snapshot | undefined; finishedAt: string; results: ReadonlyArray<TurnResult>; root: string; started: Started; summary: Summary }>} run @returns {StressResult} */
const finishRun = ({ base, finishedAt, results, root, started, summary }) => {
  const { directory, manifest, run } = started;
  const snapshot = createSnapshot({
    measurements: measurementsOf(completedLatencies(results), summary),
    root,
    suites: ["lab"],
  });
  writeLeaf(
    join(directory, "snapshot.json"),
    `${JSON.stringify(snapshot, undefined, 2)}\n`,
    false,
  );
  writeManifest(directory, {
    ...manifest,
    commit: snapshot.source.revision,
    finishedAt,
    summary,
  });
  return {
    comparison:
      base === undefined
        ? undefined
        : compareSnapshots({ base, head: snapshot, mode: "stored" }),
    directory,
    failed: hasProblems(summary),
    run,
    summary,
  };
};

/** Loads the Nodes under watch, waits for their leftovers to settle, and sums the run up. @param {StressInput} input @param {Started} started */
const measureRun = async (input, started) => {
  const { nodes, settleMilliseconds, signal, system = hostSystem } = input;
  /** @type {Watch} */
  const watch = {
    nodes,
    observed: new Map(),
    problems: new Set(),
    system,
    usage: new Map(),
  };
  const before = readHost(watch);
  /** @type {Ledger} */
  const ledger = {
    directory: started.directory,
    results: [],
    run: started.run,
    unresolved: [],
  };
  const loaded = await load(input, ledger, watch);
  const leftovers = await settle(
    { before, watch },
    settleMilliseconds ?? defaultSettleMilliseconds,
  );
  const interrupted = signal?.aborted === true;
  return {
    results: ledger.results,
    summary: summaryOf({ ...loaded, interrupted, ledger, leftovers, watch }),
  };
};

/**
 * Runs the load on the lab Nodes and writes `.artifacts/lab/stress/<run>/`:
 * manifest.json, results.ndjson (a line per turn) and snapshot.json. When a
 * worker fails or the signal aborts, nothing new starts, the run joins every
 * worker and stops every Session, and then the gateway closes.
 * @param {StressInput} input @returns {Promise<StressResult>}
 */
export const runStress = async (input) => {
  const { nodes, options, root } = input;
  const workload = workloadOf(options, nodes.length);
  const base =
    options.baseline === undefined
      ? undefined
      : readBaseline(options.baseline, workload);
  const now = input.now ?? (() => new Date());
  const started = startRun(input, { startedAt: now().toISOString(), workload });
  const { results, summary } = await measureRun(input, started);
  return finishRun({
    base,
    finishedAt: now().toISOString(),
    results,
    root,
    started,
    summary,
  });
};

/** The run in brief: the headline numbers, then each problem on its own line. @param {StressResult} result */
export const describeStress = ({ directory, run, summary }) => {
  const ms = (/** @type {number | undefined} */ value) =>
    value === undefined ? "n/a" : `${String(value)} ms`;
  return [
    `Stress ${run}: ${String(summary.turns)} turns, ${String(summary.settled)} settled, ${String(summary.unexpected)} unexpected${summary.interrupted ? ", interrupted" : ""}; p50 ${ms(summary.latency.p50)}, p95 ${ms(summary.latency.p95)}, p99 ${ms(summary.latency.p99)}; ${summary.turnsPerMinute.toFixed(1)} turns/min; outcomes ${JSON.stringify(summary.outcomes)}; leftovers ${JSON.stringify(summary.leftovers)}. Evidence: ${directory}`,
    ...summary.observation,
    ...summary.unresolved,
  ].join("\n");
};
