import { expect, type Page, test } from "@playwright/test";

import { PROJECTS } from "../fixture.ts";

import { expectLayoutHolds } from "./layout.ts";
import { inProject, projectUrl, signIn, whenHydrated } from "./shell.ts";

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
  { name: "Goals", url: async () => inProject("web", "/goals") },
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
