import { access, readFile } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { fakeReads, operationOf } from "./codex/faked.ts";
import {
  pauseFileOf,
  policyFileText,
  runningVersion,
  seedUpdater,
  setPolicyElsewhere,
  UPDATER_NODE,
} from "./flows/updater.ts";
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
} from "./stack/page.ts";
import { type Stack, startStack, stopStack } from "./stack/stack.ts";

/**
 * The Updates page against the test Node. The Node answers every
 * `node.update.*` operation from the updater files that `seedUpdater` lays in
 * its state home, so the version, the check, the policy, the state, the pause
 * and the rollback are the Node's own behaviour. The page's request boundary
 * fakes what the test Node cannot give: the Session list (as the other specs
 * fake it) and an outage of the Node. One test holds the page's policy reads
 * for a moment, then lets them reach the Node, so another client's change
 * lands between the page's read and its press.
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

const policyOf = (page: Page) =>
  page
    .getByRole("region", { name: "Policy" })
    .getByRole("radiogroup", { name: "Update policy" });

const choiceOf = (page: Page, name: "Automatic" | "Manual" | "Notify") =>
  policyOf(page).getByRole("radio", { name });

/**
 * Presses one policy, waits for the Node's value to show it, checks the word
 * the Node wrote to the updater's file, and saves the view.
 */
const choose = async (
  page: Page,
  name: "Automatic" | "Manual" | "Notify",
  theme: "dark" | "light",
) => {
  await choiceOf(page, name).click();
  await expect(choiceOf(page, name)).toHaveAttribute("aria-checked", "true");
  expect(await policyFileText(stackOf().node.root)).toBe(name.toLowerCase());
  await expectNoViolations(page);
  await capture(page, theme, `policy-${name.toLowerCase()}`);
};

/** Opens the Updates page again after a reload, the page reads every value anew. */
const reopenUpdates = async (page: Page) => {
  await page.reload();
  await expect(page.getByTestId("version")).toBeVisible();
};

/**
 * Holds the page's `node.update.policy.get` reads until `release`, then lets
 * them reach the Node. `held` resolves on the first read it holds: the pass
 * before that read has ended by then.
 */
const holdPolicyReads = async (page: Page) => {
  const gate = Promise.withResolvers<true>();
  const first = Promise.withResolvers<true>();
  await page.route("**/panel/api/operations", async (route) => {
    if (operationOf(route)?.method !== "node.update.policy.get") {
      await route.fallback();
      return;
    }
    first.resolve(true);
    await gate.promise;
    await route.fallback();
  });
  return {
    held: first.promise,
    release: () => {
      gate.resolve(true);
    },
  };
};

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

