import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

const minimumDerivedPort = 51_000;
const derivedPortCount = 10_000;
const repositoryRoot = realpathSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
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

const digest = createHash("sha256").update(repositoryRoot).digest();
const derivedPort =
  minimumDerivedPort + (digest.readUInt32BE(0) % derivedPortCount);
const port = parsePort(process.env.MAIA_SITE_E2E_PORT ?? String(derivedPort));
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
