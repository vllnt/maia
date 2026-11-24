import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { URL } from "node:url";

import { isDirectRun } from "../../../scripts/dev/environment.mjs";
import { slowFileWeights } from "../../../scripts/lib/test-shards.mjs";

/**
 * Rewrites `test-shard-weights.json` from saved logs of the Node test jobs:
 * the Vitest default reporter's `✓ src/a.test.ts (3 tests) 1234ms` lines. A
 * file in two or more logs takes its mean time. It makes no network call.
 *
 * Usage: node services/node/scripts/refresh-test-shard-weights.mjs <log> [<log> ...]
 */

/** @param {ReadonlyArray<string>} logs */
const refresh = (logs) => {
  const weights = slowFileWeights(logs.map((log) => readFileSync(log, "utf8")));
  if (Object.keys(weights).length === 0) {
    throw new Error("The logs hold no Vitest report line of a slow test file.");
  }
  writeFileSync(
    new URL("test-shard-weights.json", import.meta.url),
    `${JSON.stringify(weights, undefined, 2)}\n`,
  );
};

if (isDirectRun(import.meta.url)) {
  const logs = process.argv.slice(2);
  if (logs.length === 0) {
    throw new Error("Pass at least one saved log of a Node test job.");
  }
  refresh(logs);
}
