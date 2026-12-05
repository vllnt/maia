import { parseArgs } from "node:util";

import { nearestRank } from "../../metrics/statistics/index.mjs";

import { descendantPids, identityOf } from "./stress.mjs";

/**
 * The pure half of `pnpm dev:lab scenario soak`: its flags, its seeded choice
 * of actions, and the rules that turn timed calls and health samples into
 * statistics and alerts. soak.mjs runs them against the lab Nodes.
 */

/** @typedef {import("./stress.mjs").ProcessRow} ProcessRow */
/** @typedef {"archive" | "create" | "events" | "fork" | "goal" | "interrupt" | "list" | "pr" | "queue" | "resume" | "routine" | "sendNow" | "sendQueue" | "stop"} ActionName */
/** @typedef {Readonly<{ kind: "kill" | "restart" | "update"; minute: number; node?: string }>} Fault */
/** @typedef {Readonly<{ faults: ReadonlyArray<Fault>; growthSamples: number; maxLoadPerCpu?: number; minutes: number; out?: string; pace: number; projects: ReadonlyArray<string>; seed: number; stuckMinutes: number }>} SoakOptions */
/** @typedef {"failure" | "fault" | "ok" | "refusal"} Outcome */
/** @typedef {Readonly<{ action: string; code?: string | undefined; exit: number; message?: string | undefined; ms: number; node: string; op: string; outcome: Outcome; sessionId?: string | undefined; t: string; turnId?: string | undefined }>} ActionRecord */
/** @typedef {Readonly<{ count: number; p50?: number; p95?: number }>} Percentiles */
/** @typedef {Percentiles & Readonly<{ failures: Readonly<Record<string, number>>; faults: number; ok: number; refusals: Readonly<Record<string, number>> }>} ActionStats */
/** @typedef {Readonly<{ metric: string; threshold: number }>} GrowthRule */
/** @typedef {Readonly<{ first: number; last: number; metric: string }>} Growth */
/** @typedef {Readonly<{ command: string; pid: number; ppid: number }>} CommandRow */
/** @typedef {Readonly<{ descendants: ReadonlySet<string>; tempEntries: number }>} Baseline */
/** @typedef {Readonly<{ archivedAt?: number | undefined }>} CodingSession */
/** @typedef {Readonly<{ kind: string; severity: "error" | "warn" }>} Finding */

const mebibyte = 1024 * 1024;

/** The actions of a working day and how often each comes up. @type {Readonly<Record<ActionName, number>>} */
export const actionWeights = {
  archive: 1,
  create: 6,
  events: 3,
  fork: 1,
  goal: 2,
  interrupt: 2,
  list: 3,
  pr: 1,
  queue: 3,
  resume: 2,
  routine: 1,
  sendNow: 3,
  sendQueue: 5,
  stop: 2,
};

/** How far a metric may grow across the window before the soak raises an alert. */
export const growthRules = /** @type {ReadonlyArray<GrowthRule>} */ ([
  { metric: "rssBytes", threshold: 64 * mebibyte },
  { metric: "fds", threshold: 64 },
  { metric: "threads", threshold: 16 },
  { metric: "descendants", threshold: 8 },
  { metric: "dbBytes", threshold: 64 * mebibyte },
  { metric: "walBytes", threshold: 32 * mebibyte },
  { metric: "runtimeEntries", threshold: 16 },
  { metric: "tempEntries", threshold: 16 },
]);

/**
 * How long the Node keeps an archived Session's worktree, plus its pruning
 * interval: services/node/src/session/worktree/policy.ts prunes an archive
 * one hour after it, every five minutes.
 */
export const worktreeWindowMilliseconds = 65 * 60_000;

/** How long a fault's recovery may take to show a success of the actor's own. */
export const recoveryWaitMilliseconds = 180_000;

/**
 * The codes the Node gives by design when a seeded step meets a Session at a
 * bad moment: busy, gone, at a cap, or changed since the soak read it. Any
 * other code, and a call with none, counts as a failure.
 */
export const expectedRefusals = new Set([
  "already_running",
  "goal_budget_exhausted",
  "held",
  "host_authority_disabled",
  "mailbox_saturated",
  "not_found",
  "resource_not_found",
  "revision_conflict",
  "routine_busy",
  "routine_not_active",
  "saturated",
  "session_command_refused",
  "session_detached",
  "session_paused",
  "storage_conflict",
  "turn_not_queued",
  "turn_queue_full",
]);

