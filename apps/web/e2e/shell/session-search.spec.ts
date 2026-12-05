import { expect, type Page, test } from "@playwright/test";

import { FIXTURES } from "../fixture.ts";
import { idOf } from "../seed.ts";

import {
  expectQuiet,
  inProject,
  openIn,
  openRail,
  projectUrl,
  seededOf,
  sidebar,
  watchPage,
} from "./shell.ts";

/**
 * The sidebar's search finds a Session by its messages: a word that a message
 * holds and no title does lists the Session under "In messages", and Enter
 * opens it. The seed's main Session of the Web Project carries the title "Web
 * app thread", and its first turn asks "Summarize the repository", so the
 * word `repository` sits in a message and in no title.
 */

const launcher = (page: Page) => page.getByRole("dialog", { name: "Launcher" });

const MAIN = FIXTURES.find(({ key }) => key === "main");

test.describe(
  "the sidebar search finds a Session by what it says",
  { tag: "@flow:launcher" },
  () => {
    test("lists the Session a message names, marks the word and opens the Session on Enter", async ({
      page,
    }) => {
      const watched = watchPage(page);
      expect(MAIN?.title).toBe("Web app thread");
      await openIn(page, await inProject("web"));
      await openRail(page);
      await sidebar(page)
        .getByRole("button", { name: /^Search…/u })
        .click();
      await launcher(page).getByRole("combobox").fill("repository");
      const hit = launcher(page).getByRole("option", {
        name: /Summarize the repository/u,
      });
      await expect(hit).toBeVisible();
      await expect(hit).toContainText("Web app thread");
      await expect(hit.locator("mark")).toHaveText("repository");
      await expect(launcher(page).getByText("In messages")).toBeVisible();
      await expect(hit).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
      );
      await expect(launcher(page)).toBeHidden();
      expectQuiet(watched);
    });
  },
);
