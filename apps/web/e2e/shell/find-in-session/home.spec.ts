import { expect, type Page, test } from "@playwright/test";

import { LOAD_COUNT, PROJECTS } from "../../flows/fixture.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  inProject,
  isMobile,
  openIn,
  openRail,
  projectUrl,
  sidebar,
  watchPage,
} from "../layout/shell.ts";

/**
 * Workspace Home: every Session of the Workspace's Projects in one list of
 * compact rows, grouped by status, with filters in the address, the list's
 * keys and Retry on a failed row. The Load Workspace holds 105+ Sessions.
 */
test.skip(
  ({ viewport }) =>
    (viewport?.width ?? 0) >= 768 && (viewport?.width ?? 0) < 1100,
  "Home's checks run at the desktop and phone widths; the tablet band runs `overflow.spec.ts`.",
);

const rows = (page: Page) => page.locator("[data-home-row]");

/** The rows wholly inside the window. */
const rowsInView = (page: Page) =>
  rows(page).evaluateAll(
    (all) =>
      all.filter((row) => {
        const box = row.getBoundingClientRect();
        return (
          box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight
        );
      }).length,
  );

test.describe(
  "Workspace Home lists every Session across the Projects",
  { tag: "@flow:workspace-home" },
  () => {
    test("shows 25 or more compact rows at 1440 by 900, grouped, with nothing sideways", async ({
      page,
    }) => {
      test.skip(isMobile(page), "The phone shows two-line rows.");
      const watched = watchPage(page);
      await openIn(page, await inProject("load"));
      await expect(rows(page).first()).toBeVisible();
      // The groups count every Session; the page renders the rows near the viewport (`WindowedList`).
      const counts = await page
        .locator("[data-home-list] h2 span")
        .allTextContents();
      expect(
        counts.reduce((sum, count) => sum + Number(count), 0),
      ).toBeGreaterThanOrEqual(LOAD_COUNT);
      expect(await rows(page).count()).toBeLessThan(LOAD_COUNT);
      expect(await rowsInView(page)).toBeGreaterThanOrEqual(25);
      const height = await rows(page)
        .first()
        .evaluate((row) => row.getBoundingClientRect().height);
      expect(height).toBeGreaterThanOrEqual(28);
      expect(height).toBeLessThanOrEqual(32);
      await expectNoHorizontalOverflow(page);
      expectQuiet(watched);
    });

    test("on a phone, full-width rows and a filter sheet, nothing sideways", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "The filter sheet is the phone's.");
      const watched = watchPage(page);
      await openIn(page, await inProject("load"));
      await expect(rows(page).first()).toBeVisible();
      await expectNoHorizontalOverflow(page);
      const width = await rows(page)
        .first()
        .evaluate((row) => row.getBoundingClientRect().width);
      expect(width).toBeGreaterThan(340);
      await page.getByRole("button", { name: /^Filters/u }).click();
      const sheet = page.getByRole("dialog", { name: "Filter Sessions" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("button", { exact: true, name: "Ready" }).click();
      await expect(page).toHaveURL(/[?&]status=idle/u);
      await expectNoHorizontalOverflow(page);
      expectQuiet(watched);
    });

    test("keeps the status filter in the address across a reload", async ({
      page,
    }) => {
      test.skip(isMobile(page), "The phone's sheet is checked above.");
      await openIn(page, await inProject("web"));
      await expect(rows(page).first()).toBeVisible();
      await page.getByRole("button", { exact: true, name: "Finished" }).click();
      await expect(page).toHaveURL(/[?&]status=done/u);
      const groups = page.locator("[data-home-list] h2");
      await expect(groups).toHaveText([/^Finished\s*\d+$/u]);
      await page.reload();
      await expect(
        page.getByRole("button", { exact: true, name: "Finished" }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(groups).toHaveText([/^Finished\s*\d+$/u]);
    });

    test("j and k move, x selects, Enter opens the Session", async ({
      page,
    }) => {
      test.skip(isMobile(page), "A phone has no keyboard.");
      await openIn(page, await inProject("load"));
      await expect(rows(page).first()).toBeVisible();
      const linkAt = (index: number) => rows(page).nth(index).getByRole("link");
      await page.locator("[data-home-list]").focus();
      await page.keyboard.press("j");
      await page.keyboard.press("j");
      await expect(linkAt(1)).toBeFocused();
      await page.keyboard.press("k");
      await expect(linkAt(0)).toBeFocused();
      await page.keyboard.press("x");
      await expect(page.getByText("1 selected")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByText("1 selected")).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/s\/[^/]+$/u);
    });

    test(
      "a failed Session shows its error, and Retry opens it with the composer holding a retry",
      { tag: "@flow:session-failed" },
      async ({ page }) => {
        await openIn(page, await inProject("web"));
        await expect(rows(page).first()).toBeVisible();
        const retry = page.getByRole("button", { name: /^Retry/u }).first();
        await expect(retry).toBeVisible();
        await expect(rows(page).filter({ has: retry })).toContainText("Failed");
        await retry.click();
        await expect(page).toHaveURL(/\/s\/[^/]+$/u);
        await expect(page.locator("textarea").first()).toHaveValue(
          /^Try the last step again\./u,
        );
      },
    );
  },
);

test.describe(
  "the sidebar's Agents under a Project",
  { tag: "@flow:frame" },
  () => {
    test("lists 5, then Show all with the count, and every Agent once opened", async ({
      page,
    }) => {
      await openIn(page, await projectUrl("load"));
      await openRail(page);
      const group = sidebar(page).getByRole("group", {
        name: `${PROJECTS.load.name} Agents`,
      });
      await expect(group.locator("[data-rail-agent]")).toHaveCount(5);
      const more = group.getByRole("treeitem", { name: /^Show all \d+$/u });
      await expect(more).toBeVisible();
      await more.click();
      expect(await group.locator("[data-rail-agent]").count()).toBeGreaterThan(
        5,
      );
      await expect(
        group.getByRole("treeitem", { name: "Show fewer" }),
      ).toBeVisible();
    });
  },
);
