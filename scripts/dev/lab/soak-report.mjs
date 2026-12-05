import console from "node:console";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../environment.mjs";

import {
  actionStats,
  classify,
  classifyExit,
  growthFindings,
  recoveryAlerts,
  recoveryWaitMilliseconds,
  segmentGrowth,
  tally,
  turnEnding,
} from "./soak-rules.mjs";

/**
 * `node scripts/dev/lab/soak-report.mjs <run dir> [--json]` reads a soak
 * run's files after the fact, a run in progress included, and recomputes with
 * the rules of soak-rules.mjs a health table per Node and a list of alerts. A
 * run from before a field existed reads as far as its files allow: what it
 * lacks stays out of the report, and a note says so.
 */

/** @typedef {Readonly<Record<string, unknown>>} Line */
/** @typedef {Readonly<{ first: number; last: number; peak: number }>} Span */
/** @typedef {Readonly<{ kind: string; node: string; severity: string } & Readonly<Record<string, unknown>>>} ReportAlert */
/** @typedef {Readonly<{ actions: ReadonlyArray<Line>; alerts: ReadonlyArray<Line>; faults: ReadonlyArray<Line>; health: ReadonlyArray<Line>; manifest: Line; turns: ReadonlyArray<Line> }>} RunFiles */
/** @typedef {Readonly<{ actions: import("./soak-rules.mjs").ActionStats; name: string; samples: number; spans: Readonly<Record<string, Span | undefined>>; turnEnds?: unknown }>} NodeReport */
/** @typedef {Readonly<{ alerts: ReadonlyArray<ReportAlert>; nodes: ReadonlyArray<NodeReport>; notes: ReadonlyArray<string>; schemaVersion: number }>} Report */

const ownActions = new Set(["cleanup", "fault", "sample"]);
const metrics = [
  "rssBytes",
  "fds",
  "threads",
  "descendants",
  "dbWalBytes",
  "tempEntries",
  "worktrees",
];

/** The kinds the run files hold no evidence to recompute; the report carries them over as the run recorded them. */
const carriedKinds = new Set([
  "harness",
  "leftover",
  "lost-events",
  "orphan",
  "stuck-turn",
]);

/** The objects of an NDJSON text; a line that does not parse, such as a line the run is still writing, drops out. @param {string} text @returns {ReadonlyArray<Line>} */
export const parseLines = (text) =>
  text.split("\n").flatMap((line) => {
    try {
      const value = /** @type {unknown} */ (JSON.parse(line));
      return value !== null &&
        typeof value === "object" &&
        !Array.isArray(value)
        ? [/** @type {Line} */ (value)]
        : [];
    } catch {
      return [];
    }
  });

/** A call's outcome under the current rules; a planned fault stays one. @param {Line} record @returns {import("./soak-rules.mjs").Outcome} */
export const reclassify = (record) =>
  record.outcome === "fault"
    ? "fault"
    : classify({
        code: typeof record.code === "string" ? record.code : undefined,
        exit: Number(record.exit),
      });

/** A Node's samples cut where its process changed, each part one process. @param {ReadonlyArray<Line>} samples @returns {ReadonlyArray<ReadonlyArray<Line>>} */
export const segmentsOf = (samples) =>
  samples.reduce((segments, sample) => {
    const last = segments.at(-1);
    if (last === undefined || last[0]?.pid !== sample.pid) {
      return [...segments, [sample]];
    }
    last.push(sample);
    return segments;
  }, /** @type {Array<Array<Line>>} */ ([]));

/** First, last and peak of a metric across samples. @param {ReadonlyArray<Line>} samples @param {string} metric @returns {Span | undefined} */
export const spanOf = (samples, metric) => {
  const values = samples
    .map((sample) => sample[metric])
    .filter((value) => typeof value === "number");
  return values.length === 0
    ? undefined
    : {
        first: values[0] ?? 0,
        last: values.at(-1) ?? 0,
        peak: Math.max(...values),
      };
};

/** A sample with the database and its write-ahead log as one figure. @param {Line} sample @returns {Line} */
const withDatabase = (sample) =>
  typeof sample.dbBytes === "number" && typeof sample.walBytes === "number"
    ? { ...sample, dbWalBytes: sample.dbBytes + sample.walBytes }
    : sample;

