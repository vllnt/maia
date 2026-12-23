import { parseArgs } from "node:util";

import { nearestRank } from "../../../metrics/statistics/index.mjs";

import { descendantPids, identityOf, latencySummary } from "./stress.mjs";

/** The pure half of `pnpm dev:lab scenario soak`: its flags and the rules that turn calls and health samples into alerts. */

/** @typedef {import("./stress.mjs").ProcessRow} ProcessRow */
/** @typedef {Readonly<{ kind: "kill" | "restart" | "update"; minute: number; node?: string }>} Fault */
/** @typedef {Readonly<{ faults: ReadonlyArray<Fault>; maxLoadPerCpu?: number; minutes: number; out?: string; pace: number; projects: ReadonlyArray<string>; seed: number }>} SoakOptions */
/** @typedef {"failure" | "fault" | "ok" | "refusal"} Outcome */
/** @typedef {Readonly<Record<string, unknown>>} Sample */

const mebibyte = 1024 * 1024;

/** The samples the growth window spans; the time a turn may stay open before it counts as stuck; the warm-up after a Node (re)start the growth rules skip. */
export const growthSamples = 15;
export const stuckMilliseconds = 5 * 60_000;
export const warmUpMilliseconds = 10 * 60_000;

/** services/node/src/session/worktree/policy.ts prunes an archived Session's worktree an hour after the archive, every five minutes. */
export const worktreeWindowMilliseconds = 65 * 60_000;

/** How far each metric may grow before it raises an alert. */
const growthRules = Object.entries({
  dbBytes: 64 * mebibyte,
  descendants: 8,
  fds: 64,
  rssBytes: 64 * mebibyte,
  runtimeEntries: 16,
  tempEntries: 16,
  threads: 16,
  walBytes: 32 * mebibyte,
});

/** The codes the Node gives by design to a seeded step at a bad moment: busy, gone, at a cap, or changed since the soak read it. Any other code, or none, is a failure. */
const expectedRefusals = new Set(
  "already_running goal_budget_exhausted held host_authority_disabled mailbox_saturated not_found resource_not_found revision_conflict routine_busy routine_not_active saturated session_command_refused session_detached session_paused storage_conflict turn_not_queued turn_queue_full".split(
    " ",
  ),
);
const endedTurns = new Set(
  "completed failed gone interrupted outcome-unknown".split(" "),
);
const badEndings = new Set(["failed", "outcome-unknown"]);

/** @param {string} name @param {string} value @param {readonly [number, number, boolean?]} bounds Low, high, whole. */
const numberFlag = (name, value, [low, high, whole = false]) => {
  const number = Number(value);
  if (number >= low && number <= high && (!whole || Number.isInteger(number)))
    return number;
  const kind = whole ? "whole number" : "number";
  throw new RangeError(
    `--${name} must be a ${kind} from ${String(low)} to ${String(high)}.`,
  );
};

const faultPattern =
  /^(?:(restart|kill)@(\d+(?:\.\d+)?):([1-4])|update@(\d+(?:\.\d+)?))$/u;

/** `restart@4:2,kill@7:3,update@30`, in time order; each minute falls inside the run. @param {string} value @param {number} minutes @returns {ReadonlyArray<Fault>} */
export const parseFaults = (value, minutes) =>
  value
    .split(",")
    .map((entry) => {
      const [, kind, at, node, updateAt] =
        faultPattern.exec(entry.trim()) ?? [];
      if (kind === undefined && updateAt === undefined) {
        throw new Error(
          `--faults takes restart@<minute>:<node>, kill@<minute>:<node> or update@<minute>, comma-separated; got "${entry}".`,
        );
      }
      const minute = Number(updateAt ?? at);
      if (minute <= 0 || minute >= minutes) {
        throw new RangeError(
          `--faults: minute ${String(minute)} must fall inside the ${String(minutes)}-minute run.`,
        );
      }
      return kind === "kill" || kind === "restart"
        ? /** @type {Fault} */ ({ kind, minute, node: node ?? "" })
        : { kind: /** @type {const} */ ("update"), minute };
    })
    .toSorted((left, right) => left.minute - right.minute);

