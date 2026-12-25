import { expect, type Page, test } from "@playwright/test";

import { ROUTINES } from "../../flows/fixture.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  ownWords,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  watchPage,
} from "../layout/shell.ts";

import { automationTab } from "./automation-tab.ts";

/** The Project's Routines on its Home, in the right panel. */
const homeRoutinesOf = (page: Page) =>
  rightPanel(page)
    .getByRole("tabpanel")
    .getByRole("region", { name: "Routines" });

test.describe(
  "a Project's Routines live on its Automation tab",
  { tag: "@flow:routine-create" },
  () => {
    test("New Routine on Automation previews, confirms and opens the new Routine under its Project, then Automation lists it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      // One Routine per viewport: the run shares one Node.
      const name = ownWords("Weekday check");
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await automationTab(page).click();
      await homeRoutinesOf(page)
        .getByRole("link", { name: "New Routine" })
        .first()
        .click();
      await expect(page).toHaveURL(/\?panel=automation&new=1$/u);
      const form = page.getByRole("form", { name: "New Routine" });
      await expect(form.getByLabel("Project")).toHaveValue(projects.web);
      await form.getByLabel("Name").fill(name);
      await form.getByLabel("Prompt").fill("Check the open pull requests.");
      await expect(page.getByTestId("routine-schedule-words")).toContainText(
        "Every weekday at 09:00",
      );
      await form.getByText("More").click();
      await form
        .getByLabel("Create it paused: it fires after you resume it")
        .check();
      await form.getByRole("button", { name: "Create Routine…" }).click();
      const review = page.getByRole("alertdialog");
      await expect(review).toContainText(`Create ${name}?`);
      await expect(review).toContainText("Next fires:");
      await review.getByRole("button", { name: "Create Routine" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/p/${projects.web}/routines/[^/?]+\\?receipt=`, "u"),
      );
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await expect(
        page.getByRole("status").filter({ hasText: "Created. Receipt" }),
      ).toBeVisible();
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await automationTab(page).click();
      const routines = homeRoutinesOf(page);
      await expect(
        routines.getByRole("heading", { name: /^Routines \d+$/u }),
      ).toBeVisible();
      // Automation shows the first 5; each viewport adds one Routine, so a later run
      // opens the rest. The list may read again after the first look, so open
      // it whenever it folds, until the new Routine shows.
      const showAll = routines.getByRole("button", { name: /^Show all \d+$/u });
      await expect(async () => {
        if ((await showAll.count()) > 0) await showAll.click();
        await expect(routines.getByText(name)).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 15_000 });
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("a New Routine address opened directly shows the form once the page connects, with no error", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      // The form mounts before the page connects; connecting must not break it.
      await openIn(page, `${await projectUrl("web")}?new=1`);
      const form = page.getByRole("form", { name: "New Routine" });
      await expect(form.getByLabel("Project")).toHaveValue(projects.web);
      await form.getByLabel("Name").fill("Direct open");
      await expect(form.getByLabel("Name")).toHaveValue("Direct open");
      expectQuiet(watched);
    });

    test("a Project's Routines address opens its Automation tab, and a Routine under the wrong Project moves to its own", async ({
      page,
    }) => {
      const { projects, routines } = await seededOf();
      await openIn(page, await projectUrl("web", "/routines"));
      await expect(page).toHaveURL(
        `${await projectUrl("web")}?panel=automation#routines`,
      );
      await expect(rightPanel(page)).toBeVisible();
      await expect(automationTab(page)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(
        homeRoutinesOf(page).getByText(ROUTINES.triage.name),
      ).toBeVisible();
      // The Web Project's Routine, opened under the Docs Project.
      await openIn(
        page,
        await inProject(
          "web",
          `/p/${projects.docs}/routines/${routines.triage}`,
        ),
      );
      await expect(page).toHaveURL(
        await projectUrl("web", `/routines/${routines.triage}`),
      );
      await expect(
        page.getByRole("heading", { level: 1, name: ROUTINES.triage.name }),
      ).toBeVisible();
    });
  },
);
