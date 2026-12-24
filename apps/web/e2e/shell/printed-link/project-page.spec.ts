import { expect, type Locator, type Page, test } from "@playwright/test";

import { nodeClientOf } from "../../stack/node.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  openIn,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  stackOf,
  THEMES,
  watchPage,
} from "../layout/shell.ts";

const panelOf = (page: Page) => rightPanel(page).getByRole("tabpanel");
const chipsOf = (page: Page) =>
  panelOf(page).getByRole("navigation", { name: "Project pages" });
const chipOf = (page: Page, title: string) =>
  chipsOf(page).getByRole("button", { name: title });

/** The page tabs' slugs, left to right. */
const orderOf = (page: Page) =>
  chipsOf(page)
    .locator("[data-page-chip]")
    .evaluateAll((chips) => chips.map((chip) => chip.dataset.pageChip ?? ""));

/** A title and slug of its own, short enough that three page tabs fit a 1280 px window's panel. */
const ownPage = (word: string) => {
  const stamp = crypto.randomUUID().replaceAll("-", "").slice(0, 6);
  const title = `${word} ${stamp}`;
  return {
    slug: title.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-"),
    title,
  };
};

/** Opens the seeded web Project's Home tab (the panel on a narrow window). */
const openHome = async (page: Page, query = "") => {
  await openIn(page, `${await projectUrl("web")}${query}`);
  await showPanel(page);
  const tab = rightPanel(page).getByRole("tab", { exact: true, name: "Home" });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(chipsOf(page)).toBeVisible();
};

const client = async () => {
  const { node } = await stackOf();
  return nodeClientOf(node.root);
};
const stampOf = () => crypto.randomUUID().replaceAll("-", "");