/** @param {ReadonlyArray<Line>} lines @param {string} node */
const ofNode = (lines, node) => lines.filter((line) => line.node === node);

/** The turn ends of a Node: from turns.ndjson, else the count its last sample carried, else unknown. @param {RunFiles} files @param {string} node */
const turnEndsOf = (files, node) => {
  const turns = ofNode(files.turns, node);
  if (turns.length > 0) return tally(turns.map(({ state }) => String(state)));
  return ofNode(files.health, node).findLast(({ turnEnds }) => turnEnds)
    ?.turnEnds;
};

/** One Node's health and calls, its calls classified again and the soak's own calls left out. @param {RunFiles} files @param {string} node @returns {NodeReport} */
export const nodeReport = (files, node) => {
  const samples = ofNode(files.health, node).map((sample) =>
    withDatabase(sample),
  );
  const records = ofNode(files.actions, node)
    .filter(({ action }) => !ownActions.has(String(action)))
    .map((record) => ({
      ms: Number(record.ms),
      outcome: reclassify(record),
      ...(typeof record.code === "string" ? { code: record.code } : {}),
    }));
  return {
    actions: actionStats(/** @type {never} */ (records)),
    name: node,
    samples: samples.length,
    spans: Object.fromEntries(
      metrics.map((metric) => [metric, spanOf(samples, metric)]),
    ),
    turnEnds: turnEndsOf(files, node),
  };
};

/** Growth within each process's samples, by the window rule and the whole-segment rule. @param {ReadonlyArray<Line>} samples @param {Readonly<{ node: string; samples: number }>} rule @returns {ReadonlyArray<ReportAlert>} */
export const growthAlerts = (samples, { node, samples: count }) =>
  segmentsOf(samples.map((sample) => withDatabase(sample))).flatMap((segment) =>
    [
      ...growthFindings(segment, { samples: count }).map((growth) => ({
        kind: "growth",
        ...growth,
      })),
      ...segmentGrowth(segment, { fewest: count * 2 }).map((growth) => ({
        kind: "slow-growth",
        ...growth,
      })),
    ].map((growth) => ({
      node,
      pid: segment[0]?.pid,
      severity: "warn",
      ...growth,
    })),
  );

/** Each change of a Node's process: planned when a fault started the new pid, else a crash; the start after a crash plans nothing. @param {ReadonlyArray<Line>} samples @param {Readonly<{ faults: ReadonlyArray<Line>; node: string }>} context @returns {ReadonlyArray<ReportAlert>} */
export const exitAlerts = (samples, { faults, node }) => {
  const plannedPids = new Set(
    faults
      .filter(({ kind }) => kind !== "crash-recovery")
      .map(({ newPid }) => newPid)
      .filter((pid) => typeof pid === "number"),
  );
  return samples.slice(1).flatMap((sample, index) => {
    const previousPid = /** @type {number | undefined} */ (samples[index]?.pid);
    const pid = /** @type {number | undefined} */ (sample.pid);
    const change = classifyExit({ pid, plannedPids, previousPid });
    if (change === "same") return [];
    const severity = change === "planned" ? "info" : "error";
    return [{ kind: "node-exit", newPid: pid, node, previousPid, severity }];
  });
};

/** The faults whose Node did not come back ready, or whose actor saw no success while the run went on. @param {ReadonlyArray<Line>} faults @param {number} lastAt The time of the run's last call. @returns {ReadonlyArray<ReportAlert>} */
export const faultAlerts = (faults, lastAt) =>
  faults
    .filter((fault) => typeof fault.node === "string" && !("skipped" in fault))
    .flatMap((fault) =>
      recoveryAlerts({
        firstSuccessMilliseconds: /** @type {number | undefined} */ (
          fault.firstSuccessMilliseconds
        ),
        readyMilliseconds: /** @type {number | undefined} */ (
          fault.readyMilliseconds
        ),
        runEnded:
          Date.parse(String(fault.t)) + recoveryWaitMilliseconds > lastAt,
      }).map((finding) => ({
        ...finding,
        fault: fault.kind,
        node: String(fault.node),
        t: fault.t,
      })),
    );

