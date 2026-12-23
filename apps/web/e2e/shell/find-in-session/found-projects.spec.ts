import { rm } from "node:fs/promises";

import { expect, type Page, test } from "@playwright/test";

import { createRepository } from "../../seed/seed.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  openRail,
  projectRow,
  sidebar,
  stackOf,
  urlOf,
  watchErrors,
  watchPage,
} from "../layout/shell.ts";

/**
 * The Git repositories the Node found on its machine (`project.discover`):
 * the Node's home is the test root, so a repository under `code/` there is
 * one the Node finds. The person searches, ticks the ones to add and adds
 * them with one press, from the sidebar's New Project, from Settings and
 * from the onboarding's Projects step. Each Playwright project makes its
 * own repositories, so the runs never add the same folder twice.
 */
const newProjectDialog = (page: Page) =>
  page.getByRole("dialog", { name: "New Project" });

/** A word unique to this Playwright project and run, for the repositories' folders. */
const runWord = () => `found-${test.info().project.name}-${String(Date.now())}`;

/** Repositories the Node finds, under the discovery folder `code` of its home. */
const foundRepositories = async (word: string, keys: readonly string[]) => {
  const { node } = await stackOf();
  return Promise.all(
    keys.map((key) => createRepository(node.root, `${word}-${key}`, "code")),
  );
};

const searchFound = (scope: Page | ReturnType<Page["getByRole"]>) =>
  scope.getByRole("textbox", { name: "Search the found repositories" });

const pick = (scope: Page | ReturnType<Page["getByRole"]>, name: string) =>
  scope.getByRole("checkbox", { name: new RegExp(name, "u") });

/** A Workspace in the open Workspace switcher. */
const workspaceChoice = (page: Page, name: string) => {
  const named = new RegExp(name, "u");
  return page
    .getByRole("menuitemradio", { name: named })
    .or(page.getByRole("button", { name: named }))
    .first();
};

const openNewProject = async (page: Page) => {
  await openIn(page, await inProject("web"));
  await openRail(page);
  await sidebar(page).getByRole("button", { name: "New Project" }).click();
  await expect(newProjectDialog(page)).toBeVisible();
};

test.describe(
  "Add the repositories the Node found",
  { tag: "@flow:found-projects" },
  () => {
    test("New Project lists them; two ticks and one press add both to the sidebar", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const word = runWord();
      await foundRepositories(word, ["alpha", "beta"]);
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      await expect(dialog.getByText(/^Found on /u)).toBeVisible();
      await searchFound(dialog).fill(word);
      await expect(dialog.getByRole("checkbox")).toHaveCount(2);
      const add = dialog.getByRole("button", {
        exact: true,
        name: "Add Projects",
      });
      await expect(add).toBeDisabled();

      await pick(dialog, `${word}-alpha`).check();
      await expect(
        dialog.getByText(`Adds ${word}-alpha as a Project.`),
      ).toBeVisible();
      await pick(dialog, `${word}-beta`).check();
      // The preview: what one press adds, before anything changes.
      await expect(dialog.getByText(/^Adds 2 Projects: /u)).toBeVisible();
      await dialog.getByRole("button", { name: "Add 2 Projects" }).click();

      await expect(dialog).toBeHidden();
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: new RegExp(`^${word}-`, "u"),
        }),
      ).toBeVisible();
      // The Node gives each new Project its own Workspace: the switcher lists both.
      const bar = page.getByRole("banner");
      const switcher = /^Workspace: .+ Switch Workspace$/u;
      await bar
        .getByRole("menuitem", { name: switcher })
        .or(bar.getByRole("button", { name: switcher }))
        .click();
      await expect(workspaceChoice(page, `${word}-alpha`)).toBeVisible();
      await expect(workspaceChoice(page, `${word}-beta`)).toBeVisible();
      await page.keyboard.press("Escape");

      // Added ones leave the list: the sheet asks the Node again once read.
      await openNewProject(page);
      const again = newProjectDialog(page);
      await expect(
        again.getByText(/^Looking for Git repositories on /u),
      ).toHaveCount(0);
      await expect(pick(again, word)).toHaveCount(0);
      expectQuiet(watched);
    });

    test("a repository gone since the list says why, and the others still go in", async ({
      page,
    }) => {
      const errors = watchErrors(page);
      const word = runWord();
      const [, gone] = await foundRepositories(word, ["kept", "gone"]);
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      await searchFound(dialog).fill(word);
      await pick(dialog, `${word}-kept`).check();
      await pick(dialog, `${word}-gone`).check();
      if (gone !== undefined) await rm(gone, { force: true, recursive: true });
      await dialog.getByRole("button", { name: "Add 2 Projects" }).click();

      // The sheet stays open to show the refusal beside what went in.
      const outcome = dialog
        .getByRole("status")
        .filter({ hasText: "Added 1 Project." });
      await expect(outcome).toBeVisible();
      await expect(
        outcome.getByText(new RegExp(`^${word}-gone: `, "u")),
      ).toBeVisible();
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await openRail(page);
      await expect(projectRow(page, `${word}-kept`)).toBeVisible();
      await expect(projectRow(page, `${word}-gone`)).toHaveCount(0);
      // The browser logs the refused request; the page itself logs nothing.
      expect(
        errors.filter((error) => !error.includes("Failed to load resource")),
      ).toEqual([]);
    });

    test("Settings → Workspace lists them under the Projects and adds a pick", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const word = runWord();
      await foundRepositories(word, ["settings"]);
      await openIn(page, await urlOf("/settings/workspace"));
      await searchFound(page).fill(word);
      await pick(page, `${word}-settings`).check();
      await page.getByRole("button", { name: "Add 1 Project" }).click();

      await expect(
        page.getByRole("status").filter({ hasText: "Added 1 Project." }),
      ).toBeVisible();
      // The Node gives a new Project its own Workspace; here it leaves the list.
      await expect(pick(page, `${word}-settings`)).toHaveCount(0);
      expectQuiet(watched);
    });

    test("the onboarding's Projects step lists them and adds a pick", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const word = runWord();
      await foundRepositories(word, ["onboarding"]);
      await openIn(page, await urlOf("/onboarding"));
      await page
        .getByRole("navigation", { name: "Setup steps" })
        .getByRole("button", { name: /Projects/u })
        .click();
      await searchFound(page).fill(word);
      await pick(page, `${word}-onboarding`).check();
      await page.getByRole("button", { name: "Add 1 Project" }).click();

      await expect(
        page.getByRole("status").filter({ hasText: "Added 1 Project." }),
      ).toBeVisible();
      await expect(
        page.getByText(`${word}-onboarding`, { exact: true }),
      ).toBeVisible();
      expectQuiet(watched);
    });
  },
);
