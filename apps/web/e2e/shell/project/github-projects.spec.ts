import { expect, type Page, test } from "@playwright/test";

import { fakeGithubRepositories } from "../../codex/faked/code-host.ts";
import { createCheckout } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  openRail,
  shotOf,
  sidebar,
  stackOf,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * The GitHub repositories of the New Project sheet
 * (`source-control.repositories.list`): the test Node runs no `gh`, so the
 * spec answers the list, and makes the checkout of one repository under the
 * Node's discovery folder `code`, with that repository as its origin. The
 * person searches, adds the one on this machine with the keyboard, and
 * follows the fix to Settings when `gh` has no sign-in.
 */
const newProjectDialog = (page: Page) =>
  page.getByRole("dialog", { name: "New Project" });

const searchGithub = (dialog: ReturnType<typeof newProjectDialog>) =>
  dialog.getByRole("textbox", { name: "Search GitHub repositories" });

const openNewProject = async (page: Page) => {
  await openIn(page, await inProject("web"));
  await openRail(page);
  await sidebar(page).getByRole("button", { name: "New Project" }).click();
  await expect(newProjectDialog(page)).toBeVisible();
};

/** A word unique to this Playwright project and run, for the repository names. */
const runWord = () =>
  `gh-${test.info().project.name}-${String(Date.now())}`.toLowerCase();

const repositoryOf = (name: string, extra: Record<string, unknown> = {}) => ({
  host: "github.com",
  name,
  private: true,
  pushedAt: "2026-12-04T09:00:00Z",
  ...extra,
});

/** The account's two repositories, each named with the run's word; text keeps the names that hold it. */
const listFor = (word: string) => {
  const all = [
    repositoryOf(`example-org/${word}-app`),
    repositoryOf(`example-org/${word}-site`, {
      description: "The public site.",
      private: false,
    }),
  ];
  return (query: string | undefined) => ({
    limited: false,
    repositories:
      query === undefined
        ? all
        : all.filter(({ name }) => name.includes(query.toLowerCase())),
    state: "ready",
  });
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "Add a Project from GitHub",
  { tag: "@flow:github-projects" },
  () => {
    test("New Project searches GitHub; the repository on this machine adds its folder with the keyboard", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const word = runWord();
      const { node } = await stackOf();
      await createCheckout(
        node.root,
        `${word}-app`,
        `https://github.com/example-org/${word}-app.git`,
      );
      const fake = await fakeGithubRepositories(page, listFor(word));
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      await expect(dialog.getByText("GitHub", { exact: true })).toBeVisible();

      await searchGithub(dialog).fill(`${word}-s`);
      await expect(dialog.getByText(`example-org/${word}-site`)).toBeVisible();
      await expect(dialog.getByText("Not on this machine")).toBeVisible();
      await expect(dialog.getByText("The public site.")).toBeVisible();

      await searchGithub(dialog).fill(word);
      const add = dialog.getByRole("button", {
        name: `Add example-org/${word}-app`,
      });
      await expect(add).toBeVisible();
      await expect(
        dialog.getByText(new RegExp(`code/${word}-app$`, "u")),
      ).toBeVisible();
      // Back to a text it asked for: the answer it kept, with no new read.
      await searchGithub(dialog).fill(`${word}-s`);
      await expect(dialog.getByText(`example-org/${word}-site`)).toBeVisible();
      expect(
        fake.queries().filter((query) => query === `${word}-s`),
      ).toHaveLength(1);
      await searchGithub(dialog).fill(word);
      await expect(add).toBeVisible();
      await expectLayoutHolds(page);
      await shotOf(page, "new-project-github", "light");

      await add.focus();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("heading", { level: 1, name: `${word}-app` }),
      ).toBeVisible();
      expectQuiet(watched);
    });

    test("with gh signed out, one line says so and its link opens the fix in Settings", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await fakeGithubRepositories(page, () => ({
        limited: false,
        repositories: [],
        state: "signed_out",
      }));
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      await expect(
        dialog.getByText("The gh CLI on the Node's machine is signed out."),
      ).toBeVisible();
      await expectLayoutHolds(page);
      await shotOf(page, "new-project-github-signed-out", "light");
      await dialog
        .getByRole("link", { name: "Fix in Settings › Source control" })
        .click();
      await expect(page).toHaveURL(await urlOf("/settings/source-control"));
      expectQuiet(watched);
    });
  },
);
