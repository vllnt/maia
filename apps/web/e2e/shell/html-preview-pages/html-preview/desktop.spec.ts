import { readFileSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { STAND_IN_SCRIPT } from "../html-preview-pages.ts";

import { rootUrl } from "./shared.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

/**
 * The desktop shell's policy, read from the shell's own configuration, with
 * `frame-src` swapped when a test asks what one changed rule would do.
 */
const desktopPolicy = (frameSource?: string) => {
  const configuration: unknown = JSON.parse(
    readFileSync(
      new URL(
        "../../../../../desktop/src-tauri/tauri.conf.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const rules = fieldOf(
    fieldOf(fieldOf(configuration, "app"), "security"),
    "csp",
  );
  if (!isRecord(rules))
    throw new Error("The desktop configuration names no content policy.");
  return Object.entries(rules)
    .map(([name, sources]) =>
      name === "frame-src" && frameSource !== undefined
        ? `${name} ${frameSource}`
        : `${name} ${typeof sources === "string" ? sources : ""}`,
    )
    .join("; ");
};

/**
 * Opens a stand-in page on the app's origin under `policy`. It frames the
 * static document and a `srcdoc` frame, both sandboxed, and this answers
 * what the two posted to it after a moment.
 */
const heardUnder = async (page: Page, policy: string) => {
  const host = await rootUrl("/html-preview/policy-stand-in");
  await page.route(host, (route) =>
    route.fulfill({
      body: `<!doctype html><title>stand-in</title><body><script src="/html-preview/policy-stand-in.js"></script>`,
      contentType: "text/html",
      headers: Object.fromEntries([["content-security-policy", policy]]),
    }),
  );
  await page.route(`${host}.js`, (route) =>
    route.fulfill({ body: STAND_IN_SCRIPT, contentType: "text/javascript" }),
  );
  await page.goto(host);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1000);
  return page.evaluate<unknown>("globalThis.heard");
};

/**
 * Why the frame is a static document and not `srcdoc`: under the desktop
 * shell's policy (`script-src 'self'`), which a `srcdoc` frame inherits,
 * nothing inline runs.
 */
test.describe("the frame under the desktop shell's policy", () => {
  test(
    "as the shell ships, no frame loads: the preview is not offered there",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      expect(desktopPolicy()).toContain("frame-src 'none'");
      expect(await heardUnder(page, desktopPolicy())).toEqual([]);
    },
  );

  test(
    "allowed to frame its own origin, the static document runs and a srcdoc frame still runs nothing",
    { tag: "@flow:session-html-preview" },
    async ({ page }) => {
      expect(await heardUnder(page, desktopPolicy("'self'"))).toEqual([
        "maia.html-preview.ready",
      ]);
    },
  );
});
