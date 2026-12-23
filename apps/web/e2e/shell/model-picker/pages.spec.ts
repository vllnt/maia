import { expect, type Page, test } from "@playwright/test";

import { AGENTS, PROJECTS, ROUTINES } from "../../flows/fixture.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  openQuestion,
  openRail,
  projectUrl,
  seededOf,
  sidebar,
  watchPage,
} from "../layout/shell.ts";

/**
 * The Workspace pages of the Web Project's Workspace on the seeded Node:
 * Inbox, Agents, Routines, the G shortcuts between them and the composer's
 * mention menu.
 */
const press = async (page: Page, keys: readonly string[]) =>
  keys.reduce(async (previous, key) => {
    await previous;
    await page.locator("body").press(key);
  }, Promise.resolve());

const routineRow = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("link", { name }) });

test.describe("the Workspace pages on the seeded Node", () => {
  test(
    "the sidebar's Inbox row opens the Inbox with its filters",
    { tag: "@flow:inbox" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web"));
      await openRail(page);
      await sidebar(page)
        .getByRole("link", { name: /^Inbox/u })
        .click();
      await expect(page).toHaveURL(await inProject("web", "/inbox"));
      await expect(
        page.getByRole("heading", { level: 1, name: /Inbox/u }),
      ).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Inbox filters" }),
      ).toBeVisible();
      expectQuiet(watched);
    },
  );

  // The Node holds a question and finished turns for the Inbox; the shell
  // reads both from `inbox.list` and the Session list.
  test(
    "the Inbox lists what the Node holds for a person",
    { tag: "@flow:inbox" },
    async ({ page }) => {
      await openQuestion();
      await openIn(page, await inProject("docs", "/inbox"));
      await expect(page.getByText("Nothing needs you.")).toHaveCount(0);
      const row = page
        .getByRole("button", { name: /asked you a question/u })
        .first();
      await expect(row).toBeVisible();
      // A narrow Inbox shows the list alone; a row opens its detail.
      const question = page.getByText(/Ship the docs today\?/u).first();
      if (!(await question.isVisible())) await row.click();
      await expect(question).toBeVisible();
    },
  );

  (
    [
      [["g", "i"], "/inbox"],
      [["g", "t"], "/tasks"],
      [["g", "a"], "/agents"],
      [["g", "r"], "/routines"],
    ] as const
  ).map(([keys, path]) => {
    test(
      `${keys.join(" then ").toUpperCase()} opens ${path}`,
      { tag: "@flow:shortcuts" },
      async ({ page }) => {
        await openIn(
          page,
          await inProject("web", path === "/tasks" ? "/inbox" : "/tasks"),
        );
        await press(page, keys);
        await expect(page).toHaveURL(await inProject("web", path));
      },
    );
  });

  test(
    "Agents lists the seeded Agents and opens an Agent's page",
    { tag: "@flow:agents" },
    async ({ page }) => {
      const watched = watchPage(page);
      const { agents } = await seededOf();
      await openIn(page, await inProject("web", "/agents"));
      const list = page.getByRole("list", { name: "Agents" });
      await expect(
        list.getByRole("link", { name: new RegExp(AGENTS.triager.name, "u") }),
      ).toHaveCount(1);
      await list
        .getByRole("link", { name: new RegExp(AGENTS.reviewer.name, "u") })
        .first()
        .click();
      await expect(page).toHaveURL(
        await inProject("web", `/agents/${agents.reviewer}`),
      );
      await expect(
        page.getByRole("heading", { level: 1, name: AGENTS.reviewer.name }),
      ).toBeVisible();
      await expect(composer(page)).toBeVisible();
      expectQuiet(watched);
    },
  );

  test(
    "an Agent's settings show its configuration, Routines and activity",
    { tag: "@flow:agents" },
    async ({ page }) => {
      const { agents } = await seededOf();
      await openIn(
        page,
        await inProject("web", `/agents/${agents.reviewer}/settings`),
      );
      // The settings parts live in the sidebar (a drawer on a phone), not in tabs over the page.
      await openRail(page);
      const parts = sidebar(page).getByRole("navigation", {
        name: "Agent settings",
      });
      await expect(parts.getByRole("link")).toHaveText([
        /Configuration/u,
        /Routines/u,
        /Activity/u,
        /Usage/u,
      ]);
      await parts.getByRole("link", { name: /Routines/u }).click();
      await expect(page).toHaveURL(/[?&]tab=routines$/u);
      // The Reviewer owns the Yearly digest.
      await expect(
        page.getByRole("main").getByText(ROUTINES.digest.name),
      ).toBeVisible();
      await expectLayoutHolds(page);
    },
  );

  test(
    "Routines shows the active Routine's last run and moves the paused one under Paused",
    { tag: "@flow:routines" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web", "/routines"));
      const triage = routineRow(page, ROUTINES.triage.name);
      // Pause and Resume are changes the Node makes, so each is a button named for its Routine.
      await expect(
        triage.getByRole("button", { name: `Pause ${ROUTINES.triage.name}` }),
      ).toBeEnabled();
      // The seed ran it once: its row tells how long ago, not "Never ran".
      await expect(triage).toContainText(/ ago/u);
      await expect(triage).not.toContainText("Never ran");
      await page.getByRole("radio", { name: /^Paused/u }).click();
      const digest = routineRow(page, ROUTINES.digest.name);
      await expect(
        digest.getByRole("button", { name: `Resume ${ROUTINES.digest.name}` }),
      ).toBeEnabled();
      // The dock names its own Pause the same way, so the check stays in the page.
      await expect(
        page
          .getByRole("main")
          .getByRole("button", { name: `Pause ${ROUTINES.triage.name}` }),
      ).toHaveCount(0);
      await page.getByRole("radio", { name: /^Run history/u }).click();
      await expect(
        page.getByRole("radio", { name: /^Run history/u }),
      ).toBeChecked();
      await expect(page.getByText(ROUTINES.triage.name).first()).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "a Routine's row opens its page",
    { tag: "@flow:routines" },
    async ({ page }) => {
      const { routines } = await seededOf();
      await openIn(page, await inProject("web", "/routines"));
      await page
        .getByRole("link", { name: new RegExp(ROUTINES.triage.name, "u") })
        .first()
        .click();
      await expect(page).toHaveURL(
        await inProject("web", `/routines/${routines.triage}`),
      );
      await expect(
        page.getByRole("heading", { level: 1, name: ROUTINES.triage.name }),
      ).toBeVisible();
    },
  );
});

