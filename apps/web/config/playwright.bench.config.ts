import { defineConfig, devices } from "@playwright/test";

import { webPorts } from "../scripts/front/ports.ts";

const { next } = webPorts().e2e;

/**
 * The list benchmark (`e2e/bench`): one desktop Chromium against the
 * production build and a test Node it seeds itself, one worker, so nothing
 * else runs in the browser while it measures. `pnpm build` first.
 */
export default defineConfig({
  fullyParallel: false,
  outputDir: "../../../.artifacts/playwright/web-bench",
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 900, width: 1440 },
      },
    },
  ],
  reporter: [["line"]],
  testDir: "../e2e/bench",
  testMatch: "**/*.bench.ts",
  timeout: 45 * 60_000,
  use: { colorScheme: "light", ignoreHTTPSErrors: true },
  webServer: {
    command: "node .next/standalone/apps/web/server.js",
    cwd: "..",
    env: { ["HOSTNAME"]: "127.0.0.1", ["PORT"]: String(next) },
    reuseExistingServer: false,
    timeout: 60_000,
    url: `http://127.0.0.1:${String(next)}/sessions`,
  },
  workers: 1,
});