/** The turn states that end a turn, and the two of them that mean the Node lost or failed the turn. */
const endedTurnStates = new Set([
  "completed",
  "failed",
  "gone",
  "interrupted",
  "outcome-unknown",
]);
const badEndings = new Set(["failed", "outcome-unknown"]);

/** @param {string} name @param {string} value @param {Readonly<{ high: number; low: number; whole?: boolean }>} bounds */
const numberFlag = (name, value, { high, low, whole = false }) => {
  const number = Number(value);
  if (
    !Number.isFinite(number) ||
    number < low ||
    number > high ||
    (whole && !Number.isInteger(number))
  ) {
    throw new RangeError(
      `--${name} must be a ${whole ? "whole " : ""}number from ${String(low)} to ${String(high)}.`,
    );
  }
  return number;
};

const faultPattern =
  /^(?:(restart|kill)@(\d+(?:\.\d+)?):([1-4])|update@(\d+(?:\.\d+)?))$/u;

/** One `--faults` entry. @param {string} entry @param {number} minutes @returns {Fault} */
const parseFault = (entry, minutes) => {
  const match = faultPattern.exec(entry.trim());
  if (match === null) {
    throw new Error(
      `--faults takes restart@<minute>:<node>, kill@<minute>:<node> or update@<minute>, comma-separated; got "${entry}".`,
    );
  }
  const [, kind, at, node = "", updateAt] = match;
  const minute = Number(updateAt ?? at);
  if (minute <= 0 || minute >= minutes) {
    throw new RangeError(
      `--faults: minute ${String(minute)} must fall inside the ${String(minutes)}-minute run.`,
    );
  }
  return kind === "kill" || kind === "restart"
    ? { kind, minute, node }
    : { kind: "update", minute };
};

/** `restart@4:2,kill@7:3,update@30`: what happens at which minute of the run, to which Node, in time order. @param {string} value @param {number} minutes */
export const parseFaults = (value, minutes) =>
  value
    .split(",")
    .map((entry) => parseFault(entry, minutes))
    .toSorted((left, right) => left.minute - right.minute);

/** @param {ReadonlyArray<string>} arguments_ */
const soakFlags = (arguments_) =>
  parseArgs({
    allowPositionals: false,
    args: [...arguments_],
    options: {
      faults: { type: "string" },
      ["growth-samples"]: { type: "string" },
      ["max-load-per-cpu"]: { type: "string" },
      minutes: { type: "string" },
      out: { type: "string" },
      pace: { type: "string" },
      project: { multiple: true, type: "string" },
      seed: { type: "string" },
      ["stuck-minutes"]: { type: "string" },
    },
    strict: true,
  }).values;

/** The flags without a default. @param {Readonly<{ load?: string | undefined; out?: string | undefined }>} values */
const optionalFlags = ({ load, out }) => ({
  ...(load === undefined
    ? {}
    : {
        maxLoadPerCpu: numberFlag("max-load-per-cpu", load, {
          high: 1000,
          low: 0.1,
        }),
      }),
  ...(out === undefined ? {} : { out }),
});

/** Reads a number flag of the parsed values, or its default. @param {Readonly<Record<string, unknown>>} values */
const flagsOf =
  (values) =>
  /** @param {string} name @param {string} fallback @param {Readonly<{ high: number; low: number; whole?: boolean }>} bounds */
  (name, fallback, bounds) => {
    const given = values[name];
    return numberFlag(
      name,
      typeof given === "string" ? given : fallback,
      bounds,
    );
  };

/** The soak flags, each within its bounds. @param {ReadonlyArray<string>} arguments_ @returns {SoakOptions} */
export const parseSoakOptions = (arguments_) => {
  const values = soakFlags(arguments_);
  const minutes = numberFlag("minutes", values.minutes ?? "60", {
    high: 1440,
    low: 1,
  });
  const flag = flagsOf(values);
  return {
    faults:
      values.faults === undefined ? [] : parseFaults(values.faults, minutes),
    growthSamples: flag("growth-samples", "15", {
      high: 240,
      low: 3,
      whole: true,
    }),
    minutes,
    ...optionalFlags({ load: values["max-load-per-cpu"], out: values.out }),
    pace: flag("pace", "20", { high: 600, low: 1 }),
    projects: values.project ?? [],
    seed: flag("seed", "1", { high: 2 ** 32 - 1, low: 0, whole: true }),
    stuckMinutes: flag("stuck-minutes", "5", { high: 120, low: 1 }),
  };
};

