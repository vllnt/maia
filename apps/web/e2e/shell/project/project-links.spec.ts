import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  watchPage,
} from "../layout/shell.ts";

/** The browser reaches one Node, which the section names this way. */
const MACHINE = "This Node";

const linksOf = (page: Page) =>
  rightPanel(page).getByRole("region", { name: "Links" });

/** The web Project's Settings tab, once its Links section has read the Node. */
const openLinks = async (page: Page) => {
  await openIn(page, await projectUrl("web"));
  await showPanel(page);
  await rightPanel(page)
    .getByRole("tab", { name: /Settings/u })
    .click();
  const links = linksOf(page);
  await expect(
    links.getByRole("button", { exact: true, name: "Add folder" }),
  ).toBeVisible({ timeout: 20_000 });
  return links;
};

/** A fresh folder on the Node's machine (the test runs beside the Node), removed after the test. */
const withFolder = async (run: (folder: string) => Promise<void>) => {
  const folder = mkdtempSync(join(tmpdir(), "m-web-link-"));
  try {
    await run(folder);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
};

test.describe(
  "a Project's links in its Settings",
  { tag: "@flow:project-links" },
  () => {
    test("a folder links on the Node's machine through a preview, a confirm and a receipt, then unlinks", async ({
      page,
    }) => {
      await withFolder(async (folder) => {
        const watched = watchPage(page);
        const links = await openLinks(page);
        await links
          .getByRole("button", { exact: true, name: "Add folder" })
          .click();
        await links.getByLabel("Folder path").fill(folder);
        await links.getByLabel("Label (optional)").fill("Design assets");
        await links
          .getByRole("button", { exact: true, name: "Link folder" })
          .click();

        const review = page.getByRole("alertdialog", {
          name: `Link ${folder} (Design assets)?`,
        });
        await expect(review).toContainText(`The Node on ${MACHINE}`);
        await review.getByRole("button", { exact: true, name: "Link" }).click();

        await expect(links.getByRole("status").first()).toContainText(
          "Linked at revision 1. Receipt",
        );
        const group = links.getByRole("list", {
          name: `Folders on ${MACHINE}`,
        });
        await expect(group.getByText("Design assets")).toBeVisible();
        await expect(group.getByText(folder)).toBeVisible();
        await expectLayoutHolds(page);

        // The link survives a reload: the Node holds it.
        await page.reload();
        await showPanel(page);
        await rightPanel(page)
          .getByRole("tab", { name: /Settings/u })
          .click();
        await expect(group.getByText(folder)).toBeVisible({ timeout: 20_000 });

        await group
          .getByRole("button", { name: `Unlink ${folder} on ${MACHINE}…` })
          .click();
        const unlink = page.getByRole("alertdialog", {
          name: `Unlink ${folder} (Design assets)?`,
        });
        await unlink
          .getByRole("button", { exact: true, name: "Unlink" })
          .click();
        await expect(links.getByRole("status").first()).toContainText(
          "Unlinked at revision 2. Receipt",
        );
        await expect(links.getByText(folder)).toHaveCount(0);
        expectQuiet(watched);
      });
    });

    test("a relative path says why at once, and a missing folder is the Node's refusal", async ({
      page,
    }) => {
      await withFolder(async (folder) => {
        const links = await openLinks(page);
        await links
          .getByRole("button", { exact: true, name: "Add folder" })
          .click();
        const submit = links.getByRole("button", {
          exact: true,
          name: "Link folder",
        });
        await links.getByLabel("Folder path").fill("work/design");
        await submit.click();
        await expect(links.getByRole("alert")).toHaveText(
          "Type an absolute path such as /srv/work/design.",
        );
        await expect(page.getByRole("alertdialog")).toHaveCount(0);

        await links.getByLabel("Folder path").fill(join(folder, "missing"));
        await submit.click();
        await expect(links.getByRole("alert")).toContainText(
          "The folder is missing, is not a folder, or this Node may not read it.",
        );
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expectLayoutHolds(page);
      });
    });
  },
);
