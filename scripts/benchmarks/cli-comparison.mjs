import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { arch, cpus, freemem, platform, release, totalmem } from "node:os";
import process from "node:process";
import { parseArgs } from "node:util";

const DEFAULT_RUNS = 30;
const DEFAULT_WARMUPS = 3;
const MAX_CAPTURE_BYTES = 2_097_152;
const PROCESS_TIMEOUT_MS = 8000;

/**
 * @typedef {object} BenchmarkCase
 * @property {readonly string[]} arguments
 * @property {string} command
 * @property {string} name
 */

/** @type {readonly BenchmarkCase[]} */
const cases = [
  {
    arguments: ["apps/cli/dist/bin/maia.mjs", "--json", "version"],
    command: process.execPath,
    name: "maia.version",
  },
  {
    arguments: ["apps/cli/dist/bin/maia.mjs", "--json", "help"],
    command: process.execPath,
    // Classified command index; no usage dump. Not an Orca pair.
    name: "maia.help",
  },
  {
    arguments: ["status", "--json"],
    command: "orca",
    name: "orca.status",
  },
  {
    arguments: ["worktree", "ps", "--limit", "10", "--json"],
    command: "orca",
    name: "orca.worktree.ps",
  },
  {
    arguments: ["terminal", "list", "--limit", "10", "--json"],
    command: "orca",
    name: "orca.terminal.list",
  },
  {
    arguments: ["automations", "list", "--json"],
    command: "orca",
    name: "orca.automations.list",
  },
];

/**
 * @param {string | undefined} value
 * @param {string} option
 */
const parsePositiveInteger = (value, option) => {
  if (value === undefined) {
    throw new TypeError(`${option} is required.`);
  }

  const parsed = Number.parseInt(value, 10);

  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000) {
    throw new TypeError(`${option} must be an integer from 1 through 1000.`);
  }

  return parsed;
};

/**
 * @param {readonly number[]} samples
 * @param {number} ratio
 */
const percentile = (samples, ratio) => {
  const sorted = samples.toSorted((left, right) => left - right);
  const index = Math.ceil(ratio * sorted.length) - 1;
  const selected = sorted[index];

  if (selected === undefined) {
    throw new RangeError("A percentile requires at least one sample.");
  }

  return selected;
};

/** @param {number} value */
const roundMilliseconds = (value) => Number(value.toFixed(2));

/** @param {BenchmarkCase} benchmarkCase */
const runProcess = (benchmarkCase) => {
  const startedAt = process.hrtime.bigint();
  const result = spawnSync(benchmarkCase.command, benchmarkCase.arguments, {
    encoding: "utf8",
    maxBuffer: MAX_CAPTURE_BYTES,
    timeout: PROCESS_TIMEOUT_MS,
  });
  const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;

  if (result.error !== undefined) {
    throw new Error(`${benchmarkCase.name} could not execute.`, {
      cause: result.error,
    });
  }

  if (result.signal !== null || result.status !== 0) {
    throw new Error(
      `${benchmarkCase.name} failed with status ${String(result.status)} and signal ${String(result.signal)}.`,
    );
  }

  return {
    elapsedMs,
    outputBytes:
      Buffer.byteLength(result.stdout, "utf8") +
      Buffer.byteLength(result.stderr, "utf8"),
  };
};

/**
 * @param {BenchmarkCase} benchmarkCase
 * @param {number} runs
 * @param {number} warmups
 */
const benchmark = (benchmarkCase, runs, warmups) => {
  Array.from({ length: warmups }, () => runProcess(benchmarkCase));

  const samples = Array.from({ length: runs }, () => runProcess(benchmarkCase));
  const lastSample = samples.at(-1);

  if (lastSample === undefined) {
    throw new RangeError("A benchmark requires at least one measured run.");
  }

  const samplesMs = samples.map((sample) => sample.elapsedMs);
  const outputBytes = lastSample.outputBytes;

  return {
    approximateTokensAtFourBytes: Math.ceil(outputBytes / 4),
    maxMs: roundMilliseconds(Math.max(...samplesMs)),
    name: benchmarkCase.name,
    outputBytes,
    p50Ms: roundMilliseconds(percentile(samplesMs, 0.5)),
    p95Ms: roundMilliseconds(percentile(samplesMs, 0.95)),
    runs,
    samplesMs: samplesMs.map(roundMilliseconds),
  };
};

const { values } = parseArgs({
  options: {
    runs: { default: String(DEFAULT_RUNS), type: "string" },
    warmups: { default: String(DEFAULT_WARMUPS), type: "string" },
  },
  strict: true,
});

const runs = parsePositiveInteger(values.runs, "--runs");
const warmups = parsePositiveInteger(values.warmups, "--warmups");

const report = {
  benchmarkVersion: "maia.cli-comparison/v1alpha1",
  cases: cases.map((benchmarkCase) => benchmark(benchmarkCase, runs, warmups)),
  host: {
    architecture: arch(),
    cpuCount: cpus().length,
    freeMemoryBytesAfterRuns: freemem(),
    nodeVersion: process.version,
    platform: platform(),
    release: release(),
    totalMemoryBytes: totalmem(),
  },
  methodology: {
    approximateTokenFormula: "ceil(outputBytes / 4)",
    maxCaptureBytes: MAX_CAPTURE_BYTES,
    processTimeoutMs: PROCESS_TIMEOUT_MS,
    sequential: true,
    warmups,
  },
};

process.stdout.write(`${JSON.stringify(report)}\n`);
