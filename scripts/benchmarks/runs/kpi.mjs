import {
  chmodSync,
  linkSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg, release, totalmem, type } from "node:os";
import { join } from "node:path";
import process from "node:process";

import * as Schema from "effect/Schema";

import { percentile } from "../onboarding/drive.mjs";

/**
 * One measured KPI of a story, as `measure.mjs` writes it: every raw sample
 * of each series, its p50 and p95, the verdict of each story budget, and
 * what makes the number reproducible (the command, the commit, the time and
 * the machine). It names no host, user, address or path: the environment is
 * the OS, kernel, CPU, memory, Node.js version and load alone.
 *
 * @typedef {Readonly<{ name: string; p50: number; p95: number; samples: ReadonlyArray<number>; unit: "bytes" | "ms" | "s" }>} Series
 * @typedef {Readonly<{ limit: number; name: string; series: string; statistic: "p50" | "p95"; story: string; value: number; within: boolean }>} Verdict
 * @typedef {Readonly<{ cores: number; cpu: string; kernel: string; load1: ReadonlyArray<number>; memoryBytes: number; node: string; os: string }>} Environment
 * @typedef {Readonly<{ connected: boolean; detected: boolean; harness: string; personSteps: ReadonlyArray<string>; reason?: string; standIn: boolean; verified: "needs-sign-in" | "no" | "refused" | "unsupported" | "yes" }>} Harness how far one harness got: found, approved, answering, and what still needs a person
 * @typedef {Readonly<{
 *   blocked?: string;
 *   budgets: ReadonlyArray<Verdict>;
 *   busyHost: boolean;
 *   command: string;
 *   commit: string;
 *   environment: Environment;
 *   executor: string;
 *   failed?: string;
 *   harnesses?: ReadonlyArray<Harness>;
 *   kpi: string;
 *   measuredAt: string;
 *   notes: ReadonlyArray<string>;
 *   product?: Product;
 *   runs: number;
 *   schema: "maia.bench.kpi/v1";
 *   series: ReadonlyArray<Series>;
 *   settings?: ReadonlyArray<string>;
 *   story: string;
 *   warmup: number;
 * }>} KpiResult
 * `blocked` when the run could not judge the story, `failed` when a step it
 * judges went wrong; `settings` names each Node setting the run used that a
 * user's default Node does not have.
 * @typedef {Readonly<{ commit: string; from: string; versions: Readonly<{ cli: string; node: string }> }>} Product the published packages a `--from` run installed: the spec asked for, the versions installed and the commit the CLI reports
 * @typedef {Readonly<{ budget: string; series: string; statistic: "p50" | "p95"; story: string; toUnit: number }>} BudgetRule which budget of which story judges which series: `toUnit` turns the budget's unit into the series' unit
 */

export const KPI_SCHEMA = /** @type {const} */ ("maia.bench.kpi/v1");

/** Milliseconds in a second, a budget's `toUnit` for a series in ms. */
export const MS = 1000;

/** A p95 rule. @param {string} story @param {string} budget @param {Readonly<{ series: string; toUnit: number }>} target @returns {BudgetRule} */
export const p95Of = (story, budget, { series, toUnit }) => ({
  budget,
  series,
  statistic: "p95",
  story,
  toUnit,
});

/** A load average above this marks the result `busyHost`. */
export const BUSY_LOAD = 10;

const text = Schema.String.check(Schema.isMinLength(1));
const amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const statistic = Schema.Literals(["p50", "p95"]);

const seriesSchema = Schema.Struct({
  name: text,
  p50: amount,
  p95: amount,
  samples: Schema.NonEmptyArray(amount),
  unit: Schema.Literals(["bytes", "ms", "s"]),
});

/** How far a harness got, from a smoke that answered to none. */
export const VERDICTS = /** @type {const} */ ([
  "needs-sign-in",
  "no",
  "refused",
  "unsupported",
  "yes",
]);

const harnessSchema = Schema.Struct({
  connected: Schema.Boolean,
  detected: Schema.Boolean,
  harness: text,
  personSteps: Schema.Array(text),
  reason: Schema.optionalKey(text),
  standIn: Schema.Boolean,
  verified: Schema.Literals(VERDICTS),
});

