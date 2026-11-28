import { expect, type Page, test } from "@playwright/test";

import { GOALS } from "../fixture.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  seededOf,
  urlOf,
  watchPage,
} from "./shell.ts";

/**
 * The goals on the Web Project's board, as the seed left them: two ready
 * (one assigned to the Reviewer), one claimed and one completed.
 */
const goalLink = (page: Page, title: string) =>
  page
    .getByRole("link")
    .filter({ has: page.getByText(title, { exact: true }) });

const TITLES = Object.values(GOALS);

test.describe(
  "Workspace goals on the seeded Node",
  { tag: "@flow:goals" },
  () => {
    test("lists every seeded goal once and switches to the board and back", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web", "/goals"));
      // The count reads apart from the word: "Goals, 4", not "Goals4".
      await expect(
        page.getByRole("heading", { level: 1 }),
      ).toHaveAccessibleName(`Goals, ${String(TITLES.length)}`);
      await Promise.all(
        TITLES.map(async (title) => {
          await expect(goalLink(page, title), title).toHaveCount(1);
        }),
      );
      const layout = page.getByRole("radiogroup", { name: "Layout" });
      const list = layout.getByRole("radio", { name: "List" });
      const board = layout.getByRole("radio", { name: "Board" });
      await expect(list).toBeChecked();
      await board.click();
      await expect(board).toBeChecked();
      await expect(goalLink(page, GOALS.started)).toBeVisible();
      await expectLayoutHolds(page);
      await list.click();
      await expect(list).toBeChecked();
      expectQuiet(watched);
    });

    test("each state's heading counts its goals", async ({ page }) => {
      await openIn(page, await inProject("web", "/goals"));
      // The list draws the board's goals first; then the headings hold their counts.
      await expect(
        page.getByRole("heading", { level: 1 }),
      ).toHaveAccessibleName(`Goals, ${String(TITLES.length)}`);
      const counts = await page
        .getByRole("heading", { level: 2 })
        .evaluateAll((headings) =>
          headings.map(
            (heading) =>
              /, (\d+)$/u.exec(
                heading.ariaLabel ?? heading.textContent ?? "",
              )?.[1] ?? "0",
          ),
        );
      const total = counts.reduce((sum, count) => sum + Number(count), 0);
      expect(total, "goals counted under the state headings").toBe(
        TITLES.length,
      );
    });

    test("a goal opens in a drawer over the list, and Esc returns to the list", async ({
      page,
    }) => {
      const { goals } = await seededOf();
      await openIn(page, await inProject("web", "/goals"));
      await goalLink(page, GOALS.started).click();
      await expect(page).toHaveURL(
        await inProject("web", `/goals/${goals.started}`),
      );
      const drawer = page.getByRole("dialog", { name: "Goal" });
      await expect(
        drawer.getByRole("heading", { name: GOALS.started }),
      ).toBeVisible();
      await expectLayoutHolds(page);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(await inProject("web", "/goals"));
      await expect(
        page.getByRole("radiogroup", { name: "Layout" }),
      ).toBeVisible();
    });

    test("a goal's own address opens its full page with a link back to its Project's goals", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { goals, projects } = await seededOf();
      await openIn(page, await inProject("web", `/goals/${goals.assigned}`));
      await expect(page.getByRole("dialog", { name: "Goal" })).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: GOALS.assigned }),
      ).toBeVisible();
      // The goal sits on the Web Project's board: the link opens that Project's goals.
      await page
        .getByRole("main")
        .getByRole("link", { exact: true, name: "Project goals" })
        .click();
      await expect(page).toHaveURL(
        await inProject("web", `/goals?project=${projects.web}`),
      );
      expectQuiet(watched);
    });

    test("goals?new=1 focuses the New goal line", async ({ page }) => {
      await openIn(page, await inProject("web", "/goals?new=1"));
      await expect(
        page.getByRole("textbox", { name: "New goal" }),
      ).toBeFocused();
    });

    test("a Workspace with no goal says no goal matches", async ({ page }) => {
      const { containers } = await seededOf();
      await openIn(page, await urlOf(`/w/${containers.team}/goals`));
      await expect(
        page.getByText(/^No goal matches these filters/u),
      ).toBeVisible();
    });
  },
);
