import { expect, type Page, test } from "@playwright/test";

import { refuseRead } from "../../codex/faked.ts";
import { PROJECTS, ROUTINES } from "../../flows/fixture.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  inProject,
  isMobile,
  projectUrl,
  seededOf,
  signIn,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * What a person sees while the Node has not answered yet, and when its
 * answer fails: a skeleton shaped like the page with a spinner, then a page
 * that says it could not load and offers a retry. The spec holds or fails
 * the Node's operations in the browser; the Node itself stays as seeded.
 */
const OPERATIONS = "**/panel/api/operations";

const PAGES = [
  { name: "Project", url: async () => projectUrl("web") },
  { name: "Agents", url: async () => inProject("web", "/agents") },
  { name: "Tasks", url: async () => inProject("web", "/tasks") },
  { name: "Routines", url: async () => inProject("web", "/routines") },
] as const;

/** Signs in, then opens `url` with every Node operation left unanswered. */
const openHeld = async (page: Page, url: string) => {
  await signIn(page);
  await page.route(OPERATIONS, () => {
    // No answer: the request stays open until the page leaves.
  });
  await page.goto(url);
  await whenHydrated(page);
};

/** Signs in, then opens `url` with every Node operation answered by an error. */
const openFailing = async (page: Page, url: string) => {
  await signIn(page);
  await page.route(OPERATIONS, (route) =>
    route.fulfill({
      body: JSON.stringify({ error: { code: "unavailable" } }),
      contentType: "application/json",
      status: 503,
    }),
  );
  await page.goto(url);
  await whenHydrated(page);
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "while the Node has not answered",
  { tag: "@flow:loading-and-errors" },
  () => {
    PAGES.map(({ name, url }) => {
      test(`${name} shows a skeleton of its shape with a spinner`, async ({
        page,
      }) => {
        await openHeld(page, await url());
        const skeleton = page.getByTestId("centre-skeleton");
        await expect(skeleton).toBeVisible();
        await expect(skeleton).toHaveAttribute(
          "data-shape",
          /^(chat|list|table)$/u,
        );
        await expect(
          page.getByRole("img", { name: "Waiting for the Node" }).first(),
        ).toBeVisible();
        await expectLayoutHolds(page);
      });
    });
  },
);

test.describe(
  "when the Node's answer fails",
  { tag: "@flow:loading-and-errors" },
  () => {
    test("the page says it could not load, and Try again reads it once the Node answers", async ({
      page,
    }) => {
      await openFailing(page, await projectUrl("web"));
      const alert = page.getByRole("alert").filter({
        hasText: "This page could not load",
      });
      await expect(alert).toBeVisible({ timeout: 20_000 });
      // The frame stays around the failed page.
      await expect(page.getByRole("banner")).toBeVisible();
      await expectLayoutHolds(page);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await alert.getByRole("button", { name: "Try again" }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
    });
  },
);

/** The bar's sentence for the Node: "Connected to …", "… is offline" or "Reconnecting to …". */
const NODE_STATE = /^(Connected to .+|.+ is offline|Reconnecting to .+)$/u;

/**
 * Expects the Node's state where a person reads it: the status mark in the
 * bar, or below 768 px, where the bar keeps the mark out, the first line of
 * the account menu, which this opens and closes again. It waits up to
 * `timeout` ms for `text`.
 */
const expectNodeState = async (page: Page, text: string, timeout = 30_000) => {
  if (!isMobile(page)) {
    await expect(
      page.getByRole("status").filter({ hasText: NODE_STATE }),
    ).toHaveText(text, { timeout });
    return;
  }
  await page.getByRole("button", { name: /^Account menu, /u }).click();
  await expect(page.getByRole("menu").getByText(NODE_STATE)).toHaveText(text, {
    timeout,
  });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
};

/** The person comes back to the window: the shell reads the Node again at once. */
const focusWindow = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("focus")));

test.describe(
  "when the Node stops answering after it answered",
  { tag: "@flow:loading-and-errors" },
  () => {
    test("the top bar says the Node is offline and the page keeps its data, then the bar says connected once the Node answers again", async ({
      page,
    }) => {
      await signIn(page);
      await page.goto(await projectUrl("web"));
      await whenHydrated(page);
      const heading = page.getByRole("heading", {
        level: 1,
        name: PROJECTS.web.name,
      });
      await expect(heading).toBeVisible();
      await expectNodeState(page, `Connected to ${PROJECTS.web.name}`);
      // The Node stops answering: every request fails before it reaches it.
      await page.route(OPERATIONS, (route) => route.abort("connectionrefused"));
      await focusWindow(page);
      await expectNodeState(page, `${PROJECTS.web.name} is offline`);
      await expect(heading).toBeVisible();
      // The Node answers again: the shell reads again 10 s after a failed read,
      // well before the 30 s safety read, so the bar says connected within 15 s.
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await expectNodeState(page, `Connected to ${PROJECTS.web.name}`, 15_000);
      await expect(heading).toBeVisible();
    });
  },
);

test.describe(
  "when the Node refuses a read after it answered",
  { tag: "@flow:loading-and-errors" },
  () => {
    test("a Routine's page drops what it showed once the Node refuses to read it, and says why", async ({
      page,
    }) => {
      // The Routine reads again on a Node change or at the 30 s safety read.
      test.setTimeout(90_000);
      const { routines } = await seededOf();
      await signIn(page);
      await page.goto(await inProject("web", `/routines/${routines.triage}`));
      await whenHydrated(page);
      const heading = page.getByRole("heading", {
        level: 1,
        name: ROUTINES.triage.name,
      });
      await expect(heading).toBeVisible();
      // The session's role no longer lets it read the Routine.
      await refuseRead(page, "routine.show");
      await expect(
        page.getByRole("alert").filter({
          hasText: "The Node does not let this session read this.",
        }),
      ).toBeVisible({ timeout: 45_000 });
      await expect(heading).toHaveCount(0);
    });
  },
);
