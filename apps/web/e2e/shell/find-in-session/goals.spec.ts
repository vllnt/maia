import { expect, type Page, test } from "@playwright/test";

import { GOALS } from "../../flows/fixture.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  seededOf,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * The tasks on the Web Project's board, as the seed left them: two ready
 * (one assigned to the Reviewer), one claimed and one completed. The page
 * is Tasks at `/tasks`; its old `/goals` address still opens it.
 */
const goalLink = (page: Page, title: string) =>
  page
    .getByRole("link")
    .filter({ has: page.getByText(title, { exact: true }) });

const TITLES = Object.values(GOALS);

test.describe(
  "Workspace tasks on the seeded Node",
  { tag: "@flow:goals" },
  () => {
    test("lists every seeded task once and switches to the board and back", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web", "/tasks"));
      // The count reads apart from the word: "Tasks, 4", not "Tasks4".
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toHaveAccessibleName(
        `Tasks, ${String(TITLES.length)}`,
      );
      await expect(heading).toHaveText(/^Tasks/u);
      await Promise.all(
        TITLES.map(async (title) => {
          await expect(goalLink(page, title), title).toHaveCount(1);
        }),
      );
      const layout = page.getByRole("group", { name: "Layout" });
      const list = layout.getByRole("button", { name: "List" });
      const board = layout.getByRole("button", { name: "Board" });
      await expect(list).toHaveAttribute("aria-pressed", "true");
      await board.click();
      await expect(board).toHaveAttribute("aria-pressed", "true");
      await expect(goalLink(page, GOALS.started)).toBeVisible();
      await expectLayoutHolds(page);
      await list.click();
      await expect(list).toHaveAttribute("aria-pressed", "true");
      expectQuiet(watched);
    });

    test("the old /goals address opens the Tasks page", async ({ page }) => {
      const watched = watchPage(page);
      const { goals } = await seededOf();
      await openIn(page, await inProject("web", "/goals"));
      await expect(
        page.getByRole("heading", { level: 1 }),
      ).toHaveAccessibleName(`Tasks, ${String(TITLES.length)}`);
      await openIn(page, await inProject("web", `/goals/${goals.assigned}`));
      await expect(
        page.getByRole("heading", { name: GOALS.assigned }),
      ).toBeVisible();
      expectQuiet(watched);
    });

    test("each state's heading counts its tasks", async ({ page }) => {
      await openIn(page, await inProject("web", "/tasks"));
      // The list draws the board's tasks first; then the headings hold their counts.
      await expect(
        page.getByRole("heading", { level: 1 }),
      ).toHaveAccessibleName(`Tasks, ${String(TITLES.length)}`);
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
      expect(total, "tasks counted under the state headings").toBe(
        TITLES.length,
      );
    });

    test("a task opens in a drawer over the list, and Esc returns to the list", async ({
      page,
    }) => {
      const { goals } = await seededOf();
      await openIn(page, await inProject("web", "/tasks"));
      await goalLink(page, GOALS.started).click();
      await expect(page).toHaveURL(
        await inProject("web", `/tasks/${goals.started}`),
      );
      const drawer = page.getByRole("dialog", { name: "Task" });
      await expect(
        drawer.getByRole("heading", { name: GOALS.started }),
      ).toBeVisible();
      await expectLayoutHolds(page);
      await page.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(await inProject("web", "/tasks"));
      await expect(page.getByRole("group", { name: "Layout" })).toBeVisible();
    });

    test("a task's own address opens its full page with a link back to its Project's tasks", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { goals, projects } = await seededOf();
      await openIn(page, await inProject("web", `/tasks/${goals.assigned}`));
      await expect(page.getByRole("dialog", { name: "Task" })).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: GOALS.assigned }),
      ).toBeVisible();
      // The task sits on the Web Project's board: the link opens that Project's tasks.
      await page
        .getByRole("main")
        .getByRole("link", { exact: true, name: "Project tasks" })
        .click();
      await expect(page).toHaveURL(
        await inProject("web", `/tasks?project=${projects.web}`),
      );
      expectQuiet(watched);
    });

    test("tasks?new=1 focuses the New task line", async ({ page }) => {
      await openIn(page, await inProject("web", "/tasks?new=1"));
      await expect(
        page.getByRole("textbox", { name: "New task" }),
      ).toBeFocused();
    });

    test("a Workspace with no task says no task matches", async ({ page }) => {
      const { containers } = await seededOf();
      await openIn(page, await urlOf(`/w/${containers.team}/tasks`));
      await expect(
        page.getByText(/^No task matches these filters/u),
      ).toBeVisible();
    });
  },
);
