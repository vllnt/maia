import { defineConfig } from "@playwright/test";

/**
 * The collaboration primitives' journeys (`e2e/primitives/`): the built
 * CLI against a fresh built Node per spec, with the stand-in Codex. No
 * browser and no Next server run. At most two specs run at once, each on
 * its own Node. The report holds one row per primitive.
 */
export default defineConfig({
  fullyParallel: false,
  outputDir: "../../../.artifacts/playwright/web-primitives",
  projects: [{ name: "cli" }],
  reporter: [
    ["line"],
    [
      "../e2e/primitives/report.ts",
      { outputFile: "../../../.artifacts/playwright/primitives-report.json" },
    ],
  ],
  testDir: "../e2e/primitives",
  testMatch: "**/*.spec.ts",
  timeout: 300_000,
  workers: 2,
});