const soakFlags = /** @type {const} */ ({
  faults: { type: "string" },
  ["max-load-per-cpu"]: { type: "string" },
  minutes: { default: "60", type: "string" },
  out: { type: "string" },
  pace: { default: "20", type: "string" },
  project: { multiple: true, type: "string" },
  seed: { default: "1", type: "string" },
});

/** @param {ReadonlyArray<string>} arguments_ @returns {SoakOptions} */
export const parseSoakOptions = (arguments_) => {
  const { values } = parseArgs({ args: [...arguments_], options: soakFlags });
  const { faults, out, pace, project = [], seed } = values;
  const minutes = numberFlag("minutes", values.minutes, [1, 1440]);
  const load = values["max-load-per-cpu"];
  return {
    faults: faults === undefined ? [] : parseFaults(faults, minutes),
    ...(load === undefined
      ? {}
      : { maxLoadPerCpu: numberFlag("max-load-per-cpu", load, [0.1, 1000]) }),
    minutes,
    ...(out === undefined ? {} : { out }),
    pace: numberFlag("pace", pace, [1, 600]),
    projects: project,
    seed: numberFlag("seed", seed, [0, 2 ** 32 - 1, true]),
  };
};

/** A `--project` path for one Node: `{node}` becomes the Node's name, so each Node can work in its own clone. @param {string} given @param {string} node */
export const projectPathOf = (given, node) => given.replaceAll("{node}", node);

/** Numbers in [0, 1) from a seed (mulberry32), so a seed replays the same choices. @param {number} seed */
export const seededRandom = (seed) => {
  const state = { value: seed >>> 0 };
  return () => {
    state.value = (state.value + 1_831_565_813) >>> 0;
    const mixed = Math.imul(
      state.value ^ (state.value >>> 15),
      state.value | 1,
    );
    const spread =
      (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)) ^ mixed;
    return ((spread ^ (spread >>> 14)) >>> 0) / 4_294_967_296;
  };
};

/** One name, picked in proportion to its weight. @template {string} T @param {() => number} random @param {ReadonlyArray<readonly [T, number]>} entries @returns {T | undefined} */
export const weightedChoice = (random, entries) => {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  const target = random() * total;
  const upTo = entries.map((_, index) =>
    entries.slice(0, index + 1).reduce((sum, [, weight]) => sum + weight, 0),
  );
  return entries[upTo.findIndex((end) => target < end)]?.[0];
};

/** ok; a fault while a planned fault holds the Node; a refusal with an expected code; else a failure. @param {Readonly<{ code?: string | undefined; exit: number; planned?: boolean }>} call @returns {Outcome} */
export const classify = ({ code, exit, planned = false }) => {
  if (exit === 0) return "ok";
  if (planned) return "fault";
  return expectedRefusals.has(code ?? "") ? "refusal" : "failure";
};

/** An error message as the run files keep it: the home folder as `$HOME`, at most 200 characters. @param {string} message @param {string} home */
export const redactMessage = (message, home) =>
  (home === "" ? message : message.replaceAll(home, "$HOME")).slice(0, 200);

/** @param {ReadonlyArray<string>} values @returns {Record<string, number>} */
export const tally = (values) =>
  values.reduce(
    (counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }),
    /** @type {Record<string, number>} */ ({}),
  );

