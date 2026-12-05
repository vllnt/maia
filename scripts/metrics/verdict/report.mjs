import { findMetric } from "../catalog/index.mjs";
import {
  isSampled,
  isUnavailable,
  measurementKey,
} from "../snapshot/index.mjs";
import { stars } from "../statistics/index.mjs";

/**
 * Renders snapshots and comparisons: a fixed-width table for terminals,
 * Markdown for a GitHub job summary, and workflow commands that annotate
 * failures and warnings.
 */

/** @typedef {import("./verdict.mjs").ComparisonRow} ComparisonRow */
/** @typedef {import("../snapshot/index.mjs").Snapshot} Snapshot */

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
});

/** @param {number} value @param {string} metric */
export const formatValue = (value, metric) => {
  const unit = findMetric(metric)?.unit;
  if (unit === "bytes") return `${integer.format(value)} B`;
  if (unit === "ms" || unit === "s" || unit === "min")
    return `${decimal.format(value)} ${unit}`;
  if (unit === "percent") return `${decimal.format(value)}%`;
  return Number.isInteger(value)
    ? integer.format(value)
    : decimal.format(value);
};

/** @param {number} value */
const sign = (value) => {
  if (value > 0) return "+";
  return value < 0 ? "-" : "";
};

/** @param {number} value @param {string} metric */
const formatDelta = (value, metric) =>
  `${sign(value)}${formatValue(Math.abs(value), metric)}`;

/** @param {number | undefined} value */
const formatPercent = (value) =>
  value === undefined || !Number.isFinite(value)
    ? ""
    : `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;

/** @param {ComparisonRow} row */
const formatInterval = ({ interval }) =>
  interval === undefined
    ? ""
    : `[${formatPercent(interval.lower)}, ${formatPercent(interval.upper)}]`;

/** @param {ComparisonRow} row */
const formatSignificance = ({ pValue }) =>
  pValue === undefined
    ? ""
    : `${pValue < 0.001 ? "<0.001" : pValue.toFixed(3)} ${stars(pValue)}`.trim();

/** @param {ComparisonRow} row @returns {ReadonlyArray<string>} */
const comparisonCells = (row) => [
  row.key,
  row.base === undefined ? "" : formatValue(row.base, row.metric),
  row.head === undefined ? "" : formatValue(row.head, row.metric),
  row.delta === undefined ? "" : formatDelta(row.delta, row.metric),
  formatPercent(row.relative),
  formatInterval(row),
  formatSignificance(row),
  row.note === undefined ? row.verdict : `${row.verdict} (${row.note})`,
];

const comparisonHeader = [
  "Metric",
  "Base",
  "Head",
  "Change",
  "Change %",
  "95% CI",
  "p",
  "Verdict",
];

/** @param {ReadonlyArray<ReadonlyArray<string>>} rows */
const renderColumns = (rows) => {
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? "").length)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
};

/** @param {ReadonlyArray<ComparisonRow>} rows */
export const renderComparisonTable = (rows) =>
  renderColumns([comparisonHeader, ...rows.map((row) => comparisonCells(row))]);

/** @param {string} cell */
const markdownCell = (cell) => cell.replaceAll("|", String.raw`\|`);

/** @param {ReadonlyArray<string>} cells */
const markdownRow = (cells) =>
  `| ${cells.map((cell) => markdownCell(cell)).join(" | ")} |`;

/**
 * A job summary: changed metrics in a table, unchanged ones counted.
 * @param {ReadonlyArray<ComparisonRow>} rows
 * @param {Readonly<{ base: string; head: string; mode: string }>} context
 */
export const renderComparisonMarkdown = (rows, { base, head, mode }) => {
  const changed = rows.filter(({ verdict }) => verdict !== "unchanged");
  const unchanged = rows.length - changed.length;
  return [
    `### Metrics: ${head.slice(0, 12)} against ${base.slice(0, 12)} (${mode})`,
    "",
    ...(changed.length === 0
      ? ["Every metric is unchanged."]
      : [
          markdownRow(comparisonHeader),
          markdownRow(comparisonHeader.map(() => "---")),
          ...changed.map((row) => markdownRow(comparisonCells(row))),
        ]),
    "",
    `${String(unchanged)} unchanged metric(s). Policy: docs/contributing/benchmarks.mdx.`,
    "",
  ].join("\n");
};

/** @param {string} value Workflow-command data escapes, per GitHub's toolkit. */
const escapeData = (value) =>
  value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

/**
 * `::error::` and `::warning::` lines for failures and warnings.
 * @param {ReadonlyArray<ComparisonRow>} rows
 * @returns {ReadonlyArray<string>}
 */
export const workflowAnnotations = (rows) =>
  rows.flatMap((row) => {
    if (row.verdict !== "fail" && row.verdict !== "warn") return [];
    const change =
      row.delta === undefined
        ? ""
        : ` changed by ${formatDelta(row.delta, row.metric)}${row.relative === undefined ? "" : ` (${formatPercent(row.relative)})`}`;
    const command = row.verdict === "fail" ? "error" : "warning";
    return [
      `::${command} title=Metrics ${row.verdict}::${escapeData(`${row.key}${change}; fix it or accept it with a "Metrics-Accepted: ${row.key} <reason>" commit trailer or line in the last paragraph of the pull request description (docs/contributing/benchmarks.mdx)`)}`,
    ];
  });

/** @param {Snapshot} snapshot */
export const renderSnapshotTable = (snapshot) =>
  renderColumns([
    ["Metric", "Value", "Samples", "Owner"],
    ...snapshot.measurements.map((measurement) => {
      const key = measurementKey(measurement);
      const owner = findMetric(measurement.metric)?.owner ?? "";
      if (isUnavailable(measurement)) {
        return [key, `unavailable: ${measurement.reason}`, "", owner];
      }
      const samples = isSampled(measurement)
        ? String(measurement.samples.length)
        : "";
      return [
        key,
        formatValue(measurement.value, measurement.metric),
        samples,
        owner,
      ];
    }),
  ]);