/** A seeded generator of numbers in [0, 1) (mulberry32), so a seed replays the same choices. @param {number} seed */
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

/** One name, picked in proportion to its weight; undefined when nothing has weight. @template {string} T @param {() => number} random @param {ReadonlyArray<readonly [T, number]>} entries @returns {T | undefined} */
export const weightedChoice = (random, entries) => {
  const weighted = entries.filter(([, weight]) => weight > 0);
  const total = weighted.reduce((sum, [, weight]) => sum + weight, 0);
  const target = random() * total;
  const bounds = weighted.reduce(
    (state, [name, weight]) => [
      ...state,
      { name, upTo: (state.at(-1)?.upTo ?? 0) + weight },
    ],
    /** @type {Array<{ name: T; upTo: number }>} */ ([]),
  );
  return (bounds.find(({ upTo }) => target < upTo) ?? bounds.at(-1))?.name;
};

/** Nearest-rank p50 and p95. @param {ReadonlyArray<number>} values @returns {Percentiles} */
export const percentiles = (values) => {
  if (values.length === 0) return { count: 0 };
  const sorted = values.toSorted((left, right) => left - right);
  return {
    count: sorted.length,
    p50: nearestRank(sorted, 0.5),
    p95: nearestRank(sorted, 0.95),
  };
};

/**
 * How a call ended: ok; a fault, any answer but ok while a planned fault holds
 * the Node; a refusal, one of the expected codes; or a failure, any other code
 * or none.
 * @param {Readonly<{ code?: string | undefined; exit: number; planned?: boolean }>} call
 * @returns {Outcome}
 */
export const classify = ({ code, exit, planned = false }) => {
  if (exit === 0) return "ok";
  if (planned) return "fault";
  return code !== undefined && expectedRefusals.has(code)
    ? "refusal"
    : "failure";
};

/** An error message as the run files keep it: the home folder as `$HOME`, at most 200 characters. @param {string} message @param {string} home */
export const redactMessage = (message, home) =>
  (home === "" ? message : message.replaceAll(home, "$HOME")).slice(0, 200);

/** @param {ReadonlyArray<string>} values @returns {Readonly<Record<string, number>>} */
export const tally = (values) =>
  values.reduce(
    (counts, value) => ({ ...counts, [value]: (counts[value] ?? 0) + 1 }),
    /** @type {Record<string, number>} */ ({}),
  );

/** @param {ReadonlyArray<ActionRecord>} records @param {Outcome} outcome */
const codesOf = (records, outcome) =>
  tally(
    records
      .filter((record) => record.outcome === outcome)
      .map(({ code }) => code ?? "none"),
  );

/** What the calls of one window say: their count, p50 and p95, and the codes of failures and refusals. @param {ReadonlyArray<ActionRecord>} records @returns {ActionStats} */
export const actionStats = (records) => ({
  ...percentiles(records.map(({ ms }) => ms)),
  failures: codesOf(records, "failure"),
  faults: records.filter(({ outcome }) => outcome === "fault").length,
  ok: records.filter(({ outcome }) => outcome === "ok").length,
  refusals: codesOf(records, "refusal"),
});

/**
 * Whether a metric grows across the last `samples` values: each value of the
 * later half above each of the earlier half, and the last more than
 * `threshold` above the first. A sawtooth with no net growth, or one spike,
 * raises nothing.
 * @param {ReadonlyArray<number>} values @param {Readonly<{ samples: number; threshold: number }>} rule
 */
export const isRising = (values, { samples, threshold }) => {
  if (values.length < samples) return false;
  const window = values.slice(-samples);
  const half = Math.floor(samples / 2);
  const earlier = window.slice(0, half);
  const later = window.slice(samples - half);
  return (
    Math.min(...later) > Math.max(...earlier) &&
    (window.at(-1) ?? 0) - (window[0] ?? 0) > threshold
  );
};

