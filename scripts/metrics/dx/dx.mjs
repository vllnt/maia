import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";

import { isDirectRun } from "../../dev/environment.mjs";

import { gateReport } from "./gate.mjs";
import {
  canaryReportProblems,
  collectReport,
  readJson,
  readReport,
} from "./report.mjs";
import { targetReport } from "./target.mjs";

const usage = `Usage:
  node scripts/metrics/dx/dx.mjs collect --runs <file|-> --window <from>..<to> --sha <commit> --label <name> [--date YYYY-MM-DD] [--gate-seconds <n> ... --change-set <text>] [--ship-result <file>] [--canary-timing <file>] [--phase-exit]
  node scripts/metrics/dx/dx.mjs check <report> [--require-measured]
  node scripts/metrics/dx/dx.mjs gate <report> --against <baseline or last accepted report>
  node scripts/metrics/dx/dx.mjs target --runs <file|->`;

const collectOptions = /** @type {const} */ ({
  ["canary-timing"]: { type: "string" },
  ["change-set"]: { type: "string" },
  date: { type: "string" },
  ["gate-seconds"]: { multiple: true, type: "string" },
  label: { type: "string" },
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

/** @param {ReadonlyArray<string>} argv */
const check = (argv) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: { ["require-measured"]: { type: "boolean" } },
  });
  const path = required(positionals[0], "<report>");
  const report = readReport(path);
  const problems = values["require-measured"]
    ? canaryReportProblems(report)
    : [];
  if (problems.length > 0) {
    throw new Error(`Canary report ${path} ${problems.join(" and ")}.`);
  }
  return `${report.label}: every metric has a command, window and commit.`;
};

/** @param {ReadonlyArray<string>} argv */
const gate = (argv) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: [...argv],
    options: { against: { type: "string" } },
  });
  const { failures, table } = gateReport(
    readReport(required(positionals[0], "<report>")),
    readReport(required(values.against, "--against")),
  );
  if (failures.length === 0) return table;
  throw new Error(`${table}\n\nGate failed:\n- ${failures.join("\n- ")}`);
};

/** @param {ReadonlyArray<string>} argv */
const collect = (argv) => {
  const { values } = parseArgs({ args: [...argv], options: collectOptions });
  const report = collectReport({
    ...(values["canary-timing"] === undefined
      ? {}
      : { canaryTiming: readJson(values["canary-timing"]) }),
    changeSet: values["change-set"],
    date: values.date ?? new Date().toISOString().slice(0, 10),
    gateSeconds: (values["gate-seconds"] ?? []).map((text) => decimal(text)),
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

/** @param {ReadonlyArray<string>} argv */
const target = (argv) => {
  const { values } = parseArgs({
    args: [...argv],
    options: { runs: { type: "string" } },
  });
  const { failures, table } = targetReport(
    readJson(required(values.runs, "--runs")),
  );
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