test.describe("mentions in the composer", { tag: "@flow:mentions" }, () => {
  (
    [
      // The Node lists no people to a browser; its Agents come first under @.
      ["@", "Agents"],
      ["#", "Sessions"],
      ["~", "Projects"],
    ] as const
  ).map(([trigger, group]) => {
    test(`${trigger} opens the mention menu and Enter inserts the pick`, async ({
      page,
    }) => {
      await openIn(page, await projectUrl("web"));
      const message = composer(page);
      await message.click();
      await message.pressSequentially(trigger);
      const menu = page.getByRole("listbox", { name: "Mention" });
      await expect(menu.getByRole("group", { name: group })).toBeVisible();
      await expect(menu.getByRole("option", { selected: true })).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(menu).toBeHidden();
      await expect(message).toHaveValue(new RegExp(`^${trigger}\\S.* $`, "u"));
    });
  });

  test("~ offers the Node's Project by name", async ({ page }) => {
    await openIn(page, await projectUrl("web"));
    const message = composer(page);
    await message.click();
    await message.pressSequentially("~Web");
    await expect(
      page
        .getByRole("listbox", { name: "Mention" })
        // A Workspace carries its Project's name too, under Workspaces.
        .getByRole("group", { name: "Projects" })
        .getByRole("option", { name: new RegExp(PROJECTS.web.name, "u") }),
    ).toBeVisible();
  });
});
