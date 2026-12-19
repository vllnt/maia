import { readFileSync } from "node:fs";

import { defineConfig, devices } from "@playwright/test";

import { webPorts } from "./scripts/ports.ts";

const { next } = webPorts().e2e;

/** A spec file's excluded tests, by title path, each with the projects it fails in. */
type Exclusions = Readonly<
  Record<
    string,
    Readonly<Record<string, { readonly projects: readonly string[] }>>
  >
>;

const escaped = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

/**
 * The tests CI leaves out in the projects they fail in, each with its cause
 * and owner: a failing test stays on this list until it passes, and local
 * runs still run it. The list never grows
 * (development.mdx#baselines-never-grow), and `e2e/ci-exclusions.test.ts`
 * fails on an entry whose test no spec has. Playwright matches `grepInvert`
 * against the project, the file and each title of the path followed by its
 * own tags, joined by spaces.
 */
const CI_EXCLUDED = Object.entries(
  JSON.parse(
    readFileSync(
      new URL("playwright.ci-exclusions.json", import.meta.url),
      "utf8",
    ),
  ) as Exclusions,
).flatMap(([file, tests]) =>
  Object.entries(tests).flatMap(([title, { projects }]) =>
    projects.map((project) => {
      const tags = String.raw`(?: @\S+)*`;
      const path = [project, file, ...title.split(" › ")].map(escaped);
      return new RegExp(`^${path.join(`${tags} `)}${tags}$`, "u");
    }),
  ),
);

/**
 * What the phone width skips besides the export's specs: the specs that
 * check no layout, so desktop alone runs them. The Node's change stream
 * (`changes.spec.ts`, which also adds a Session to the shared Node each
 * run) and the printed link's address handling (`printed-link.spec.ts`;
 * `signed-out.spec.ts` signs in at every width) read the same at any width.
 */
const MOBILE_SKIP = [
  "export/**",
  "shell/changes.spec.ts",
  "shell/printed-link.spec.ts",
];

/**
 * What the tablet projects skip: what the phone width skips, the latency
 * spec, whose reads do not change with the width, the launcher, which
 * takes the desktop path at tablet widths, and the Node switch, whose rail
 * field reads the same between the two. Desktop and the phone width run
 * them, since the mobile shell hosts every flow (D-381).
 */
const TABLETS_SKIP = [
  ...MOBILE_SKIP,
  "shell/latency.spec.ts",
  "shell/launcher.spec.ts",
  "shell/nodes.spec.ts",
  "shell/session-search.spec.ts",
];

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
  grepInvert: process.env.CI === "true" ? CI_EXCLUDED : undefined,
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
      testIgnore: MOBILE_SKIP,
      use: {
        ...devices["Desktop Chrome"],
        hasTouch: true,
        isMobile: true,
        viewport: { height: 844, width: 390 },
      },
    },
    // WebKit, the iOS shell's engine, at the phone's size with an iPhone's
    // user agent and touch. Its scroll anchoring stands in for iOS 26, which
    // has none, once the scroll spec turns it off.
    {
      grep: /scroll-anchor\.spec\.ts|@phone-actions/u,
      name: "mobile-webkit",
      testMatch: ["shell/scroll-anchor.spec.ts", "shell/fork.spec.ts"],
      use: {
        ...devices["iPhone 13"],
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
  // The primitives' journeys use no browser: `playwright.primitives.config.ts` runs them.
  testIgnore: ["export/**", "primitives/**"],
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