/** The samples that counted more worktrees than their allowance; a run without the allowance has none to check. @param {ReadonlyArray<Line>} samples @param {string} node @returns {ReadonlyArray<ReportAlert>} */
export const worktreeAlerts = (samples, node) =>
  samples.flatMap(({ t, worktreeAllowance, worktrees }) =>
    typeof worktreeAllowance === "number" &&
    typeof worktrees === "number" &&
    worktrees > worktreeAllowance
      ? [
          {
            excess: worktrees - worktreeAllowance,
            kind: "worktree-leak",
            node,
            severity: "warn",
            t,
          },
        ]
      : [],
  );

/** The turns that ended failed or lost with nothing to excuse it. @param {ReadonlyArray<Line>} turns @returns {ReadonlyArray<ReportAlert>} */
export const turnAlerts = (turns) =>
  turns
    .filter(
      ({ excused, state }) =>
        turnEnding({ excused: excused === true, state: String(state) }) ===
        "alert",
    )
    .map((turn) => ({
      ...turn,
      kind: `turn-${String(turn.state)}`,
      node: String(turn.node),
      severity: "error",
    }));

/** The failure codes of each Node as alerts, one per code. @param {ReadonlyArray<NodeReport>} nodes @returns {ReadonlyArray<ReportAlert>} */
const failureAlerts = (nodes) =>
  nodes.flatMap(({ actions, name }) =>
    Object.entries(actions.failures).map(([code, count]) => ({
      code,
      count,
      kind: "failures",
      node: name,
      severity: "error",
    })),
  );

/** The recorded alerts the files cannot recompute; a run before schema 2 loses its stuck-turn alerts, whose rule counted turns that had ended. @param {ReadonlyArray<Line>} alerts @param {number} schemaVersion @returns {ReadonlyArray<ReportAlert>} */
const carriedAlerts = (alerts, schemaVersion) =>
  alerts
    .filter(({ kind }) => carriedKinds.has(String(kind)))
    .filter(({ kind }) => schemaVersion >= 2 || kind !== "stuck-turn")
    .map((alert) => ({
      ...alert,
      kind: String(alert.kind),
      node: String(alert.node),
      severity: String(alert.severity),
      source: "recorded",
    }));

/** @param {RunFiles} files */
const nodesOf = (files) =>
  [
    ...new Set(
      [...files.health, ...files.actions].map(({ node }) => String(node)),
    ),
  ].toSorted();

/** The time of the run's last call. @param {ReadonlyArray<Line>} actions */
const lastCallAt = (actions) =>
  Math.max(
    0,
    ...actions.map(({ t }) => Date.parse(String(t))).filter(Number.isFinite),
  );

/** The alerts of one Node that its samples show. @param {RunFiles} files @param {Readonly<{ node: string; samples: number }>} rule */
const sampledAlerts = (files, { node, samples }) => {
  const health = ofNode(files.health, node);
  return [
    ...growthAlerts(health, { node, samples }),
    ...exitAlerts(health, { faults: ofNode(files.faults, node), node }),
    ...worktreeAlerts(health, node),
  ];
};

/** The notes on what an older run's files lack. @param {number} schemaVersion */
const notesOf = (schemaVersion) =>
  schemaVersion >= 2
    ? []
    : [
        "This run predates schema 2: its calls carry no error message and its files hold no turn ends or worktree allowance, so turn and worktree checks are missing, and its recorded stuck-turn alerts are left out.",
      ];

/** The whole report of a run's files. @param {RunFiles} files @returns {Report} */
export const reportOf = (files) => {
  const options = /** @type {Line} */ (files.manifest.options ?? {});
  const samples = Number(options.growthSamples ?? 15);
  const schemaVersion = Number(files.manifest.schemaVersion ?? 1);
  const names = nodesOf(files);
  const nodes = names.map((node) => nodeReport(files, node));
  return {
    alerts: [
      ...names.flatMap((node) => sampledAlerts(files, { node, samples })),
      ...faultAlerts(files.faults, lastCallAt(files.actions)),
      ...turnAlerts(files.turns),
      ...failureAlerts(nodes),
      ...carriedAlerts(files.alerts, schemaVersion),
    ],
    nodes,
    notes: notesOf(schemaVersion),
    schemaVersion,
  };
};

