import console from "node:console";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";

import { isDirectRun } from "../../dev/environment.mjs";
import { trailerValues } from "../../lib/github/commit-message.mjs";

import { gateReport } from "./report/gate.mjs";
import {
  canaryCommitOf,
  canaryFailures,
  canaryReportProblems,
  collectReport,
  newestCanaryReport,
  readJson,
  readReport,
} from "./report/report.mjs";
import { needsGraph, targetReport } from "./report/target.mjs";

const usage = `Usage:
  node scripts/metrics/dx/dx.mjs collect --runs <file|-> --window <from>..<to> --sha <commit> --label <name> [--date YYYY-MM-DD] [--gate-seconds <n> ... --change-set <text> | --loop-times <git log file|->] [--ship-result <file>] [--canary-timing <file>] [--phase-exit]
  node scripts/metrics/dx/dx.mjs check <report> [--require-measured]
  node scripts/metrics/dx/dx.mjs check --folder <folder of canary reports>
  node scripts/metrics/dx/dx.mjs gate <report> --against <baseline or last accepted report>
  node scripts/metrics/dx/dx.mjs target --runs <file|-> [--workflow <ci.yml, default the checkout's>]`;

const collectOptions = /** @type {const} */ ({
  ["canary-timing"]: { type: "string" },
  ["change-set"]: { type: "string" },
  date: { type: "string" },
  ["gate-seconds"]: { multiple: true, type: "string" },
  label: { type: "string" },
  ["loop-times"]: { type: "string" },
  ["phase-exit"]: { type: "boolean" },
  runs: { type: "string" },
  sha: { type: "string" },
  ["ship-result"]: { type: "string" },
  window: { type: "string" },
});

/** @param {string | undefined} value @param {string} name */
const required = (value, name) => {
  if (value === undefined) throw new Error(`Missing ${name}.\n${usage}`);
  return value;
};

/**
 * A number as typed in decimal digits; a sign, an exponent, a hexadecimal or
 * blank value is no number.
 * @param {string} text
 */
const decimal = (text) =>
  /^\d+(\.\d+)?$/u.test(text) ? Number(text) : Number.NaN;

const misnamed =
  "is not named <run start in UTC>Z-<first 12 characters of its canary's commit>.json";

/**
 * Why one file of a folder of canary reports is no record of a canary, as a
 * line that names it: an invalid report, no canary, an unmeasured ship
 * metric, or a name that is not its run's. A record may count a failure.
 * @param {string} path @returns {ReadonlyArray<string>}
 */
const recordProblems = (path) => {
  try {
    const report = readReport(path);
    const named =
      report.canary === undefined ||
      canaryCommitOf(path) === report.canary.commit.slice(0, 12);
    const problems = [
      ...canaryReportProblems(report),
      ...(named ? [] : [misnamed]),
    ];
    return problems.length === 0
      ? []
      : [`Canary report ${path} ${problems.join(" and ")}.`];
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
};

/**
 * The check of a folder of canary reports, which CI runs on the committed
 * ones: every `.json` file is a record of a canary, and for each canary the
 * newest run is the report that counts. A failed canary stays a record: this
 * check prints its counts and passes. It reads no other file and no
 * subfolder.
 * @param {string} folder
 */
const checkFolder = (folder) => {
  const entries = existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true })
    : [];
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => join(folder, entry.name))
    .toSorted();
  const problems = paths.flatMap(recordProblems);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const lines = paths
    .filter((path) => newestCanaryReport(path) === path)
    .map((path) => {
      const failures = canaryFailures(readReport(path));
      const runs = paths.filter(
        (other) => canaryCommitOf(other) === canaryCommitOf(path),
      ).length;
      return `${path}: the newest of ${String(runs)} for its canary, the one that counts; it counts ${failures.length === 0 ? "no dropped Session and no failed or rolled-back update" : failures.join(" and ")}.`;
    });
  return lines.length === 0
    ? `No canary report in ${folder}.`
    : lines.join("\n");
};

/** @param {ReadonlyArray<string>} argv */
const check = (argv) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    // prettier-ignore
    options: { folder: { type: "string" }, ["require-measured"]: { type: "boolean" } },
  });
  if (values.folder !== undefined) return checkFolder(values.folder);
  const path = required(positionals[0], "<report>");
  const report = readReport(path);
  const failures = canaryFailures(report);
  const problems = values["require-measured"]
    ? [
        ...canaryReportProblems(report),
        ...(failures.length === 0 ? [] : [`counts ${failures.join(" and ")}`]),
      ]
    : [];
  if (problems.length > 0) {
    throw new Error(`Canary report ${path} ${problems.join(" and ")}.`);
  }
  return `${report.label}: every metric has a command, window and commit.`;
};

/**
 * Reads the report that counts for `path`: the newest run of its canary, and
 * a line that says so when that is another file.
 * @param {string} path
 */
const newestRun = (path) => {
  const newest = newestCanaryReport(path);
  return {
    note:
      newest === path
        ? []
        : [`${path} is an earlier run of its canary: ${newest} counts.`],
    report: readReport(newest),
  };
};