/** Changes the Home's "about" block as the operator, through the SDK the app uses; returns the new revision. */
const rebuildAbout = async (projectId: string, text: string) => {
  const node = await client();
  const stamp = stampOf();
  const { page } = await node.showProjectPage(
    { projectId, slug: "home" },
    { messageId: `request_page_show_${stamp}` },
  );
  const about = page.blocks.find(({ id }) => id === "blk_about");
  if (about === undefined) throw new Error("The Home has no about block.");
  const patched = await node.patchProjectPage(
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

/**
 * Adds a page with every visual block an agent writes: long Markdown with a
 * table and fenced HTML, a callout, pairs, a line chart, a bar chart whose
 * series are flat and single-point, and a metric with its sparkline. The
 * operator seeds it to test the drawing; the Node store test writes the same
 * blocks as a Session.
 */
const addVisualPage = async (projectId: string) => {
  const own = ownPage("Visual");
  const stamp = stampOf();
  const node = await client();
  const markdown = [
    "## Release checks",
    "",
    "Every check the release waits on, with who keeps it and where it stands; a long cell wraps inside its column rather than widening the panel past the window.",
    "",
    "| Check | Owner | State |",
    "| --- | :-: | --: |",
    "| `ci` | agent:release-manager | **green** after the retry that cleared the flaky browser suite |",
    "| docs | person | waiting |",
    "",
    "```html",
    "<script>flagged()</script>",
    "```",
  ].join("\n");
  const { page } = await node.createProjectPage(
    {
      blocks: [
        {
          body: { text: markdown },
          id: "blk_notes",
          purpose: "What the release waits on.",
          type: "markdown",
        },
        {
          body: {
            text: "Freeze on Friday at 18:00; land fixes before then.",
            title: "Release freeze",
            tone: "warn",
          },
          id: "blk_freeze",
          purpose: "What the team must know this week.",
          type: "callout",
        },
        {
          body: {
            items: [
              { key: "Channel", value: "canary" },
              { key: "Owner", value: "agent:release-manager" },
            ],
          },
          id: "blk_release",
          purpose: "Where the release runs and who keeps it.",
          type: "kv",
        },
        {
          body: {
            kind: "line",
            labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
            series: [
              { label: "p95", points: [14, 12, 11, 9, 9] },
              { label: "p50", points: [8, 7, 7, 6, 5] },
            ],
            summary: "CI time fell from 14 to 9 minutes this week.",
            unit: "min",
          },
          id: "blk_ci_trend",
          purpose: "How long CI takes, day by day.",
          type: "chart",
        },
        {
          body: {
            kind: "bar",
            series: [
              { label: "flat", points: [3, 3, 3] },
              { label: "single", points: [7] },
            ],
            summary: "Flat and single-point series.",
          },
          id: "blk_edges",
          purpose: "Edge cases a chart draws without breaking.",
          type: "chart",
        },
        {
          body: {
            measuredAt: new Date().toISOString(),
            sparkline: [14, 12, 11, 9, 9],
            unit: "min",
            value: 9,
          },
          id: "blk_ci",
          purpose: "How long CI takes now.",
          type: "metric",
        },
      ],
      commandId: `command_page_visual_${stamp}`,
      projectId,
      purpose: "Release health at a glance.",
      slug: own.slug,
      title: own.title,
    },
    { messageId: `request_page_visual_${stamp}` },
  );
  return { ...own, id: page.id };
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

/** Archives a page the test made, so the Project keeps room for the next run's pages. */
const archiveElsewhere = async (projectId: string, pageId: string) => {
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

const expectTarget = async (chip: Locator) => {
  const box = await chip.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(
    isMobile(chip.page()) ? 44 : 28,
  );
};

test.describe(
  "a Project's Home with its pages",
  { tag: "@flow:project-page" },
  () => {
    test("has no Page tab, opens Home for ?panel=page, and shows a change made elsewhere without a reload", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { projects } = await seededOf();
      await openHome(page, "?panel=page");
      await expect(
        rightPanel(page).getByRole("tab", { exact: true, name: "Page" }),
      ).toHaveCount(0);
      const panel = panelOf(page);
      const [first] = await orderOf(page);
      expect(first).toBe("home");
      await expect(
        chipsOf(page).locator('[data-page-chip="home"]'),
      ).toHaveAttribute("aria-current", "page");
      await expectTarget(chipsOf(page).locator('[data-page-chip="home"]'));
      await expect(panel.getByRole("heading", { name: "Home" })).toBeVisible();
      await expect(panel.locator('[data-block="blk_about"]')).toBeVisible();

      const text = `Release notes for ${test.info().project.name}, ${String(Date.now())}.`;
      const revision = await rebuildAbout(projects.web, text);
      await expect(panel.getByText(text)).toBeVisible({ timeout: 5000 });
      await expect(panel.getByTestId("page-updated")).toContainText(
        `Revision ${revision}, last changed by Operator`,
      );
      await panel.getByRole("button", { name: "History" }).click();
      const newest = panel
        .getByRole("list", { name: "Revisions, newest first" })
        .getByRole("listitem")
        .first();
      await expect(newest).toContainText(`Revision ${revision}`);
      await expect(newest).toContainText("set blk_about");
      expectQuiet(watched);
    });

    test("names each Inbox item in words and folds past five behind Show all", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openHome(page);
      const block = panelOf(page).locator('[data-block="blk_inbox"]');
      const rows = block.getByRole("listitem");
      await expect(rows.first()).toBeVisible();
      await expect(block).not.toContainText(
        /finished_session|failed_turn|goal_drift|must_read|secret_request/u,
      );
      await expect(block).not.toContainText(/and \d+ more/u);
      await expect(
        rows.filter({ hasText: / finished/u }).first(),
      ).toBeVisible();
      await expect(rows).toHaveCount(5);
      const showAll = block.getByRole("button", { name: /^Show all \d+$/u });
      const total = Number(
        /\d+/u.exec((await showAll.textContent()) ?? "")?.[0] ?? "0",
      );
      expect(total).toBeGreaterThan(5);
      await showAll.click();
      await expect(rows).toHaveCount(total);
      await expectNoHorizontalOverflow(page);
      expect(
        await block.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await block.getByRole("button", { name: "Show fewer" }).click();
      await expect(rows).toHaveCount(5);
      await expect(showAll).toBeVisible();
      expectQuiet(watched);
    });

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

    THEMES.map((theme) => {
      test(`draws an agent's visual blocks from their data within the window, ${theme}`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        const { projects } = await seededOf();
        const added = await addVisualPage(projects.web);
        await openIn(
          page,
          `${await projectUrl("web")}?panel=page&page=${added.slug}`,
          {
            theme,
          },
        );
        await showPanel(page);
        const panel = panelOf(page);
        await expect(
          panel.getByRole("heading", { name: added.title }),
        ).toBeVisible();

        const table = panel.getByRole("table").first();
        await expect(table.getByRole("columnheader")).toHaveText([
          "Check",
          "Owner",
          "State",
        ]);
        await expect(table.getByRole("row")).toHaveCount(3);
        await expect(
          panel.getByText("<script>", { exact: false }),
        ).toBeVisible();
        await expect(page.locator("script:has-text('flagged')")).toHaveCount(0);
        await expect(panel.getByRole("note")).toContainText("Freeze");
        await expect(panel.locator("dt").first()).toHaveText("Channel");
        const widths = await Promise.all(
          [
            "CI time fell from 14 to 9 minutes this week.",
            "Flat and single-point series.",
          ].map(async (summary) => {
            const chart = panel.getByRole("img", { name: summary });
            await expect(chart).toBeVisible();
            const box = await chart.boundingBox();
            return box?.width ?? 0;
          }),
        );
        expect(Math.min(...widths)).toBeGreaterThan(200);
        const coordinates = await panel
          .locator("svg polyline, svg rect")
          .evaluateAll((marks) =>
            marks.flatMap((mark) =>
              ["points", "x", "y", "height", "width"].map(
                (name) => mark.getAttribute(name) ?? "",
              ),
            ),
          );
        expect(coordinates.join(" ")).not.toMatch(/NaN|Infinity/u);
        await expect(
          panel.locator("[data-block='blk_ci'] svg[aria-hidden='true']"),
        ).toBeVisible();

        await expectNoHorizontalOverflow(page);
        const panelOverflow = await panel.evaluate(
          (node) => node.scrollWidth - node.clientWidth,
        );
        expect(panelOverflow, "panel overflow").toBeLessThanOrEqual(0);
        await shotOf(page, "page-visual-blocks", theme);
        expectQuiet(watched);
        await archiveElsewhere(projects.web, added.id);
      });
    });
  },
);
