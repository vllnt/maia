import { defineConfig, devices } from "@playwright/test";

/**
 * The static export (`pnpm build:export` first) in a real browser, served
 * the way a shell serves it (`e2e/export/static-host.ts`) behind the same
 * HTTPS front and test Node as the standalone specs. No Next server runs.
 * `window-minimum` is the desktop shell's smallest window.
 */
export default defineConfig({
  expect: { timeout: 15_000 },
  fullyParallel: false,
  globalSetup: "../e2e/export/global-setup.ts",
  outputDir: "../../../.artifacts/playwright/web-export",
  projects: [
    {
      name: "desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 900, width: 1440 },
      },
    },
    {
      name: "window-minimum",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 640, width: 960 },
      },
    },
  ],
  reporter: [["line"]],
  testDir: "../e2e/export",
  timeout: 60_000,
  use: {
    colorScheme: "light",
    // The front's certificate is self-signed and made for the run.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  workers: 1,
});
