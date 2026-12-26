import console from "node:console";
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";

import { isDirectRun } from "../../../../scripts/dev/environment.mjs";
import {
  fileTimeSums,
  slowFileWeights,
} from "../../../../scripts/lib/testing/test-shards.mjs";

/**
 * Rewrites `test-shard-weights.json` from saved logs of the Node test jobs:
 * the Vitest default reporter's `✓ src/a.test.ts (3 tests) 1234ms` lines. A
 * file in two or more logs takes its mean time. It makes no network call.
 *
 * Usage: node services/node/scripts/shards/refresh-test-shard-weights.mjs <log> [<log> ...]
 *
 * With `--sums` first, it rewrites nothing: it prints the file time each
 * shard log holds at the committed weights' runner speed and exits 1 when one
 * shard holds more than a minute over another, the trigger to refresh the
 * weights. Pass the logs of one run split by the committed weights.
 */

const weightsFile = new URL("test-shard-weights.json", import.meta.url);

/** @param {ReadonlyArray<string>} logs */
const refresh = (logs) => {
  const weights = slowFileWeights(logs.map((log) => readFileSync(log, "utf8")));
  if (Object.keys(weights).length === 0) {
    throw new Error("The logs hold no Vitest report line of a slow test file.");
  }
  writeFileSync(weightsFile, `${JSON.stringify(weights, undefined, 2)}\n`);
};

/** @param {ReadonlyArray<string>} logs */
const report = (logs) => {
  /** @type {Readonly<Record<string, number>>} */
  const weights = JSON.parse(readFileSync(weightsFile, "utf8"));
  const { sums, unbalanced } = fileTimeSums(
    logs.map((log) => readFileSync(log, "utf8")),
    weights,
  );
  logs.forEach((log, index) => {
    console.info(`${String(sums[index])} s  ${log}`);
  });
  if (unbalanced) {
    console.error(
      "A shard holds more than a minute over another: refresh the weights.",
    );
    process.exitCode = 1;
  }
};

if (isDirectRun(import.meta.url)) {
  const sumsOnly = process.argv[2] === "--sums";
  const logs = process.argv.slice(sumsOnly ? 3 : 2);
  if (logs.length === 0) {
    throw new Error("Pass at least one saved log of a Node test job.");
  }
  if (sumsOnly) {
    report(logs);
  } else {
    refresh(logs);
  }
}