/** @param {Span | undefined} span @param {number} unit */
const cell = (span, unit) =>
  span === undefined
    ? "-"
    : [span.first, span.last, span.peak]
        .map((value) => (value / unit).toFixed(0))
        .join("/");

/** @param {Readonly<Record<string, number>>} counts */
const total = (counts) =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

/** @param {NodeReport} node */
const rowOf = ({ actions, name, samples, spans }) => [
  name,
  String(samples),
  String(actions.count),
  String(actions.ok),
  String(total(actions.refusals)),
  String(total(actions.failures)),
  String(actions.faults),
  String(actions.p50 ?? "-"),
  String(actions.p95 ?? "-"),
  cell(spans.rssBytes, 1024 * 1024),
  ...["fds", "threads", "descendants"].map((metric) => cell(spans[metric], 1)),
  cell(spans.dbWalBytes, 1024 * 1024),
  cell(spans.tempEntries, 1),
  cell(spans.worktrees, 1),
];

/** Lines of cells, each column as wide as its widest cell. @param {ReadonlyArray<ReadonlyArray<string>>} rows */
const columns = (rows) => {
  const widths = (rows[0] ?? []).map((_, index) =>
    Math.max(...rows.map((row) => (row[index] ?? "").length)),
  );
  return rows.map((row) =>
    row
      .map((text, index) => text.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd(),
  );
};

/** The codes and turn ends of a Node, a line each when it has any. @param {NodeReport} node */
const detailLines = ({ actions, name, turnEnds }) => [
  ...(total(actions.failures) > 0
    ? [`Node ${name} failures: ${JSON.stringify(actions.failures)}`]
    : []),
  ...(total(actions.refusals) > 0
    ? [`Node ${name} refusals: ${JSON.stringify(actions.refusals)}`]
    : []),
  `Node ${name} turn ends: ${turnEnds === undefined ? "unknown" : JSON.stringify(turnEnds)}`,
];

/** The report as text: the table, each Node's codes and turn ends, the alerts and the notes. @param {Report} report */
export const describeReport = (report) => {
  const header =
    "node samples calls ok refused failed fault p50ms p95ms rssMiB fds threads descendants db+walMiB temp worktrees".split(
      " ",
    );
  const { alerts, nodes, notes } = report;
  return [
    "Spans read first/last/peak; calls leave out the soak's own samples, faults and cleanup.",
    ...columns([header, ...nodes.map((node) => rowOf(node))]),
    ...nodes.flatMap((node) => detailLines(node)),
    `Alerts (${String(alerts.length)}):`,
    ...alerts.map(
      ({ kind, node, severity, ...detail }) =>
        `  [${severity}] Node ${node} ${kind}: ${JSON.stringify(detail)}`,
    ),
    ...notes,
  ].join("\n");
};

/** @param {string} directory @param {string} name */
const readText = (directory, name) => {
  const path = join(directory, name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** Reads a run's files; a missing file reads as empty. @param {string} directory @returns {RunFiles} */
export const readRun = (directory) => {
  if (!existsSync(join(directory, "actions.ndjson"))) {
    throw new Error(
      `${directory} holds no actions.ndjson; give a soak run's folder.`,
    );
  }
  const lines = (/** @type {string} */ name) =>
    parseLines(readText(directory, name));
  return {
    actions: lines("actions.ndjson"),
    alerts: lines("alerts.ndjson"),
    faults: lines("faults.ndjson"),
    health: lines("health.ndjson"),
    manifest:
      parseLines(
        readText(directory, "manifest.json").replaceAll("\n", " "),
      )[0] ?? {},
    turns: lines("turns.ndjson"),
  };
};

/** @param {ReadonlyArray<string>} arguments_ */
const runReport = (arguments_) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...arguments_],
    options: { json: { type: "boolean" } },
    strict: true,
  });
  const [directory] = positionals;
  if (directory === undefined || positionals.length > 1) {
    throw new Error(
      "Usage: node scripts/dev/lab/soak-report.mjs <run dir> [--json]",
    );
  }
  const report = reportOf(readRun(directory));
  console.info(
    values.json === true
      ? JSON.stringify(report, undefined, 2)
      : describeReport(report),
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    runReport(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
