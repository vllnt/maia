import { expect, type Page, test } from "@playwright/test";

import { nodeClientOf } from "../node.ts";

import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  stackOf,
  watchPage,
} from "./shell.ts";

const panelOf = (page: Page) => rightPanel(page).getByRole("tabpanel");

/** Opens the Page tab of the seeded web Project: its page, the panel on a narrow window, the tab. */
const openPage = async (page: Page) => {
  await openIn(page, await projectUrl("web"));
  await showPanel(page);
  const tab = rightPanel(page).getByRole("tab", { exact: true, name: "Page" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
};

/**
 * Changes the Home's "about" block as the operator, through the SDK the app
 * uses, at the revision the Node holds now; returns the new page revision.
 */
const rebuildAbout = async (projectId: string, text: string) => {
  const { node } = await stackOf();
  const client = await nodeClientOf(node.root);
  const stamp = crypto.randomUUID().replaceAll("-", "");
  const { page } = await client.showProjectPage(
    { projectId, slug: "home" },
    { messageId: `request_page_show_${stamp}` },
  );
  const about = page.blocks.find(({ id }) => id === "blk_about");
  if (about === undefined) throw new Error("The Home has no about block.");
  const patched = await client.patchProjectPage(
    {
      commandId: `command_page_${stamp}`,
      ops: [
        {
          blockId: "blk_about",
          body: { text },
          expectedRevision: about.revision,
          op: "block.set",
          type: "markdown",
        },
      ],
      pageId: page.id,
      projectId,
    },
    { messageId: `request_page_patch_${stamp}` },
  );
  if (patched.outcome !== "applied")
    throw new Error("The Home moved while the test patched it.");
  return patched.page.revision;
};

/**
 * Adds a page to the Project as the operator, through the SDK the app uses,
 * under a title and text of this run's own; returns them.
 */
const addPage = async (projectId: string) => {
  const { node } = await stackOf();
  const client = await nodeClientOf(node.root);
  const stamp = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  const page = {
    text: `The release waits on review, run ${stamp}.`,
    title: `Release board ${stamp}`,
  };
  await client.createProjectPage(
    {
      blocks: [
        {
          body: { text: page.text },
          id: "blk_waits",
          keeper: "node",
          purpose: "What the release waits on.",
          type: "markdown",
        },
      ],
      commandId: `command_page_create_${stamp}`,
      projectId,
      purpose: "Where the release stands.",
      slug: `release-${stamp}`,
      title: page.title,
    },
    { messageId: `request_page_create_${stamp}` },
  );
  return page;
};

test.describe("a Project's Page tab", { tag: "@flow:project-page" }, () => {
  test("shows the Home, then a change made elsewhere and its revision, without a reload", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { projects } = await seededOf();
    await openPage(page);
    const panel = panelOf(page);
    await expect(panel.getByRole("heading", { name: "Home" })).toBeVisible();
    await expect(panel.getByTestId("page-updated")).toContainText("Revision ");
    await expect(panel.getByRole("region", { name: "History" })).toBeVisible();
    await expect(panel.getByText("does not show live blocks")).toHaveCount(0);
    await Promise.all(
      ["blk_goal", "blk_sessions", "blk_inbox"].map(async (id) => {
        const live = panel.locator(`[data-block="${id}"]`);
        await expect(live).toBeVisible();
        await expect(live).not.toContainText("Not shown");
      }),
    );
    await expect(
      panel.locator(
        '[data-block="blk_pull_requests"] [data-refused="command_not_implemented"]',
      ),
    ).toBeVisible();

    const text = `Release notes for ${test.info().project.name}, ${String(Date.now())}.`;
    const revision = await rebuildAbout(projects.web, text);

    await expect(panel.getByText(text)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId("page-updated")).toContainText(
      `Revision ${revision}, last changed by A person`,
    );
    const newest = panel
      .getByRole("list", { name: "Revisions, newest first" })
      .getByRole("listitem")
      .first();
    await expect(newest).toContainText(`Revision ${revision}`);
    await expect(newest).toContainText("set blk_about");
    await shotOf(page, "project-page", "light");
    expectQuiet(watched);
  });

  test("opens a page other than the Home from the page list, with who changed it by name", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const { projects } = await seededOf();
    const added = await addPage(projects.web);
    await openPage(page);
    const panel = panelOf(page);
    const list = panel.getByRole("region", { name: "Pages" });
    await expect(list.getByRole("button").first()).toHaveText("Home");
    await expect(
      list.getByRole("button", { exact: true, name: "Home" }),
    ).toHaveAttribute("aria-current", "page");

    const row = list.getByRole("button", { name: added.title });
    await row.click();
    await expect(row).toHaveAttribute("aria-current", "page");
    await expect(
      panel.getByRole("heading", { name: added.title }),
    ).toBeVisible();
    await expect(panel.getByText(added.text)).toBeVisible();
    const updated = panel.getByTestId("page-updated");
    await expect(updated).toContainText("last changed by A person");
    await expect(updated).not.toContainText("session_");
    await shotOf(page, "project-page-picker", "light");
    expectQuiet(watched);
  });
});