/** The metrics that grow across one Node's samples since its process last changed. @param {ReadonlyArray<Readonly<Record<string, unknown>>>} samples @param {Readonly<{ rules?: ReadonlyArray<GrowthRule>; samples: number }>} options @returns {ReadonlyArray<Growth>} */
export const growthFindings = (
  samples,
  { rules = growthRules, samples: count },
) =>
  rules.flatMap(({ metric, threshold }) => {
    const values = samples
      .map((sample) => sample[metric])
      .filter((value) => typeof value === "number");
    return isRising(values, { samples: count, threshold })
      ? [{ first: values.at(-count) ?? 0, last: values.at(-1) ?? 0, metric }]
      : [];
  });

/** @param {ReadonlyArray<number>} values */
const median = (values) =>
  nearestRank(
    values.toSorted((left, right) => left - right),
    0.5,
  );

/**
 * Growth across a whole segment, the samples since the Node's process last
 * changed: the median of its last quarter above the median of its first
 * quarter by more than the threshold. It finds a leak too slow for the window
 * rule of `growthFindings`, from `fewest` samples on.
 * @param {ReadonlyArray<Readonly<Record<string, unknown>>>} samples @param {Readonly<{ fewest: number; rules?: ReadonlyArray<GrowthRule> }>} options @returns {ReadonlyArray<Growth>}
 */
export const segmentGrowth = (samples, { fewest, rules = growthRules }) =>
  rules.flatMap(({ metric, threshold }) => {
    const values = samples
      .map((sample) => sample[metric])
      .filter((value) => typeof value === "number");
    const quarter = Math.floor(values.length / 4);
    if (values.length < Math.max(fewest, 4)) return [];
    const first = median(values.slice(0, quarter));
    const last = median(values.slice(-quarter));
    return last - first > threshold ? [{ first, last, metric }] : [];
  });

/** The cursors missing from one page of a Session's events read after `after`: the page must continue at after + 1 with no hole. @param {number} after @param {ReadonlyArray<number>} cursors @returns {ReadonlyArray<number>} */
export const seqGaps = (after, cursors) =>
  cursors.reduce(
    (state, cursor) => ({
      expected: cursor + 1,
      missing: [
        ...state.missing,
        ...Array.from(
          { length: Math.max(0, cursor - state.expected) },
          (_, index) => state.expected + index,
        ),
      ],
    }),
    { expected: after + 1, missing: /** @type {ReadonlyArray<number>} */ ([]) },
  ).missing;

/** The turns that have run longer than the threshold, each first seen running at its `since`. @param {ReadonlyMap<string, Readonly<{ sessionId: string; since: number }>>} running @param {Readonly<{ now: number; thresholdMilliseconds: number }>} check */
export const stuckTurns = (running, { now, thresholdMilliseconds }) =>
  [...running]
    .filter(([, { since }]) => now - since > thresholdMilliseconds)
    .map(([turnId, { sessionId, since }]) => ({
      runningMilliseconds: now - since,
      sessionId,
      turnId,
    }));

/**
 * How a turn's latest state reads: open while it waits or runs; ended; or an
 * alert when the Node failed it or lost its outcome and neither a planned
 * fault nor the soak's own stop or interrupt explains it.
 * @param {Readonly<{ excused: boolean; state: string }>} turn @returns {"alert" | "ended" | "open"}
 */
export const turnEnding = ({ excused, state }) => {
  if (!endedTurnStates.has(state)) return "open";
  return badEndings.has(state) && !excused ? "alert" : "ended";
};

/** The alerts a fault's recovery calls for: no ready Node within the wait, or no success of the actor's own after it while the run went on. @param {Readonly<{ firstSuccessMilliseconds?: number | undefined; readyMilliseconds?: number | undefined; runEnded?: boolean }>} recovered @returns {ReadonlyArray<Finding>} */
export const recoveryAlerts = ({
  firstSuccessMilliseconds,
  readyMilliseconds,
  runEnded = false,
}) => [
  ...(readyMilliseconds === undefined
    ? [{ kind: "fault-not-ready", severity: /** @type {const} */ ("error") }]
    : []),
  ...(firstSuccessMilliseconds === undefined && !runEnded
    ? [{ kind: "fault-no-success", severity: /** @type {const} */ ("error") }]
    : []),
];

