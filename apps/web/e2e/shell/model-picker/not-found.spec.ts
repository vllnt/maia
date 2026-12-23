import { expect, type Page, test } from "@playwright/test";

import { expectLayoutHolds } from "../layout/layout.ts";
import {
  inProject,
  openIn,
  projectUrl,
  urlOf,
  watchErrors,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * An address the Node holds nothing for shows a quiet page inside the frame
 * and the way home, never a crash or another record. The checks read what
 * the person sees, not a status code: the static app answers every address
 * with the same document.
 */
type Missing = { readonly name: string; readonly url: () => Promise<string> };

const NOTHING_HERE: readonly Missing[] = [
  { name: "Workspace", url: async () => urlOf("/w/no-such-workspace") },
  { name: "Project", url: async () => inProject("web", "/p/no-such-project") },
  {
    name: "Session",
    url: async () => projectUrl("web", "/s/no-such-session"),
  },
  { name: "Agent", url: async () => inProject("web", "/agents/no-such-agent") },
  {
    name: "Routine",
    url: async () => inProject("web", "/routines/no-such-routine"),
  },
  { name: "page", url: async () => urlOf("/no-such-page") },
];

const expectNothingHere = async (page: Page) => {
  await expect(
    page.getByRole("heading", { level: 1, name: "Nothing here" }),
  ).toBeVisible();
  await expect(
    page.getByText("This page does not exist, or it moved."),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to Home" }),
  ).toHaveAttribute("href", "/preview");
};

test.describe(
  "addresses the Node holds nothing for",
  { tag: "@flow:not-found" },
  () => {
    NOTHING_HERE.map(({ name, url }) => {
      test(`an unknown ${name} shows Nothing here with the way home`, async ({
        page,
      }) => {
        const errors = watchErrors(page);
        await openIn(page, await url());
        await whenHydrated(page);
        await expectNothingHere(page);
        // The frame stays around the page.
        await expect(page.getByRole("banner")).toBeVisible();
        await expectLayoutHolds(page);
        // A read the Node answers "not found" logs no page error.
        expect(
          errors.filter((error) => !/\b404\b/u.test(error)),
          "console errors",
        ).toEqual([]);
      });
    });

    test("Back to Home leads to a Workspace of the Node", async ({ page }) => {
      await openIn(page, await inProject("web", "/p/no-such-project"));
      await page.getByRole("link", { name: "Back to Home" }).click();
      await expect(page).toHaveURL(/\/preview(\/w\/[^/]+)?$/u);
      await expect(
        page.getByRole("heading", { level: 1, name: "Nothing here" }),
      ).toHaveCount(0);
    });

    test("an unknown task says it no longer exists", async ({ page }) => {
      await openIn(page, await inProject("web", "/tasks/no-such-task"));
      await expect(page.getByText("This task no longer exists.")).toBeVisible();
      await expectLayoutHolds(page);
    });
  },
);