/** Latency, and the codes of failures and refusals. @param {ReadonlyArray<Readonly<{ code?: string | undefined; ms: number; outcome: Outcome }>>} records */
export const actionStats = (records) => {
  const of = (/** @type {Outcome} */ outcome) =>
    records.filter((record) => record.outcome === outcome);
  const codes = (/** @type {Outcome} */ outcome) =>
    tally(of(outcome).map(({ code }) => code ?? "none"));
  return {
    ...latencySummary(records.map(({ ms }) => ms)),
    failures: codes("failure"),
    faults: of("fault").length,
    ok: of("ok").length,
    refusals: codes("refusal"),
  };
};

/** @param {ReadonlyArray<number>} values */
const median = (values) =>
  nearestRank(
    values.toSorted((left, right) => left - right),
    0.5,
  );

/**
 * The metrics that grow across one Node process's samples, without the first
 * `warmUpMilliseconds` after it started. `growth`: across the last
 * `growthSamples`, each later-half value tops each earlier-half one and the
 * later half's median beats the earlier half's by the threshold, so a
 * sawtooth, a spike or one low sample raises nothing. `slow-growth`: from
 * twice that count of samples on, the median of the last quarter beats the
 * first quarter's by the threshold.
 * @param {ReadonlyArray<Sample>} samples Each with its ISO time `t`. @param {ReadonlyArray<readonly [string, number]>} [rules]
 */
export const growthFindings = (samples, rules = growthRules) => {
  const from = Date.parse(String(samples[0]?.t)) + warmUpMilliseconds;
  const settled = samples.filter(({ t }) => Date.parse(String(t)) >= from);
  return rules.flatMap(([metric, threshold]) => {
    const values = settled
      .map((sample) => sample[metric])
      .filter((value) => typeof value === "number");
    const window = values.slice(-growthSamples);
    const half = Math.floor(growthSamples / 2);
    const quarter = Math.floor(values.length / 4);
    const [early, late] = [window.slice(0, half), window.slice(-half)];
    const found = (
      /** @type {string} */ kind,
      /** @type {number} */ first,
      /** @type {number} */ last,
    ) => (last - first > threshold ? [{ first, kind, last, metric }] : []);
    const rising =
      window.length === growthSamples && Math.min(...late) > Math.max(...early);
    return [
      ...(rising ? found("growth", median(early), median(late)) : []),
      ...(values.length >= growthSamples * 2
        ? found(
            "slow-growth",
            median(values.slice(0, quarter)),
            median(values.slice(-quarter)),
          )
        : []),
    ];
  });
};

/** The cursors missing from a page of events read after `after`. @param {number} after @param {ReadonlyArray<number>} cursors @returns {ReadonlyArray<number>} */
export const seqGaps = (after, cursors) => {
  const seen = new Set(cursors);
  const length = Math.max(0, ...cursors) - after;
  return Array.from({ length }, (_, index) => after + 1 + index).filter(
    (cursor) => !seen.has(cursor),
  );
};

/** The turns open longer than the stuck time since the soak first saw them. @param {ReadonlyArray<readonly [string, Readonly<{ sessionId: string; since: number }>]>} open @param {number} now */
export const stuckTurns = (open, now) =>
  open
    .filter(([, { since }]) => now - since > stuckMilliseconds)
    .map(([turnId, { sessionId, since }]) => ({
      runningMilliseconds: now - since,
      sessionId,
      turnId,
    }));

/** Whether a turn in this state still waits or runs. @param {string} state */
export const isOpenTurn = (state) => !endedTurns.has(state);

/**
 * Open while it waits or runs; ended; or an alert when the Node failed the
 * turn or lost its outcome and nothing explains it: `explainedAt`, the latest
 * planned stop of its Node or stop, interrupt or archive of its Session by
 * the soak, falls before `from`, the earliest the turn can have started.
 * @param {Readonly<{ explainedAt: number; from: number; state: string }>} turn @returns {"alert" | "ended" | "open"}
 */
export const turnEnding = ({ explainedAt, from, state }) => {
  if (isOpenTurn(state)) return "open";
  return badEndings.has(state) && explainedAt < from ? "alert" : "ended";
};

