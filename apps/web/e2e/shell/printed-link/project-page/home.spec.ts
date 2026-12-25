import { expect, type Locator, test } from "@playwright/test";

import {
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  rightPanel,
  seededOf,
  watchPage,
} from "../../layout/shell.ts";

import {
  chipsOf,
  client,
  openHome,
  orderOf,
  panelOf,
  stampOf,
} from "./shared.ts";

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
  },
);
