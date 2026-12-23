import { defineConfig, devices } from "@playwright/test";

/**
 * The panel runs in a real browser against a test Node (`e2e/test-node/`).
 * One worker: the host runs other builds, so the specs run one at a time.
 */
export default defineConfig({
  expect: { timeout: 15_000 },
  fullyParallel: false,
  outputDir: "../../.artifacts/playwright/panel",
  projects: [
    {
      name: "test-node-desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 960, width: 1440 },
      },
    },
    {
      name: "test-node-mobile",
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
  testMatch: "**/*.spec.ts",
  timeout: 60_000,
  use: { colorScheme: "light", trace: "retain-on-failure" },
  workers: 1,
});
