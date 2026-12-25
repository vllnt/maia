import { expect, type Page } from "@playwright/test";

import { nodeClientOf } from "../../../stack/node.ts";
import {
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
} from "../../layout/shell.ts";

/** The helpers the Project Home specs share: the page tabs, the seeded Home, and the Node client other writers use. */

export const panelOf = (page: Page) => rightPanel(page).getByRole("tabpanel");
export const chipsOf = (page: Page) =>
  panelOf(page).getByRole("navigation", { name: "Project pages" });
export const chipOf = (page: Page, title: string) =>
  chipsOf(page).getByRole("button", { name: title });

/** The page tabs' slugs, left to right. */
export const orderOf = (page: Page) =>
  chipsOf(page)
    .locator("[data-page-chip]")
    .evaluateAll((chips) => chips.map((chip) => chip.dataset.pageChip ?? ""));

/** A title and slug of its own, short enough that three page tabs fit a 1280 px window's panel. */
export const ownPage = (word: string) => {
  const stamp = crypto.randomUUID().replaceAll("-", "").slice(0, 6);
  const title = `${word} ${stamp}`;
  return {
    slug: title.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-"),
    title,
  };
};

/** Opens the seeded web Project's Home tab (the panel on a narrow window). */
export const openHome = async (page: Page, query = "") => {
  await openIn(page, `${await projectUrl("web")}${query}`);
  await showPanel(page);
  const tab = rightPanel(page).getByRole("tab", { exact: true, name: "Home" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(chipsOf(page)).toBeVisible();
};

export const client = async () => {
  const { node } = await stackOf();
  return nodeClientOf(node.root);
};
export const stampOf = () => crypto.randomUUID().replaceAll("-", "");

/** Archives a page the test made, so the Project keeps room for the next run's pages. */
export const archiveElsewhere = async (projectId: string, pageId: string) => {
  const node = await client();
  const stamp = stampOf();
  const { page } = await node.showProjectPage(
    { pageId, projectId },
    { messageId: `request_page_show_${stamp}` },
  );
  if (page.state === "archived") return;
  await node.archiveProjectPage(
    {
      commandId: `command_page_archive_${stamp}`,
      expectedRevision: page.revision,
      pageId,
      projectId,
    },
    { messageId: `request_page_archive_${stamp}` },
  );
};
