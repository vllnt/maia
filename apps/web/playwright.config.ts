import { defineConfig, devices } from "@playwright/test";

import { webPorts } from "./scripts/ports.ts";

const { next } = webPorts().e2e;

/**
 * The web app runs in a real browser against a test Node. Next serves the
 * production build here (`pnpm build` first); the spec starts the Node and
 * the HTTPS front, because the front needs the Node's port. One worker: the
 * host runs other builds, so the specs run one at a time.
 */
export default defineConfig({
  expect: { timeout: 15_000 },
  fullyParallel: false,
  outputDir: "../../.artifacts/playwright/web",
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 900, width: 1440 },
      },
    },
    {
      name: "mobile",
      use: {
        ...devices["Desktop Chrome"],
        hasTouch: true,
        isMobile: true,
        viewport: { height: 844, width: 390 },
      },
    },
  ],
  reporter: [["line"]],
  testDir: "./e2e",
  timeout: 60_000,
  use: {
    colorScheme: "light",
    // The front's certificate is self-signed and made for the run.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node .next/standalone/apps/web/server.js",
    env: { ["HOSTNAME"]: "127.0.0.1", ["PORT"]: String(next) },
    reuseExistingServer: false,
    timeout: 60_000,
    url: `http://127.0.0.1:${String(next)}/sessions`,
  },
  workers: 1,
});
