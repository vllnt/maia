import { expect, type Page, test } from "@playwright/test";

import { AGENTS, PROJECTS } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  openRail,
  projectUrl,
  seededOf,
  sidebar,
  watchPage,
} from "../layout/shell.ts";

const WEB = PROJECTS.web.name;

const launcher = (page: Page) => page.getByRole("dialog", { name: "Launcher" });

const newSession = (page: Page) =>
  page.getByRole("dialog", { name: "New Session" });

/** Control on Linux: the Mod key of the shortcuts (Meta on a Mac). */
const MOD = "Control";

test.describe(
  "the Cmd+K launcher on the seeded Node",
  { tag: "@flow:launcher" },
  () => {
    test("Ctrl+K opens it with an empty query, Esc closes it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      const search = launcher(page).getByPlaceholder(
        "Search Projects, Sessions, Agents, Routines, pages and Settings…",
      );
      await expect(search).toBeFocused();
      await expect(search).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(launcher(page)).toBeHidden();
      expectQuiet(watched);
    });

    test("the app draws no menu bar, and the launcher runs what its menus did", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web"));
      const bar = page.getByRole("banner").first();
      await expect(
        bar.getByRole("menuitem", { name: "Maia menu" }),
      ).toHaveCount(0);
      await Promise.all(
        ["File", "View", "Go", "Window", "Help"].map(async (name) =>
          expect(bar.getByRole("menuitem", { name })).toHaveCount(0),
        ),
      );
      const run = async (query: string, row: RegExp) => {
        await page.keyboard.press(`${MOD}+k`);
        await launcher(page).getByRole("combobox").fill(query);
        await launcher(page)
          .getByRole("option", { name: row })
          .filter({ hasNotText: "Settings" })
          .click();
        await expect(launcher(page)).toBeHidden();
      };
      await run("About", /^About Maia/u);
      const about = page.getByRole("alertdialog", { name: /^About Maia/u });
      await expect(about).toBeVisible();
      await about.getByRole("button", { name: "Close" }).click();
      await expect(about).toBeHidden();
      await run("New Routine", /^New Routine/u);
      await expect(page).toHaveURL(/[?&]new=1/u);
      const routineForm = page.getByRole("dialog", { name: "New Routine" });
      await expect(routineForm).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(routineForm).toBeHidden();
      await run("New Agent", /^New Agent/u);
      await expect(page).toHaveURL(/\/agents$/u);
      await run("New task", /^New task/u);
      await expect(page).toHaveURL(/\/tasks\?new=1$/u);
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page).getByRole("combobox").fill("Settings");
      await launcher(page)
        .getByRole("option", { name: /^Settings…/u })
        .click();
      await expect(page).toHaveURL(/\/settings/u);
      await run("Keyboard shortcuts", /^Keyboard shortcuts/u);
      await expect(
        page.getByRole("dialog", { name: /shortcuts/iu }),
      ).toBeVisible();
      expectQuiet(watched);
    });

    test("the sidebar's search field opens it", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await openRail(page);
      await sidebar(page)
        .getByRole("button", { name: /^Search…/u })
        .click();
      await expect(launcher(page)).toBeVisible();
    });

    test("filters and jumps to a Project", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page).getByRole("combobox").fill("Web fix");
      await launcher(page)
        .getByRole("option", { name: new RegExp(`^${WEB}`, "u") })
        .first()
        .click();
      await expect(page).toHaveURL(await projectUrl("web"));
    });

    test("filters and jumps to a Session", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page).getByRole("combobox").fill("Refactor the par");
      await launcher(page)
        .getByRole("option", { name: /Refactor the parser/u })
        .first()
        .click();
      await expect(page).toHaveURL(
        await projectUrl("web", `/s/${idOf(await seededOf(), "work")}`),
      );
    });

    test("filters and jumps to an Agent", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page).getByRole("combobox").fill(AGENTS.reviewer.name);
      await launcher(page)
        .getByRole("option", { name: new RegExp(AGENTS.reviewer.name, "u") })
        .first()
        .click();
      const { agents } = await seededOf();
      await expect(page).toHaveURL(
        await inProject("web", `/agents/${agents.reviewer}`),
      );
    });

    test("says so when nothing matches", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page).getByRole("combobox").fill("zzzz-no-such-thing");
      await expect(launcher(page).getByRole("option")).toHaveCount(0);
    });

    test(
      "New Session picks a Project and opens an empty Session with the composer focused",
      { tag: "@flow:session-new" },
      async ({ page }) => {
        const watched = watchPage(page);
        await openIn(page, await inProject("web"));
        await openRail(page);
        await sidebar(page)
          .getByRole("button", { name: /^New Session/u })
          .click();
        const step = newSession(page);
        await expect(step.getByPlaceholder("In which Project?")).toBeFocused();
        await step
          .getByRole("option", { name: new RegExp(`^${WEB}`, "u") })
          .click();
        await expect(page).toHaveURL(await projectUrl("web", "/s/new"));
        await expect(composer(page)).toBeFocused();
        await expect(page.getByRole("form", { name: "Question" })).toHaveCount(
          0,
        );
        expectQuiet(watched);
      },
    );

    test(
      "Esc on the New Session step gives the focus back to the sidebar's New Session",
      { tag: "@flow:session-new" },
      async ({ page }) => {
        const watched = watchPage(page);
        await openIn(page, await inProject("web"));
        await openRail(page);
        const opener = sidebar(page).getByRole("button", {
          name: /^New Session/u,
        });
        await opener.click();
        await expect(
          newSession(page).getByPlaceholder("In which Project?"),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(newSession(page)).toBeHidden();
        // No page opened: a keyboard user keeps their place.
        await expect(opener).toBeFocused();
        expectQuiet(watched);
      },
    );

    test("Enter on New Session, then Backspace on the empty Project step, goes back to the search", async ({
      page,
    }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      // An empty launcher selects New Session.
      await page.keyboard.press("Enter");
      await expect(
        newSession(page).getByPlaceholder("In which Project?"),
      ).toBeFocused();
      await page.keyboard.press("Backspace");
      await expect(
        launcher(page).getByPlaceholder(
          "Search Projects, Sessions, Agents, Routines, pages and Settings…",
        ),
      ).toBeFocused();
    });

    test("a click on New Session keeps the Project step's field focused", async ({
      page,
    }) => {
      await openIn(page, await inProject("web"));
      await page.keyboard.press(`${MOD}+k`);
      await launcher(page)
        .getByRole("option", { name: /^New Session/u })
        .first()
        .click();
      await expect(
        newSession(page).getByPlaceholder("In which Project?"),
      ).toBeFocused();
    });

    test(
      "the New Session route lists the Workspace's Projects",
      { tag: "@flow:session-new" },
      async ({ page }) => {
        await openIn(page, await inProject("web", "/new"));
        await expect(
          page.getByRole("region", { name: "New Session" }).getByRole("link"),
        ).toHaveText([WEB]);
        await page
          .getByRole("region", { name: "New Session" })
          .getByRole("link", { name: WEB })
          .click();
        await expect(page).toHaveURL(await projectUrl("web", "/s/new"));
      },
    );
  },
);
