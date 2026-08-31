import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import * as Effect from "effect/Effect";

import { runBoundedProcess } from "./process-tree.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const maximumConfigurationBudgetMilliseconds = 30_000;
const vitestBinary = resolve(
  packageDirectory,
  "node_modules/vitest/vitest.mjs",
);

const result = await Effect.runPromise(
  runBoundedProcess({
    arguments: [
      vitestBinary,
      "run",
      "src/configuration/writer.test.ts",
      "--testNamePattern",
      "keeps durable 4 KiB writes",
    ],
    command: process.execPath,
    cwd: packageDirectory,
    deadlineMilliseconds: maximumConfigurationBudgetMilliseconds,
    environment: {
      ...process.env,
      ["MAIA_NODE_RUN_CONFIGURATION_PERFORMANCE"]: "1",
    },
    stdio: "inherit",
  }),
);

if (result.timedOut) {
  throw new Error("The configuration write budget process timed out.");
}
if (result.signal !== null) {
  throw new Error(
    `The configuration write budget process ended with ${result.signal}.`,
  );
}
process.exitCode = result.code ?? 1;
