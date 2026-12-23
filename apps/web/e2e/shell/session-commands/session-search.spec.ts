import { expect, type Page, test } from "@playwright/test";

import { FIXTURES } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  openRail,
  projectUrl,
  seededOf,
  sidebar,
  watchPage,
} from "../layout/shell.ts";
import { openAsShell, sentOf } from "../layout/shell-host.ts";

/**
 * The page's own list read on Node B, which the page sends once it shows
 * Node B; finding the hit's path reads `session.show` there before.
 */
const listOnB = ({ method, target }: { method: string; target: string }) =>
  target === "remote:node-b" && method === "session.list";

/**
 * The sidebar's search finds a Session by its messages: a word that a message
 * holds and no title does lists the Session under "In messages", and Enter
 * opens it. The seed's main Session of the Web Project carries the title "Web
 * app thread", and its first turn asks "Summarize the repository", so the
 * word `repository` sits in a message and in no title.
 *
 * In a shell that reaches more than one Node (`shell-host.ts`), the search
 * asks every Node too: `node-b` answers from the run's Node, so it finds
 * the same Session there, named as node-b's; the shell cannot reach `node-c`,
 * so it gets a row that says so rather than going missing.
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

    test("asks every Node the shell reaches: labels another Node's hit, names the one that did not answer, and opens the hit on its Node", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openAsShell(page, await inProject("web"));
      await openRail(page);
      await sidebar(page)
        .getByRole("button", { name: /^Search…/u })
        .click();
      await launcher(page).getByRole("combobox").fill("repository");
      const others = launcher(page).getByRole("group", {
        name: "On other Nodes",
      });
      const elsewhere = others.getByRole("option", {
        name: /node-b · Web app thread/u,
      });
      await expect(elsewhere).toBeVisible();
      await expect(elsewhere.locator("mark")).toHaveText("repository");
      await expect(
        others.getByRole("option", { name: /node-c did not answer/u }),
      ).toContainText("The Node did not answer. Check that it is running.");
      await expect(
        launcher(page)
          .getByRole("group", { name: "In messages" })
          .getByRole("option", { name: /Summarize the repository/u }),
      ).toBeVisible();
      const sent = await sentOf(page);
      const searched = sent.filter(({ method }) => method === "session.search");
      expect(new Set(searched.map(({ target }) => target))).toStrictEqual(
        new Set(["local", "remote:node-b", "remote:node-c"]),
      );
      const readsBefore = sent.filter(listOnB).length;
      await elsewhere.click();
      const main = idOf(await seededOf(), "main");
      await expect(page).toHaveURL(new RegExp(`/s/${main}$`, "u"));
      // The page now shows the Node the hit came from: it lists its Sessions there.
      await expect
        .poll(async () => {
          const after = await sentOf(page);
          return after.filter(listOnB).length;
        })
        .toBeGreaterThan(readsBefore);
      expectQuiet(watched);
    });
  },
);
