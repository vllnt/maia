import { expect, type Page, test } from "@playwright/test";

import {
  expectQuiet,
  isMobile,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  watchPage,
} from "../../layout/shell.ts";

import {
  archiveElsewhere,
  chipOf,
  chipsOf,
  client,
  openHome,
  orderOf,
  ownPage,
  panelOf,
  stampOf,
} from "./shared.ts";

/** Adds a page as another writer would (an agent's Session tool or the CLI call the same operation). */
const addPage = async (projectId: string, word: string) => {
  const own = ownPage(word);
  const text = `What ${own.title} tracks.`;
  const stamp = stampOf();
  const node = await client();
  const { page } = await node.createProjectPage(
    {
      blocks: [
        {
          body: { text },
          id: "blk_waits",
          keeper: "node",
          purpose: "What the release waits on.",
          type: "markdown",
        },
      ],
      commandId: `command_page_create_${stamp}`,
      projectId,
      purpose: "Where the release stands.",
      slug: own.slug,
      title: own.title,
    },
    { messageId: `request_page_create_${stamp}` },
  );
  return { ...own, id: page.id, text };
};

/** Renames a page as another writer, at the revision the Node holds now. */
const renameElsewhere = async (
  projectId: string,
  pageId: string,
  title: string,
) => {
  const node = await client();
  const stamp = stampOf();
  const { page } = await node.showProjectPage(
    { pageId, projectId },
    { messageId: `request_page_show_${stamp}` },
  );
  await node.patchProjectPage(
    {
      commandId: `command_page_rename_${stamp}`,
      expectedStructureRevision: page.structureRevision,
      ops: [{ op: "page.set", title }],
      pageId,
      projectId,
    },
    { messageId: `request_page_rename_${stamp}` },
  );
};

const pageIdOf = async (projectId: string, slug: string) => {
  const node = await client();
  const { pages } = await node.listProjectPages(
    { projectId },
    { messageId: `request_${stampOf()}` },
  );
  const found = pages.find((each) => each.slug === slug);
  if (found === undefined) throw new Error(`No page ${slug}.`);
  return found.id;
};

/** Adds a page through the `+` form, as a person does; it opens at once. */
const addThroughForm = async (page: Page, word: string) => {
  const own = ownPage(word);
  await chipsOf(page).getByRole("button", { name: "New page" }).click();
  const form = panelOf(page).getByRole("form", { name: "New page" });
  await form.getByLabel("Title").fill(own.title);
  await form.getByLabel("Purpose, in one sentence").fill(`Why ${word} exists.`);
  await form.getByRole("button", { name: "Add page" }).click();
  await expect(chipOf(page, own.title)).toHaveAttribute("aria-current", "page");
  await expect(
    panelOf(page).getByRole("heading", { name: own.title }),
  ).toBeVisible();
  return own;
};

const pageAction = async (page: Page, title: string, action: string) => {
  await panelOf(page)
    .getByRole("button", { name: `Page actions for ${title}` })
    .click();
  await page.getByRole("menuitem", { exact: true, name: action }).click();
};

/** The two slugs' order among the page tabs: the first one's index is lower. */
const expectBefore = async (page: Page, first: string, second: string) => {
  await expect
    .poll(async () => {
      const order = await orderOf(page);
      return (
        order.includes(first) && order.indexOf(first) < order.indexOf(second)
      );
    })
    .toBe(true);
};

