import { basename, join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createRepository } from "../../seed/seed.ts";
import {
  expectQuiet,
  expectTouchTargets,
  inProject,
  openIn,
  openRail,
  projectRow,
  settleAnimations,
  sidebar,
  stackOf,
  watchErrors,
  watchPage,
} from "../layout/shell.ts";
import { openAsShell } from "../layout/shell-host.ts";

/**
 * The sidebar's "New Project": the person names a Git repository on the
 * Node's machine by its path, reads what the Node will register, and adds
 * it with one press. The Project shows in the sidebar at once and its page
 * opens. Each Playwright project adds its own repository, so the runs never
 * register the same folder twice.
 */
const newProjectDialog = (page: Page) =>
  page.getByRole("dialog", { name: "New Project" });

const openNewProject = async (page: Page) => {
  await openIn(page, await inProject("web"));
  await openRail(page);
  const button = sidebar(page).getByRole("button", { name: "New Project" });
  // The phone's drawer slides in: measure the button where it comes to rest.
  await expect(button).toBeVisible();
  await settleAnimations(page);
  await expectTouchTargets(page, [button]);
  await button.click();
  await expect(newProjectDialog(page)).toBeVisible();
};

/** A word unique to this Playwright project and run, for a repository's folder. */
const runWord = () => `${test.info().project.name}-${String(Date.now())}`;

test.describe(
  "New Project from the sidebar",
  { tag: "@flow:new-project" },
  () => {
    test("adds a Git repository by its path and shows it in the sidebar at once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { node } = await stackOf();
      const name = `Added on ${test.info().project.name}`;
      const path = await createRepository(node.root, `added-${runWord()}`);
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      const folder = dialog.getByRole("textbox", { name: "Folder" });
      const add = dialog.getByRole("button", {
        exact: true,
        name: "Add Project",
      });
      // A browser has no folder chooser: the path field alone.
      await expect(dialog.getByRole("button", { name: "Choose…" })).toHaveCount(
        0,
      );

      // A relative path never reaches the Node: the form says what it needs.
      await folder.fill("code/repository");
      await expect(
        dialog.getByText("Enter an absolute path, starting with /."),
      ).toBeVisible();
      await expect(add).toBeDisabled();

      // The name follows the folder until the person types one.
      await folder.fill(path);
      await expect(
        dialog.getByRole("textbox", { name: "Name" }),
      ).toHaveAttribute("placeholder", /^added-/u);
      await dialog.getByRole("textbox", { name: "Name" }).fill(name);
      // The preview: what one press registers, before anything changes.
      await expect(dialog.getByText(`Adds ${path} as ${name}.`)).toBeVisible();
      await add.click();

      await expect(dialog).toBeHidden();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await openRail(page);
      await expect(projectRow(page, name)).toBeVisible();
      expectQuiet(watched);
    });

    test("a folder the Node refuses says why, and the form stays to fix it", async ({
      page,
    }) => {
      const errors = watchErrors(page);
      const { node } = await stackOf();
      const missing = join(node.root, "repositories", `missing-${runWord()}`);
      await openNewProject(page);
      const dialog = newProjectDialog(page);
      await dialog.getByRole("textbox", { name: "Folder" }).fill(missing);
      await dialog
        .getByRole("button", { exact: true, name: "Add Project" })
        .click();

      await expect(dialog.getByRole("alert")).toBeVisible();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue(
        missing,
      );
      await expect(
        dialog.getByRole("button", { exact: true, name: "Add Project" }),
      ).toBeEnabled();
      // The browser logs the refused request; the page itself logs nothing.
      expect(
        errors.filter((error) => !error.includes("Failed to load resource")),
      ).toEqual([]);
    });

    test("in the Mac app, Choose… fills the folder the person picked, and one press adds it", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { node } = await stackOf();
      const path = await createRepository(node.root, `chosen-${runWord()}`);
      const name = basename(path);
      await openAsShell(page, await inProject("web"), { folder: path });
      await openRail(page);
      await sidebar(page).getByRole("button", { name: "New Project" }).click();
      const dialog = newProjectDialog(page);
      await expect(dialog.getByText("Node: This machine")).toBeVisible();
      await dialog.getByRole("button", { name: "Choose…" }).click();
      await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue(
        path,
      );
      await expect(dialog.getByText(`Adds ${path} as ${name}.`)).toBeVisible();
      await dialog
        .getByRole("button", { exact: true, name: "Add Project" })
        .click();

      await expect(dialog).toBeHidden();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
      await openRail(page);
      await expect(projectRow(page, name)).toBeVisible();
      expectQuiet(watched);
    });
  },
);