test.describe(
  "the Updates page on a test Node",
  { tag: "@flow:older-updates" },
  () => {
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
      await expect(page.getByTestId("version")).toHaveText(
        UPDATER_NODE.version,
      );
      await expect(
        page.getByRole("region", { name: "Version" }).locator("time"),
      ).toHaveText("2026-11-20 09:30 UTC");
      await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
      await expect(stateOf(page)).toHaveText("Idle");
      await inBothThemes(page, "normal");
      expect(errors, "console errors").toEqual([]);
    });

    test("shows the channel, the running version and the release the updater found", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      const running = await runningVersion(stackOf().node.client);
      await seedUpdater(stackOf().node.root, { available: `${running}-next` });
      await signIn(page, stackOf());
      await openUpdates(page);
      await expect(page.getByTestId("channel")).toHaveText("canary");
      await expect(page.getByTestId("running")).toHaveText(running);
      const available = page.getByRole("region", { name: "Available" });
      await expect(available.getByTestId("release")).toHaveText(
        `${running}-next`,
      );
      await expect(available.getByTestId("checked")).toHaveText(
        "2026-11-25 06:00 UTC",
      );
      await expect(available).toContainText(
        "Installing a release from this page arrives in a later version.",
      );
      await expect(available.getByRole("button")).toHaveCount(0);
      await inBothThemes(page, "update-available");
      await seedUpdater(stackOf().node.root, { available: running });
      await reopenUpdates(page);
      await expect(available.getByTestId("release")).toHaveText("Up to date");
      await expect(available).not.toContainText("later version");
      await chooseTheme(page, "Dark");
      await inBothThemes(page, "up-to-date");
      expect(errors, "console errors").toEqual([]);
    });

    test("says when the updater has not checked yet, and names no release", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openUpdates(page);
      const available = page.getByRole("region", { name: "Available" });
      await expect(available.getByTestId("release")).toHaveText(
        "None recorded yet",
      );
      await expect(available.getByTestId("checked")).toHaveText(
        "Not checked yet",
      );
      await expect(available).not.toContainText("Up to date");
      expect(errors, "console errors").toEqual([]);
    });

    test("selects the policy the Node returns, sets each one, and keeps it across a reload", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openUpdates(page);
      await expect(choiceOf(page, "Automatic")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(policyOf(page).locator('[aria-checked="true"]')).toHaveCount(
        1,
      );
      await expectNoViolations(page);
      await capture(page, "dark", "policy-automatic");
      await choose(page, "Notify", "dark");
      await choose(page, "Manual", "dark");
      await chooseTheme(page, "Light");
      await expectNoViolations(page);
      await capture(page, "light", "policy-manual");
      await choose(page, "Notify", "light");
      await choose(page, "Automatic", "light");
      await choiceOf(page, "Manual").click();
      await expect(choiceOf(page, "Manual")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await reopenUpdates(page);
      await expect(choiceOf(page, "Manual")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(page.getByTestId("policy-error")).toHaveCount(0);
      expect(errors, "console errors").toEqual([]);
    });

    test("shows the Node's conflict for a stale revision, reads again, and keeps the newer policy", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      const { client, root } = stackOf().node;
      await signIn(page, stackOf());
      await openUpdates(page);
      await expect(choiceOf(page, "Automatic")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const reads = await holdPolicyReads(page);
      await reads.held;
      await setPolicyElsewhere(client, "notify");
      await choiceOf(page, "Manual").click();
      await expect(page.getByTestId("policy-error")).toHaveText(
        "The update policy changed after this revision was read; read it again.",
      );
      reads.release();
      await expect(choiceOf(page, "Notify")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(await policyFileText(root)).toBe("notify");
      await expect(page.getByTestId("policy-error")).toBeVisible();
      // On a phone the alert sits below the fold; the screenshot shows it.
      await page.getByTestId("policy-error").scrollIntoViewIfNeeded();
      await inBothThemes(page, "conflict");
      // The browser logs the Node's refusal (HTTP 409) as a console error; nothing else may appear.
      const conflict = /status of 409.*\/panel\/api\/operations/u;
      expect(
        errors.filter((error) => !conflict.test(error)),
        "console errors",
      ).toEqual([]);
      expect(errors.filter((error) => conflict.test(error))).toHaveLength(1);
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
      await expect(
        page.getByRole("region", { name: "State" }).getByText("release freeze"),
      ).toBeVisible();
      // The Node's own record of the pause: the flag file holds the reason.
      const flag = pauseFileOf(stackOf().node.root);
      expect(await readFile(flag, "utf8")).toBe("release freeze");
      await expect(
        page.getByRole("button", { name: "Resume updates" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Pause updates" }),
      ).toHaveCount(0);
      await expect(page.getByTestId("policy-paused")).toHaveText(
        "Updates are paused, and a pause wins over the policy: nothing installs until updates resume. Reason: release freeze",
      );
      await expect(choiceOf(page, "Automatic")).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await inBothThemes(page, "paused-over-policy");
      await page.getByRole("button", { name: "Resume updates" }).click();
      await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
      await expect(
        page.getByRole("button", { name: "Pause updates" }),
      ).toBeVisible();
      await expect(page.getByTestId("policy-paused")).toHaveCount(0);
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
      await expect(page.getByTestId("version")).toHaveText(
        UPDATER_NODE.version,
      );
      await expect(stateOf(page)).toHaveAttribute("data-kind", "idle");
      expect(errors, "console errors").toEqual([]);
    });
  },
);