const resultSchema = Schema.Struct({
  blocked: Schema.optionalKey(text),
  budgets: Schema.Array(
    Schema.Struct({
      limit: amount,
      name: text,
      series: text,
      statistic,
      story: text,
      value: amount,
      within: Schema.Boolean,
    }),
  ),
  busyHost: Schema.Boolean,
  command: text,
  commit: Schema.String.check(Schema.isPattern(/^[\da-f]{40}(-dirty)?$/u)),
  environment: Schema.Struct({
    cores: Schema.Int.check(Schema.isGreaterThan(0)),
    cpu: text,
    kernel: text,
    load1: Schema.NonEmptyArray(amount),
    memoryBytes: amount,
    node: text,
    os: text,
  }),
  executor: text,
  failed: Schema.optionalKey(text),
  harnesses: Schema.optionalKey(Schema.Array(harnessSchema)),
  kpi: Schema.String.check(Schema.isPattern(/^[a-z][a-z\d-]*$/u)),
  measuredAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  ),
  notes: Schema.Array(text),
  product: Schema.optionalKey(
    Schema.Struct({
      commit: Schema.String.check(Schema.isPattern(/^[\da-f]{40}$/u)),
      from: text,
      versions: Schema.Struct({ cli: text, node: text }),
    }),
  ),
  runs: Schema.Int.check(Schema.isGreaterThan(0)),
  schema: Schema.Literal(KPI_SCHEMA),
  series: Schema.Array(seriesSchema),
  settings: Schema.optionalKey(Schema.Array(text)),
  story: Schema.String.check(Schema.isPattern(/^[a-z][a-z\d-]*$/u)),
  warmup: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

const decode = Schema.decodeUnknownSync(resultSchema);

/**
 * Decodes a result strictly: an unknown or missing field throws, one
 * `<kpi>: <problem>` line per problem.
 * @param {unknown} input
 * @returns {KpiResult}
 */
export const decodeKpiResult = (input) => {
  try {
    return decode(input, {
      errors: "all",
      onExcessProperty: "error",
      reportInput: false,
    });
  } catch (error) {
    const kpi =
      typeof input === "object" && input !== null && "kpi" in input
        ? String(input.kpi)
        : "result";
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message
        .split("\n")
        .map((problem) => `${kpi}: ${problem.trim()}`)
        .join("\n"),
      { cause: error },
    );
  }
};

/**
 * A series with its nearest-rank p50 and p95; one without samples fails to
 * decode.
 * @param {string} name @param {Series["unit"]} unit @param {ReadonlyArray<number>} samples
 * @returns {Series}
 */
export const seriesOf = (name, unit, samples) => ({
  name,
  p50: percentile(samples, 50),
  p95: percentile(samples, 95),
  samples,
  unit,
});

/**
 * The story's budget applied to one series, or undefined when the story has
 * no such budget or the result has no such series.
 * @param {ReadonlyArray<Series>} series @param {Readonly<Record<string, number>>} budgets the story's `budgets`
 * @param {BudgetRule} rule
 * @returns {Verdict | undefined}
 */
export const judge = (series, budgets, rule) => {
  const limit = budgets[rule.budget];
  const measured = series.find(({ name }) => name === rule.series);
  if (limit === undefined || measured === undefined) return;
  const value = measured[rule.statistic];
  return {
    limit: limit * rule.toUnit,
    name: rule.budget,
    series: rule.series,
    statistic: rule.statistic,
    story: rule.story,
    value,
    within: value <= limit * rule.toUnit,
  };
};

/** The distribution's name, from /etc/os-release, or the kernel's type. */
const osName = () => {
  try {
    const name = /^PRETTY_NAME="?([^"\n]*)"?$/mu.exec(
      readFileSync("/etc/os-release", "utf8"),
    )?.[1];
    return name ?? type();
  } catch {
    return type();
  }
};

/** The one-minute load average now. */
export const load1 = () => Math.round((loadavg()[0] ?? 0) * 100) / 100;

/**
 * The machine, without its name: OS, kernel, CPU model and count, memory,
 * Node.js version and the load averages seen before each run.
 * @param {ReadonlyArray<number>} loads
 * @returns {Environment}
 */
export const environmentOf = (loads) => ({
  cores: cpus().length,
  cpu: cpus()[0]?.model.trim() ?? "unknown",
  kernel: `${type()} ${release()}`,
  load1: loads,
  memoryBytes: totalmem(),
  node: process.version,
  os: osName(),
});

/**
 * Writes the result to `<directory>/<kpi>-<UTC time to the millisecond>.json`,
 * readable by its owner alone: a temporary name first, then a hard link, so a
 * reader never sees half a file and an existing result fails with EEXIST
 * instead of replacing it. It decodes again first. Returns the path.
 * @param {string} directory @param {KpiResult} result
 */
export const writeKpiResult = (directory, result) => {
  const checked = decodeKpiResult(result);
  const stamp = checked.measuredAt.replaceAll(":", "");
  const file = join(directory, `${checked.kpi}-${stamp}.json`);
  const partial = `${file}.${String(process.pid)}.partial`;
  writeFileSync(partial, `${JSON.stringify(checked, undefined, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    chmodSync(partial, 0o600);
    linkSync(partial, file);
  } finally {
    unlinkSync(partial);
  }
  return file;
};
