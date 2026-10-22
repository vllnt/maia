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
  if (!/^\d{4,5}$/u.test(value)) {
    throw new Error(
      "MAIA_SITE_E2E_PORT must be an integer from 1024 to 65535.",
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1024 || parsed > 65_535) {
    throw new Error(
      "MAIA_SITE_E2E_PORT must be an integer from 1024 to 65535.",
    );
  }
  return parsed;
};

/** The checkout's port block (scripts/dev/ports.mjs) keeps worktrees apart. */
const port = parsePort(
  process.env.MAIA_SITE_E2E_PORT ??
    String(checkoutPorts(repositoryRoot).siteE2e),
);
const previewUrl = process.env.NTK_PREVIEW_URL;
const baseURL = previewUrl ?? `http://127.0.0.1:${String(port)}`;

export default defineConfig({
  fullyParallel: false,
  outputDir: "../../.artifacts/playwright/site",
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { args: ["--headless=new"] },
        viewport: { height: 900, width: 1280 },
      },
    },
    {
      name: "webkit",
      use: {
        ...devices["Desktop Safari"],
        viewport: { height: 900, width: 1280 },
      },
    },
  ],
  reporter: [["line"]],
  testDir: "./e2e",
  use: {
    baseURL,
    colorScheme: "light",
    headless: true,
    trace: "retain-on-failure",
  },
  webServer:
    previewUrl === undefined
      ? {
          command: `pnpm exec next start --hostname 127.0.0.1 --port ${String(port)}`,
          reuseExistingServer: false,
          url: baseURL,
        }
      : undefined,
  workers: 1,
});