/** @param {ReadonlyArray<string>} argv */
const gate = (argv) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: { against: { type: "string" } },
  });
  const report = newestRun(required(positionals[0], "<report>"));
  const against = newestRun(required(values.against, "--against"));
  const { failures, table } = gateReport(report.report, against.report);
  const output = [...report.note, ...against.note, table].join("\n");
  if (failures.length === 0) return output;
  throw new Error(`${output}\n\nGate failed:\n- ${failures.join("\n- ")}`);
};

/**
 * The seconds of the change sets' `Loop-Time` lines (DX-3.1) in `git log -z
 * --format=%B <last phase exit>..<sha>` output at `path` (`-` for standard
 * input), the lines the pre-push hook names from each gate's stamp. A line
 * that is not whole seconds, as `Loop-Time: 181 s`, fails naming it.
 * @param {string} path
 */
const loopTimes = (path) => {
  /** @type {string} */
  let log;
  try {
    log = readFileSync(path === "-" ? 0 : path, "utf8");
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${String(error)}`, { cause: error });
  }
  return trailerValues(log, "Loop-Time").map((value) => {
    const seconds = /^([1-9]\d*) s$/u.exec(value.trim())?.[1];
    if (seconds === undefined) {
      throw new Error(
        `Loop-Time: ${value} is not whole seconds; write it as the pre-push hook names it, such as "Loop-Time: 181 s".`,
      );
    }
    return Number(seconds);
  });
};

/**
 * The local loop times of a report: typed seconds with their change set, or
 * the recorded `Loop-Time` lines of a commit range, not both; `--change-set`
 * names the range.
 * @param {Readonly<{ ["change-set"]?: string; ["gate-seconds"]?: ReadonlyArray<string>; ["loop-times"]?: string }>} values
 */
const loopOf = (values) => {
  const recorded = values["loop-times"];
  if (recorded === undefined) {
    return {
      changeSet: values["change-set"],
      gateSeconds: (values["gate-seconds"] ?? []).map((text) => decimal(text)),
    };
  }
  if (values["gate-seconds"] !== undefined) {
    throw new Error(`Give --gate-seconds or --loop-times, not both.\n${usage}`);
  }
  const gateSeconds = loopTimes(recorded);
  return {
    changeSet: `${values["change-set"] ?? recorded}: the Loop-Time lines of ${String(gateSeconds.length)} change sets`,
    gateSeconds,
  };
};

/** @param {ReadonlyArray<string>} argv */
const collect = (argv) => {
  const { values } = parseArgs({ args: [...argv], options: collectOptions });
  const report = collectReport({
    ...(values["canary-timing"] === undefined
      ? {}
      : { canaryTiming: readJson(values["canary-timing"]) }),
    ...loopOf(values),
    date: values.date ?? new Date().toISOString().slice(0, 10),
    label: required(values.label, "--label"),
    phaseExit: values["phase-exit"] === true,
    runs: readJson(required(values.runs, "--runs")),
    sha: required(values.sha, "--sha"),
    ...(values["ship-result"] === undefined
      ? {}
      : { shipResult: readJson(values["ship-result"]) }),
    window: required(values.window, "--window"),
  });
  return JSON.stringify(report, undefined, 2);
};

const checkoutWorkflow = fileURLToPath(
  new URL("../../../.github/workflows/ci.yml", import.meta.url),
);

/**
 * The needs graph to judge the runs by: the given workflow file, or by
 * default the checkout's `.github/workflows/ci.yml`.
 * @param {string | undefined} path
 */
const readWorkflow = (path) => {
  const source = path ?? ".github/workflows/ci.yml in the checkout";
  try {
    return needsGraph(readFileSync(path ?? checkoutWorkflow, "utf8"), source);
  } catch (error) {
    if (error instanceof TypeError) throw error;
    throw new Error(`Cannot read ${source}: ${String(error)}`, {
      cause: error,
    });
  }
};

/** @param {ReadonlyArray<string>} argv */
const target = (argv) => {
  const { values } = parseArgs({
    args: [...argv],
    options: { runs: { type: "string" }, workflow: { type: "string" } },
  });
  const runs = readJson(required(values.runs, "--runs"));
  const { failures, table } = targetReport(runs, readWorkflow(values.workflow));
  if (failures.length === 0) return table;
  throw new Error(`${table}\n\nTarget missed:\n- ${failures.join("\n- ")}`);
};

const commands = new Map([
  ["check", check],
  ["collect", collect],
  ["gate", gate],
  ["target", target],
]);

/** @param {ReadonlyArray<string>} argv @returns {Readonly<{ exitCode: number; output: string }>} */
export const run = (argv) => {
  try {
    const command = commands.get(argv[0] ?? "");
    if (command === undefined) throw new Error(usage);
    return { exitCode: 0, output: command(argv.slice(1)) };
  } catch (error) {
    const output = error instanceof Error ? error.message : String(error);
    return { exitCode: 1, output };
  }
};

if (isDirectRun(import.meta.url)) {
  const { exitCode, output } = run(process.argv.slice(2));
  (exitCode === 0 ? console.info : console.error)(output);
  process.exitCode = exitCode;
}
