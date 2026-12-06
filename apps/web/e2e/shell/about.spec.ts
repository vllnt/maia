import { expect, type Page, test } from "@playwright/test";

import { layNodeStatus } from "../faked.ts";
import { collectErrors, shot } from "../page.ts";

import { openIn, urlOf } from "./shell.ts";
import { openAsShell } from "./shell-host.ts";

/**
 * About names the running build (APP-LIFECYCLE item 1): the channel, the
 * version and build commit of the app a shell runs, and the Node's, read
 * from the shell's capabilities and the Node's `node.status`, never from
 * the page itself.
 */
const APP_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const NODE_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const NIGHTLY = {
  buildCommit: APP_COMMIT,
  channel: "nightly",
  version: "0.1.0-canary.195",
} as const;

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

/** The rows of About's build list, label and value. */
const aboutRowsOf = (page: Page) =>
  page.getByTestId("about-build").locator("dt, dd").allTextContents();

/** Opens About from the launcher, the one place the app offers it (a shell's own menu has its own About). */
const openAbout = async (page: Page) => {
  await page.keyboard.press("Control+k");
  const launcher = page.getByRole("dialog", { name: "Launcher" });
  await launcher.getByRole("combobox").fill("About");
  await launcher.getByRole("option", { name: /^About Maia/u }).click();
};

test(
  "About in a Nightly app names its channel, the app's version and build, and the Node's",
  { tag: "@flow:frame" },
  async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await layNodeStatus(page, {
      commit: NODE_COMMIT,
      version: "0.1.0-canary.195",
    });
    await openAsShell(page, await urlOf(), { app: NIGHTLY });
    await openAbout(page);
    await expect(
      page.getByRole("alertdialog", { name: "About Maia Nightly" }),
    ).toBeVisible();
    await expect
      .poll(() => aboutRowsOf(page))
      .toEqual([
        "Channel",
        "Nightly",
        "App version",
        "0.1.0-canary.195",
        "App build",
        "0123456",
        "Node version",
        "0.1.0-canary.195",
        "Node build",
        "fedcba9",
      ]);
    // The screenshot waits for the dialog's opening animation.
    await page
      .getByRole("alertdialog")
      .evaluate((dialog) =>
        Promise.all(
          dialog
            .getAnimations({ subtree: true })
            .map(({ finished }) => finished),
        ),
      );
    await shot(page, `about-dialog-${testInfo.project.name}`);
    await page.keyboard.press("Escape");
    await openIn(page, await urlOf("/settings/node"));
    const versions = page.getByRole("region", { name: "Versions" });
    await expect(versions.getByText("0123456")).toBeVisible();
    await expect(versions.getByText("fedcba9")).toBeVisible();
    await expect(versions.getByText("Nightly")).toBeVisible();
    await versions.scrollIntoViewIfNeeded();
    await shot(page, `about-settings-${testInfo.project.name}`);
    expect(errors, "console errors").toEqual([]);
  },
);

test(
  "About in a browser tab names the channel and the Node's build, and no app",
  { tag: "@flow:frame" },
  async ({ page }) => {
    const errors = collectErrors(page);
    await layNodeStatus(page, { commit: NODE_COMMIT, version: "0.1.0" });
    await openIn(page, await urlOf());
    await openAbout(page);
    await expect
      .poll(() => aboutRowsOf(page))
      .toEqual([
        "Channel",
        "Stable",
        "Node version",
        "0.1.0",
        "Node build",
        "fedcba9",
      ]);
    expect(errors, "console errors").toEqual([]);
  },
);