/** Whether a command line runs the lab Node of this profile, and not another Node or process that took its pid. @param {string} command @param {string} profile */
export const isLabNodeCommand = (command, profile) => {
  const parts = command.trim().split(/\s+/u);
  const flag = parts.indexOf("--profile");
  return (
    parts.some((part) => part.endsWith("maia-node.mjs")) &&
    flag !== -1 &&
    parts[flag + 1] === profile
  );
};

/** The suspects of this round that the round before saw as well: a process a Node reaps between two rounds drops out. @param {ReadonlySet<string>} previous @param {ReadonlyArray<string>} current */
export const confirmedSuspects = (previous, current) =>
  current.filter((key) => previous.has(key));

/** How a Node's process changed between two samples: unchanged, planned (a pid the soak started itself), or a crash. @param {Readonly<{ pid?: number | undefined; plannedPids: ReadonlySet<number>; previousPid?: number | undefined }>} change @returns {"crash" | "planned" | "same"} */
export const classifyExit = ({ pid, plannedPids, previousPid }) => {
  if (pid === previousPid) return "same";
  return pid !== undefined && plannedPids.has(pid) ? "planned" : "crash";
};

/** The identities seen below a Node that still run and no longer sit below any current Node. @param {ReadonlyArray<ProcessRow>} rows @param {ReadonlySet<string>} seen @param {ReadonlyArray<number>} roots */
export const orphansOf = (rows, seen, roots) => {
  const below = new Set(descendantPids(rows, roots));
  return rows
    .filter(
      (row) =>
        seen.has(identityOf(row)) &&
        !below.has(row.pid) &&
        !roots.includes(row.pid),
    )
    .map((row) => identityOf(row));
};

/** Processes the init process adopted whose command runs from one of the lab's paths, other than the Nodes. @param {ReadonlyArray<CommandRow>} rows @param {Readonly<{ markers: ReadonlyArray<string>; nodes: ReadonlyArray<number> }>} lab */
export const strayProcesses = (rows, { markers, nodes }) =>
  rows.filter(
    ({ command, pid, ppid }) =>
      ppid === 1 &&
      !nodes.includes(pid) &&
      markers.some((marker) => command.includes(marker)),
  );

/** `ps -axo pid=,ppid=,command=` rows. @param {string} output @returns {ReadonlyArray<CommandRow>} */
export const parseCommands = (output) =>
  output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    return match === null
      ? []
      : [
          {
            command: match[3] ?? "",
            pid: Number(match[1]),
            ppid: Number(match[2]),
          },
        ];
  });

/** The GitHub `owner/name` of a remote URL, or undefined for any other host. @param {string} url */
export const githubRepository = (url) =>
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/u.exec(
    url.trim(),
  )?.[1];

/** The prompt of a soak turn; the gateway holds its reply for the marked time. @param {Readonly<{ delayMilliseconds: number; label: string }>} turn */
export const soakPrompt = ({ delayMilliseconds, label }) =>
  `Reply with one short sentence. ${label} maia-soak-delay=${String(delayMilliseconds)}`;

/**
 * The worktrees the run's coding Sessions may hold now: one for each create
 * in flight, each coding Session not archived, and each archived within the
 * prune window, since the Node prunes a worktree an hour after the archive.
 * @param {Readonly<{ coding: ReadonlyArray<CodingSession>; inFlight: number; now: number }>} sessions
 */
export const allowedWorktrees = ({ coding, inFlight, now }) =>
  inFlight +
  coding.filter(
    ({ archivedAt }) =>
      archivedAt === undefined ||
      now - archivedAt <= worktreeWindowMilliseconds,
  ).length;

/** The worktrees beyond the baseline and the allowance. @param {Readonly<{ allowed: number; baseline: number; count: number }>} worktrees */
export const excessWorktrees = ({ allowed, baseline, count }) =>
  Math.max(0, count - baseline - allowed);

/** What the run left below a Node and in its Session temporary folder beyond its baseline. @param {Baseline} before @param {Baseline} after */
export const leftoversOf = (before, after) => ({
  processes: [...after.descendants].filter(
    (identity) => !before.descendants.has(identity),
  ),
  tempEntries: Math.max(0, after.tempEntries - before.tempEntries),
});

/** A `--project` path for one Node: `{node}` becomes the Node's name, so each Node can work in its own clone. @param {string} given @param {string} node */
export const projectPathOf = (given, node) => given.replaceAll("{node}", node);
