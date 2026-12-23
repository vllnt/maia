import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import { throwIfInterrupted } from "../checks/interrupt.mjs";
import { unavailable } from "../checks/measurement.mjs";

import { jsonLines } from "./runtime.mjs";

/**
 * The `terminal` suite (TM0, D-175) and the `node` suite's
 * `node.idle.memory.bytes`: `terminal/runner.mjs` runs in a process of its
 * own and prints one sample per line, which the snapshot checks.
 */

/** @typedef {import("./runtime.mjs").Sample} Sample */
/** @typedef {Readonly<{ home: string; quick?: boolean; root: string }>} TerminalContext */

const runner = fileURLToPath(
  new URL("../../terminal/runner.mjs", import.meta.url),
);

/**
 * @param {TerminalContext} context @param {ReadonlyArray<string>} flags
 * @param {string} metric the row that explains a failure
 * @returns {ReadonlyArray<Sample>}
 */
const runnerSamples = (context, flags, metric) => {
  if (platform() !== "linux")
    return [
      unavailable(metric, `the suite measures Linux so far, not ${platform()}`),
    ];
  // The checkout's own Node: --base measures the base's, not this one's.
  const arguments_ = [runner, ...flags, "--root", context.root];
  const result = spawnSync(process.execPath, arguments_, {
    cwd: context.root,
    encoding: "utf8",
    env: { ...process.env, ["MAIA_HOME"]: context.home },
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
    timeout: 40 * 60_000,
  });
  throwIfInterrupted(result);
  const samples = jsonLines(result.stdout)
    .filter((line) => typeof line.metric === "string")
    .map((line) => /** @type {Sample} */ (line));
  return result.status === 0 && samples.length > 0
    ? samples
    : [
        unavailable(
          metric,
          `the terminal runner failed (${String(result.error?.message ?? result.status ?? result.signal)})`,
        ),
      ];
};

/** @param {TerminalContext} context */
export const terminalSamples = (context) =>
  runnerSamples(
    context,
    context.quick === true ? ["--quick"] : [],
    "terminal.memory.bytes",
  );

/** @param {TerminalContext} context */
export const nodeIdleSamples = (context) =>
  runnerSamples(context, ["--node"], "node.idle.memory.bytes");
