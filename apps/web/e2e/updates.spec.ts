import { access, readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { fakeReads } from "./faked.ts";
import {
  chooseTheme,
  closeSidebar,
  collectErrors,
  crumbsOf,
  expectNoViolations,
  openSidebar,
  shot,
  sidebarOf,
  signIn,
} from "./page.ts";
import { type Stack, startStack, stopStack } from "./stack.ts";
import { pauseFileOf, seedUpdater, UPDATER_NODE } from "./updater.ts";

/**
 * The Updates page against the test Node. The Node answers every
 * `node.update.*` operation from the updater files that `seedUpdater` lays in
 * its state home, so the version, the state, the pause and the rollback are
 * the Node's own behaviour. The page's request boundary fakes two answers the
 * test Node cannot give: the Session list (as the other specs fake it) and
 * an outage of the Node.
 */
const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

/** The pages the front's gateway shows while the Node restarts: a reply that no Node sent. */
const GATEWAY_PAGE = "<!doctype html><title>Gateway</title>Node restarting\n";

/** Answers every request to `/panel/` with the gateway's page while `outage.down` is true. */
const simulateOutage = async (page: Page) => {
  const outage = { down: false };
  await page.route("**/panel/**", async (route) => {
    if (outage.down) {
      await route.fulfill({
        body: GATEWAY_PAGE,
        contentType: "text/html",
        status: 200,
      });
      return;
    }
    await route.fallback();
  });
  return outage;
};

const nodeRowOf = (page: Page) =>
  sidebarOf(page).getByRole("status", { name: "Node status: Connected" });

/** Opens the Updates page the way a person does: from the sidebar's Node row. */
const openUpdates = async (page: Page) => {
  await openSidebar(page);
  await nodeRowOf(page).getByRole("link").click();
  await expect(crumbsOf(page)).toContainText("Updates");
  await expect(page.getByTestId("version")).toBeVisible();
  await closeSidebar(page);
};

const stateOf = (page: Page) => page.getByTestId("update-state");

/** A screenshot named for the project (desktop or mobile), the theme and the view. */
const capture = (page: Page, theme: "dark" | "light", view: string) =>
  shot(page, `${test.info().project.name}-${theme}-updates-${view}`);

/** Checks the view in the dark theme, saves its screenshot, then does the same in the light theme. */
const inBothThemes = async (page: Page, view: string) => {
  await expectNoViolations(page);
  await capture(page, "dark", view);
  await chooseTheme(page, "Light");
  await expectNoViolations(page);
  await capture(page, "light", view);
};

test.describe("the Updates page on a test Node", () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    run.stack = await startStack();
  });

  test.afterAll(async () => {
    await stopStack(run.stack);
  });

  test.beforeEach(async ({ page }) => {
    await seedUpdater(stackOf().node.root);
    await fakeReads(page, stackOf().seeded);
  });

  // A poll can be in flight when a test ends; this waits for it and drops its error.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("opens from the Node row and shows the version and the state the Node returns", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, stackOf());
    await openSidebar(page);
    await expect(page.getByTestId("node-version")).toHaveText(
      UPDATER_NODE.version,
    );
    await closeSidebar(page);
    await openUpdates(page);
    await expect(page).toHaveURL(/\/updates$/u);
    await expect(
      page.getByRole("heading", { level: 2, name: "Updates" }),
    ).toBeVisible();
    await expect(page.getByTestId("version")).toHaveText(UPDATER_NODE.version);
    await expect(
      page.getByRole("region", { name: "Version" }).locator("time"),
    ).toHaveText("2026-11-20 09:30 UTC");
    await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
    await expect(stateOf(page)).toHaveText("Idle");
    await inBothThemes(page, "normal");
    expect(errors, "console errors").toEqual([]);
  });

  test("holds the places for a later version: no update number, no selected policy", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, stackOf());
    await openUpdates(page);
    const available = page.getByRole("region", { name: "Available" });
    await expect(available).toHaveText(
      /Available\s*Update check arrives in a later version\./u,
    );
    await expect(available.getByRole("button")).toHaveCount(0);
    await expect(available.locator("p")).not.toHaveText(/\d/u);
    const policy = page.getByRole("region", { name: "Policy" });
    await expect(policy).toContainText(
      "Update policy arrives in a later version.",
    );
    const control = policy.getByRole("radiogroup", { name: "Update policy" });
    await expect(control).toHaveAttribute("aria-disabled", "true");
    await expect(control.getByRole("radio")).toHaveText([
      "Automatic",
      "Notify",
      "Manual",
    ]);
    await expect(control.locator('[aria-checked="true"]')).toHaveCount(0);
    await expect(control.locator('[data-state="on"]')).toHaveCount(0);
    await expectNoViolations(page);
    expect(errors, "console errors").toEqual([]);
  });

  test("pauses with a reason and resumes, and the state follows the Node", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, stackOf());
    await openUpdates(page);
    await page
      .getByRole("textbox", { name: "Pause reason" })
      .fill("release freeze");
    await page.getByRole("button", { name: "Pause updates" }).click();
    await expect(stateOf(page)).toHaveAttribute("data-kind", "paused");
    await expect(page.getByText("release freeze")).toBeVisible();
    // The Node's own record of the pause: the flag file holds the reason.
    const flag = pauseFileOf(stackOf().node.root);
    expect(await readFile(flag, "utf8")).toBe("release freeze");
    await expect(
      page.getByRole("button", { name: "Resume updates" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Pause updates" }),
    ).toHaveCount(0);
    await inBothThemes(page, "paused");
    await page.getByRole("button", { name: "Resume updates" }).click();
    await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
    await expect(
      page.getByRole("button", { name: "Pause updates" }),
    ).toBeVisible();
    await expect(access(flag)).rejects.toThrow();
    expect(errors, "console errors").toEqual([]);
  });

  test("previews a rollback, asks for a confirmation, then shows the Node's receipt", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    await signIn(page, stackOf());
    await openUpdates(page);
    await page.getByRole("button", { name: "Roll back…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Roll back here?" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("rollback-from")).toHaveText(
      UPDATER_NODE.version,
    );
    await expect(dialog.getByTestId("rollback-expiry")).toContainText(" UTC");
    await expectNoViolations(page);
    await capture(page, "dark", "rollback-dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
    await chooseTheme(page, "Light");
    await page.getByRole("button", { name: "Roll back…" }).click();
    await expect(dialog).toBeVisible();
    await expectNoViolations(page);
    await capture(page, "light", "rollback-dialog");
    await dialog.getByRole("button", { name: "Roll back here" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("rollback-receipt")).toContainText(
      `Rollback of here from ${UPDATER_NODE.version} requested`,
    );
    await expect(stateOf(page)).toHaveAttribute(
      "data-kind",
      "rollback-requested",
    );
    await expectNoViolations(page);
    expect(errors, "console errors").toEqual([]);
  });

  test("says Node restarting while the Node does not answer, then recovers without a reload", async ({
    page,
  }) => {
    const errors = collectErrors(page);
    const outage = await simulateOutage(page);
    await signIn(page, stackOf());
    await openUpdates(page);
    outage.down = true;
    const restarting = page.getByTestId("node-restarting");
    await expect(restarting).toContainText("Node restarting");
    await expect(page.getByTestId("updates-unavailable")).toHaveCount(0);
    await inBothThemes(page, "restarting");
    outage.down = false;
    await expect(restarting).toBeHidden();
    await expect(page.getByTestId("version")).toHaveText(UPDATER_NODE.version);
    await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
    expect(errors, "console errors").toEqual([]);
  });
});
