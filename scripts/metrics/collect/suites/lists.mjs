import { join } from "node:path";

import { unavailable } from "../checks/measurement.mjs";

import { freshArtifact, lastLine, timed } from "./runtime.mjs";

/**
 * The `lists` suite: the web app's list benchmark
 * (`apps/web/e2e/bench`, `pnpm --filter @maiaos/web test:lists-benchmark`)
 * seeds a test Node with long lists, loads each list in headless Chromium,
 * reads them through the SDK and the CLI, and writes
 * `.artifacts/benchmarks/web-lists.json`. One sample per list, read and
 * command; a list or read that failed is unavailable with its error.
 */

/** @typedef {import("./runtime.mjs").Sample} Sample */
/** @typedef {import("./runtime.mjs").RunContext} RunContext */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {ReadonlyArray<Record<string, unknown>>} */
const records = (value) => (Array.isArray(value) ? value.filter(isRecord) : []);

/**
 * Each web metric and the field of a list's summary that holds it.
 * @type {ReadonlyArray<readonly [string, (list: Record<string, unknown>) => unknown]>}
 */
const webMetrics = [
  ["lists.web.first_row.ms", (list) => list.firstRowMs],
  ["lists.web.after_read.ms", (list) => list.afterReadMs],
  ["lists.web.interactive.ms", (list) => list.interactiveMs],
  ["lists.web.script.ms", (list) => list.scriptMs],
  ["lists.web.layout.ms", (list) => list.layoutMs],
  ["lists.web.long_tasks.ms", (list) => list.longTaskMs],
  ["lists.web.heap.bytes", (list) => list.heapBytes],
  ["lists.web.dom.elements", (list) => list.elements],
  ["lists.web.dom.rows", (list) => list.rows],
  ["lists.web.reads", (list) => list.reads],
  ["lists.web.read.bytes", (list) => list.readBytes],
  [
    "lists.web.scroll.fps",
    (list) => (isRecord(list.scroll) ? list.scroll.fps : undefined),
  ],
  [
    "lists.web.scroll.dropped",
    (list) => (isRecord(list.scroll) ? list.scroll.dropped : undefined),
  ],
];

/**
 * One sample of `metric` for `subject`, or unavailable with `reason`.
 * @param {Readonly<{ metric: string; reason: string; subject: string }>} row @param {unknown} value
 * @returns {Sample}
 */
const sampleOf = ({ metric, reason, subject }, value) =>
  typeof value === "number" && Number.isFinite(value)
    ? { metric, subject, value }
    : unavailable(metric, reason, subject);

/** @param {string} name @param {Record<string, unknown>} list @returns {ReadonlyArray<Sample>} */
const listSamples = (name, list) => {
  const reason =
    typeof list.failed === "string"
      ? `the list did not load: ${list.failed}`
      : "the benchmark measured no value";
  return webMetrics.map(([metric, read]) =>
    sampleOf({ metric, reason, subject: name }, read(list)),
  );
};

/**
 * Samples of the rows that name themselves by `key`: `value` and `bytes`
 * fields to metrics, a row's `error` as the reason it has none.
 * @param {ReadonlyArray<Record<string, unknown>>} rows @param {string} key
 * @param {Readonly<{ bytes: string; time: string; timeField: string }>} metrics
 * @returns {ReadonlyArray<Sample>}
 */
const rowSamples = (rows, key, metrics) =>
  rows.flatMap((row) => {
    const subject = String(row[key]);
    const reason =
      typeof row.error === "string" ? row.error : "no value was measured";
    return [
      sampleOf(
        { metric: metrics.time, reason, subject },
        row[metrics.timeField],
      ),
      sampleOf({ metric: metrics.bytes, reason, subject }, row.bytes),
    ];
  });

/**
 * Samples from the list benchmark's evidence; with none, one unavailable
 * sample that names `reason`.
 * @param {Record<string, unknown>} evidence @param {string} reason
 * @returns {ReadonlyArray<Sample>}
 */
export const listsEvidenceSamples = (evidence, reason) => {
  if (!isRecord(evidence.lists))
    return [unavailable("lists.web.first_row.ms", reason)];
  const lists = Object.entries(evidence.lists).flatMap(([name, list]) =>
    isRecord(list) ? listSamples(name, list) : [],
  );
  return [
    ...lists,
    ...rowSamples(records(evidence.reads), "name", {
      bytes: "lists.node.read.bytes",
      time: "lists.node.read.p95.ms",
      timeField: "p95Ms",
    }),
    ...rowSamples(records(evidence.cli), "command", {
      bytes: "lists.cli.bytes",
      time: "lists.cli.ms",
      timeField: "p50Ms",
    }),
  ];
};

const hour = 60 * 60_000;

/**
 * Runs the list benchmark (it builds the web app first) and reads the
 * evidence it wrote. A run over budget still writes evidence and exits
 * non-zero; the collector keeps its samples either way.
 * @param {RunContext} context @returns {ReadonlyArray<Sample>}
 */
export const listsSamples = (context) => {
  const startedAt = Date.now();
  const run = timed(context, {
    arguments: ["--filter", "@maiaos/web", "run", "test:lists-benchmark"],
    command: "pnpm",
    timeout: hour,
  });
  return listsEvidenceSamples(
    freshArtifact(
      join(context.root, ".artifacts/benchmarks/web-lists.json"),
      startedAt,
    ),
    `test:lists-benchmark wrote no evidence: ${lastLine(run.output)}`,
  );
};