test.describe(
  "a Project's Home with its pages",
  { tag: "@flow:project-page" },
  () => {
    test("lets a person add, rename, reorder and archive pages with Undo", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      await openHome(page);
      const first = await addThroughForm(page, "Release");
      const second = await addThroughForm(page, "Runbook");
      const third = await addThroughForm(page, "Metrics");
      await expectBefore(page, "home", first.slug);
      await expectBefore(page, first.slug, second.slug);
      await expectBefore(page, second.slug, third.slug);
      await shotOf(page, "home-pages", "light");

      await pageAction(page, third.title, "Rename");
      const renamed = `${third.title} renamed`;
      const rename = panelOf(page).getByRole("form", {
        name: `Rename ${third.title}`,
      });
      await rename.getByLabel("Title").fill(renamed);
      await rename.getByRole("button", { name: "Save" }).click();
      await expect(
        panelOf(page).getByRole("heading", { name: renamed }),
      ).toBeVisible();
      await expect(chipOf(page, renamed)).toBeVisible();

      await pageAction(page, renamed, "Move left");
      await expectBefore(page, third.slug, second.slug);
      await chipOf(page, first.title).focus();
      await page.keyboard.press("Alt+ArrowRight");
      await expectBefore(page, third.slug, first.slug);
      if (!isMobile(page)) {
        await chipOf(page, second.title).dragTo(chipOf(page, first.title));
        await expectBefore(page, second.slug, first.slug);
      }
      await shotOf(page, "home-pages-moved", "light");

      await chipOf(page, first.title).click();
      await pageAction(page, first.title, "Archive");
      await expect(chipOf(page, first.title)).toHaveCount(0);
      const undo = panelOf(page)
        .getByRole("status")
        .filter({
          hasText: `Archived ${first.title}.`,
        });
      await expect(undo).toBeVisible();
      await shotOf(page, "home-pages-archived", "light");
      await undo.getByRole("button", { name: "Undo" }).click();
      await expect(chipOf(page, first.title)).toHaveAttribute(
        "aria-current",
        "page",
      );
      expectQuiet(watched);
      const ids = await Promise.all(
        [first, second, third].map(async ({ slug }) =>
          pageIdOf(projects.web, slug),
        ),
      );
      await Promise.all(
        ids.map(async (id) => archiveElsewhere(projects.web, id)),
      );
    });

    test("shows a page an agent adds at once, with a dot until opened, and keeps the open page in the address", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      await openHome(page);
      const added = await addPage(projects.web, "Agent board");
      const chip = chipOf(page, added.title);
      await expect(chip).toBeVisible({ timeout: 2000 });
      await expect(chip.getByRole("img", { name: "new" })).toBeVisible();
      await shotOf(page, "home-pages-agent", "light");
      await chip.click();
      await expect(chip.getByRole("img", { name: "new" })).toHaveCount(0);
      await expect(panelOf(page).getByText(added.text)).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`[?&]page=${added.slug}`, "u"));

      await page.reload();
      await showPanel(page);
      await expect(chipOf(page, added.title)).toHaveAttribute(
        "aria-current",
        "page",
      );
      await page.goto(`${await projectUrl("web")}?panel=settings`);
      // This address opens the panel's drawer itself a paint after it shows, and an open drawer holds its own history entry at the same address: a Back from there shuts the drawer and stays on the page.
      await expect(rightPanel(page)).toBeVisible();
      const layered = await page
        .getByRole("dialog", { name: "Panel" })
        .isVisible();
      await page.goBack();
      if (layered) await page.goBack();
      await expect(page).toHaveURL(new RegExp(`[?&]page=${added.slug}`, "u"));
      await showPanel(page);
      await expect(
        panelOf(page).getByRole("heading", { name: added.title }),
      ).toBeVisible();
      expectQuiet(watched);
      await archiveElsewhere(projects.web, added.id);
    });

    test("keeps a person's text when someone renamed the page first, and restores an older revision", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      const added = await addPage(projects.web, "Shared notes");
      await openHome(page, `?page=${added.slug}`);
      await expect(
        panelOf(page).getByRole("heading", { name: added.title }),
      ).toBeVisible();

      await pageAction(page, added.title, "Rename");
      const form = panelOf(page).getByRole("form", {
        name: `Rename ${added.title}`,
      });
      const mine = `${added.title} mine`;
      await form.getByLabel("Title").fill(mine);
      await renameElsewhere(projects.web, added.id, `${added.title} theirs`);
      await form.getByRole("button", { name: "Save" }).click();
      await expect(
        panelOf(page).getByText(
          "Someone changed this page since you opened it",
        ),
      ).toBeVisible();
      await expect(form.getByLabel("Title")).toHaveValue(mine);
      await expect(
        panelOf(page).getByText("Last changed by Operator.", { exact: true }),
      ).toBeVisible();
      await expect(
        panelOf(page).getByRole("heading", { name: `${added.title} theirs` }),
      ).toBeVisible();
      await form.getByRole("button", { name: "Save" }).click();
      await expect(
        panelOf(page).getByRole("heading", { name: mine }),
      ).toBeVisible();

      await panelOf(page).getByRole("button", { name: "History" }).click();
      await panelOf(page)
        .getByRole("button", { name: "Restore revision 1" })
        .click();
      await expect(
        panelOf(page).getByRole("heading", { exact: true, name: added.title }),
      ).toBeVisible();
      await expect(
        panelOf(page)
          .getByRole("list", { name: "Revisions, newest first" })
          .getByRole("listitem")
          .first(),
      ).toContainText("restored revision 1");
      expectQuiet(watched);
      await archiveElsewhere(projects.web, added.id);
    });
  },
);
