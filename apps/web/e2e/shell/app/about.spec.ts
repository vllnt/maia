import { expect, type Page, test } from "@playwright/test";

import { layNodeStatus } from "../../codex/faked/lay.ts";
import { collectErrors, shot } from "../../stack/page.ts";
import { openIn, urlOf } from "../layout/shell.ts";
import { openAsShell, sentOf } from "../layout/shell-host.ts";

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

/** Types About in the launcher, the one place the app offers it (a shell's own menu has its own About). */
const typeAbout = async (page: Page) => {
  await page.keyboard.press("Control+k");
  const launcher = page.getByRole("dialog", { name: "Launcher" });
  await launcher.getByRole("combobox").fill("About");
  return launcher;
};

/** Opens About from the launcher. */
const openAbout = async (page: Page) => {
  const launcher = await typeAbout(page);
  await launcher.getByRole("option", { name: /^About Maia/u }).click();
};

type Bridge = {
  readonly invoke: (command: string, parameters: unknown) => Promise<unknown>;
};

/**
 * Runs in the page at `pathname` alone (the sign-in page before it stays
 * a browser tab), beside the shell's bridge, before or after it (init
 * scripts run in no set order), and wraps it: `__shellAsked` lists the
 * commands the page sends the shell, and the capabilities answer waits for
 * `__shellRelease`.
 */
const holdCapabilities = (pathname: string) => {
  if (location.pathname !== pathname) return;
  const asked: string[] = [];
  Reflect.set(globalThis, "__shellAsked", asked);
  const released = new Promise((release) => {
    Reflect.set(globalThis, "__shellRelease", release);
  });
  const hold = (bridge: Bridge): Bridge => ({
    ...bridge,
    invoke: (command, parameters) => {
      asked.push(command);
      const answer = () => bridge.invoke(command, parameters);
      return command === "shell_capabilities"
        ? released.then(answer)
        : answer();
    },
  });
  const installed: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
    configurable: true,
    set: (bridge: Bridge) => {
      Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
        configurable: true,
        value: hold(bridge),
        writable: true,
      });
    },
  });
  if (installed !== undefined)
    Reflect.set(globalThis, "__TAURI_INTERNALS__", installed);
};

const askedOf = (page: Page) =>
  page.evaluate((): unknown => Reflect.get(globalThis, "__shellAsked"));

test(
  "About in a Nightly app names its channel, the app's version and build, and the Node's",
  { tag: "@flow:frame" },
  async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await layNodeStatus(page, {
      commit: NODE_COMMIT,
      version: "0.1.0-canary.195",
    });
    const url = await urlOf();
    await page.addInitScript(holdCapabilities, new URL(url).pathname);
    await openAsShell(page, url, { app: NIGHTLY });
    // The launcher takes typing while the shell has not answered what it
    // offers, and keeps it once the page mounts on its local Node (it then
    // reports ready) and reaches that Node through the shell.
    await expect.poll(() => askedOf(page)).toContain("shell_capabilities");
    const launcher = await typeAbout(page);
    expect(await askedOf(page)).not.toContain("shell_ready");
    await page.evaluate(() => {
      const release: unknown = Reflect.get(globalThis, "__shellRelease");
      if (typeof release === "function") Reflect.apply(release, undefined, []);
    });
    await expect.poll(() => askedOf(page)).toContain("shell_ready");
    await expect
      .poll(() => sentOf(page).then((sent) => sent.map(({ target }) => target)))
      .toContain("local");
    await expect(launcher.getByRole("combobox")).toHaveValue("About");
    await launcher.getByRole("option", { name: /^About Maia/u }).click();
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
    // The screenshot waits for the dialog's opening animation. `finished`
    // rejects with an AbortError when the page cancels an animation, and
    // that animation has ended too, so wait for each to settle.
    await page
      .getByRole("alertdialog")
      .evaluate((dialog) =>
        Promise.allSettled(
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
