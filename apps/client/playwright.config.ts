import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

import { checkoutPorts } from "../../scripts/dev/isolation.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const parsePort = (value: string): number => {
  if (!/^[0-9]{4,5}$/u.test(value)) {
    throw new Error(
      "MAIA_CLIENT_E2E_PORT must be an integer from 1024 to 65535.",
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1024 || parsed > 65_535) {
    throw new Error(
      "MAIA_CLIENT_E2E_PORT must be an integer from 1024 to 65535.",
    );
  }
  return parsed;
};

/** The checkout's port block (scripts/dev/ports.mjs) keeps worktrees apart. */
const port = parsePort(
  process.env.MAIA_CLIENT_E2E_PORT ??
    String(checkoutPorts(repositoryRoot).clientE2e),
);

export default defineConfig({
  outputDir: "../../.artifacts/playwright/client",
  projects: [
    {
      grep: /@desktop(?!-webkit)/,
      name: "desktop-chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { height: 960, width: 1440 },
      },
    },
    {
      grep: /@desktop-webkit/,
      name: "desktop-webkit",
      use: {
        ...devices["Desktop Safari"],
        browserName: "webkit",
        viewport: { height: 960, width: 1440 },
      },
    },
    {
      grep: /@mobile/,
      name: "mobile-chromium",
      use: {
        ...devices["Pixel 7"],
      },
    },
  ],
  reporter: [["line"]],
  testDir: "./e2e",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    colorScheme: "light",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `node scripts/serve-export.mjs --port ${String(port)}`,
    reuseExistingServer: false,
    url: `http://127.0.0.1:${port}`,
  },
});