/**
 * The turns a fork may stop at: a coding Session's newest turn once it
 * completed, since its worktree keeps no earlier checkpoint; any completed
 * turn of another Session.
 * @param {Readonly<{ coding: boolean; completed: ReadonlyArray<string>; latestState?: string | undefined; latestTurnId?: string | undefined }>} session
 */
export const forkTurns = ({ coding, completed, latestState, latestTurnId }) => {
  const newest =
    latestState === "completed" && latestTurnId !== undefined
      ? [latestTurnId]
      : [];
  return coding ? newest : [...new Set([...completed, ...newest])];
};

/** How a Node's process changed: unchanged, planned (a pid a fault started), or a crash. @param {Readonly<{ pid?: number | undefined; plannedPids: ReadonlySet<number>; previousPid?: number | undefined }>} change */
export const classifyExit = ({ pid, plannedPids, previousPid }) => {
  if (pid === previousPid) return "same";
  return pid !== undefined && plannedPids.has(pid) ? "planned" : "crash";
};

/** What a fault's recovery lacks: a ready Node, or a success of the actor's own while the run went on. @param {Readonly<{ firstSuccessMilliseconds?: number | undefined; readyMilliseconds?: number | undefined; runEnded?: boolean }>} recovered */
export const recoveryAlerts = (recovered) => [
  ...(recovered.readyMilliseconds === undefined ? ["fault-not-ready"] : []),
  ...(recovered.firstSuccessMilliseconds === undefined && !recovered.runEnded
    ? ["fault-no-success"]
    : []),
];

/** Whether a command line runs the lab Node of this profile and no other. @param {string} command @param {string} profile */
export const isLabNodeCommand = (command, profile) => {
  const parts = command.trim().split(/\s+/u);
  return (
    parts.some((part) => part.endsWith("maia-node.mjs")) &&
    parts[parts.indexOf("--profile") + 1] === profile
  );
};

/** The identities once seen below a Node that still run and sit below no root now. @param {ReadonlyArray<ProcessRow>} rows @param {ReadonlySet<string>} seen @param {ReadonlyArray<number>} roots */
export const orphansOf = (rows, seen, roots) => {
  const below = new Set([...descendantPids(rows, roots), ...roots]);
  return rows
    .filter((row) => seen.has(identityOf(row)) && !below.has(row.pid))
    .map((row) => identityOf(row));
};

/** Processes the init process adopted whose command runs from a lab path, other than the roots. @param {string} output `ps -axo pid=,ppid=,command=` @param {Readonly<{ markers: ReadonlyArray<string>; roots: ReadonlyArray<number> }>} lab */
export const strayProcesses = (output, { markers, roots }) =>
  output.split("\n").flatMap((line) => {
    const [, pid = "", ppid = "", command = ""] =
      /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line) ?? [];
    return ppid === "1" &&
      !roots.includes(Number(pid)) &&
      markers.some((marker) => command.includes(marker))
      ? [{ command, pid: Number(pid) }]
      : [];
  });

/** The suspects this round shares with the round before; a process a Node reaps between rounds drops out. @param {ReadonlySet<string>} previous @param {ReadonlyArray<string>} current */
export const confirmedSuspects = (previous, current) =>
  current.filter((key) => previous.has(key));

/** The worktrees beyond the baseline and what the run's coding Sessions may hold: one per create in flight, per Session not archived, and per Session archived within the prune window. @param {Readonly<{ baseline: number; coding: ReadonlyArray<Readonly<{ archivedAt?: number | undefined }>>; count: number; inFlight: number; now: number }>} worktrees */
export const excessWorktrees = ({ baseline, coding, count, inFlight, now }) => {
  const held = coding.filter(
    ({ archivedAt }) =>
      archivedAt === undefined ||
      now - archivedAt <= worktreeWindowMilliseconds,
  );
  return Math.max(0, count - baseline - inFlight - held.length);
};
