import { defineConfig, devices } from "@playwright/test";

import { webPorts } from "./scripts/ports.ts";

const { next } = webPorts().e2e;

/**
 * What the tablet projects skip: the export's specs, as every project does,
 * and the latency spec, whose reads do not change with the width. Desktop and
 * the phone width run it, since the mobile shell hosts every flow (D-381).
 */
const TABLETS_SKIP = ["export/**", "shell/latency.spec.ts"];

/**
 * The web app runs in a real browser against a test Node. Next serves the
 * production build here (`pnpm build` first); the spec starts the Node and
 * the HTTPS front, because the front needs the Node's port. One worker: the
 * host runs other builds, so the specs run one at a time.
 */
export default defineConfig({
  expect: { timeout: 15_000 },
  fullyParallel: false,
  // One seeded stack for the shell specs (`e2e/stack.ts`); the older specs start their own.
  globalSetup: "./e2e/global-setup.ts",
  outputDir: "../../.artifacts/playwright/web",
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 900, width: 1440 },
      },
    },
    // The frame's tablet layout spans 768 to 1099 px (`src/preview-shell/frame/layout.ts`):
    // both ends of it, as a tablet held either way.
    {
      name: "tablet-landscape",
      testIgnore: TABLETS_SKIP,
      // The older specs cover the `/sessions` pages at desktop and phone widths.
      testMatch: "shell/**/*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        hasTouch: true,
        isMobile: true,
        viewport: { height: 768, width: 1024 },
      },
    },
    {
      name: "tablet",
      testIgnore: TABLETS_SKIP,
      testMatch: "shell/**/*.spec.ts",
      use: {
        ...devices["Desktop Chrome"],
        hasTouch: true,
        isMobile: true,
        viewport: { height: 1024, width: 768 },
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
  // The JSON report feeds `pnpm --filter @maiaos/web flows:report` (e2e/flows.ts).
  reporter: [
    ["line"],
    ["json", { outputFile: "../../.artifacts/playwright/web-report.json" }],
  ],
  testDir: "./e2e",
  // The export's specs need its static host: `playwright.export.config.ts` runs them.
  testIgnore: "export/**",
  // The specs: `e2e/flows.test.ts` is a vitest check over them, not a spec.
  testMatch: "**/*.spec.ts",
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
