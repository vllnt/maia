import { expect, type Locator, type Page, test } from "@playwright/test";

import { PROJECTS } from "../fixture.ts";

import { settleAnimations } from "./layout.ts";
import {
  expectQuiet,
  isMobile,
  openIn,
  openRail,
  projectRow,
  projectUrl,
  sidebar,
  watchPage,
} from "./shell.ts";

/**
 * The sidebar holds the width a person gave it on every page: switching
 * from a page without the right panel to one with it, or opening and
 * shutting that panel, moves the centre alone. The top row and the rail's
 * rows keep their boxes. On a phone the sidebar is a drawer that stays shut
 * until opened.
 */
type Box = {
  readonly h: number;
  readonly w: number;
  readonly x: number;
  readonly y: number;
};

const boxOf = async (target: Locator): Promise<Box> => {
  const measured: { box?: Box } = {};
  await expect(async () => {
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    measured.box = {
      h: Math.round(box.height),
      w: Math.round(box.width),
      x: Math.round(box.x),
      y: Math.round(box.y),
    };
  }).toPass();
  if (measured.box === undefined) throw new Error("The element has no box.");
  return measured.box;
};

const widthOf = async (target: Locator) => {
  const { w } = await boxOf(target);
  return w;
};

const railRows = (page: Page) =>
  sidebar(page)
    .getByRole("list", { name: "Workspace pages" })
    .getByRole("listitem");

/** What must not move on a page switch: the top row and the rail's rows, and the rail's own width. */
const frameBoxes = async (page: Page) => {
  await openRail(page);
  await expect(railRows(page)).toHaveCount(5);
  await settleAnimations(page);
  const rows = await railRows(page).all();
  const boxes = {
    rail: await widthOf(sidebar(page)),
    rows: await Promise.all(rows.map(boxOf)),
    search: await boxOf(
      sidebar(page).getByRole("button", { name: /^Search…/u }),
    ),
    top: await boxOf(page.getByRole("banner").first()),
  };
  if (isMobile(page)) {
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeHidden();
  }
  return boxes;
};

/** Opens a page from the rail, as a person does: through the drawer on a phone. */
const go = async (page: Page, target: Locator, url: RegExp) => {
  await openRail(page);
  await target.click();
  await expect(page).toHaveURL(url);
  if (isMobile(page))
    await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeHidden();
};

const railLink = (page: Page, name: string) =>
  railRows(page).getByRole("link", { name: new RegExp(`^${name}`, "u") });

const togglePanel = async (page: Page, open: boolean) => {
  const button = open
    ? page.getByRole("button", { name: "Show the panel" })
    : page.getByRole("button", { name: "Hide right panel" });
  await button.click();
  const panel = page.getByRole("region", { name: "Right panel" });
  await (open ? expect(panel).toBeVisible() : expect(panel).toBeHidden());
};

test.describe(
  "the sidebar's width across pages",
  { tag: "@flow:frame" },
  () => {
    test("switching pages and the right panel keeps the rail, the top row and the rail's rows in place", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      if (!isMobile(page)) {
        // The person's own width: one step wider than the default.
        const before = await widthOf(sidebar(page));
        await page
          .getByRole("separator", { name: "Resize the sidebar" })
          .focus();
        await page.keyboard.press("ArrowRight");
        await expect
          .poll(async () => widthOf(sidebar(page)))
          .toBeGreaterThan(before);
        await page
          .getByRole("banner")
          .first()
          .click({ position: { x: 1, y: 1 } });
      }
      const first = await frameBoxes(page);
      const widths: Record<string, number> = { "project home": first.rail };
      const steps: readonly (readonly [string, () => Promise<void>])[] = [
        [
          "routines",
          async () => go(page, railLink(page, "Routines"), /\/routines$/u),
        ],
        [
          "agents",
          async () => go(page, railLink(page, "Agents"), /\/agents$/u),
        ],
        ["goals", async () => go(page, railLink(page, "Goals"), /\/goals$/u)],
        ["inbox", async () => go(page, railLink(page, "Inbox"), /\/inbox$/u)],
        [
          "project home with the panel",
          async () => {
            await go(page, projectRow(page, PROJECTS.web.name), /\/p\/[^/]+/u);
            if (!isMobile(page) && (page.viewportSize()?.width ?? 0) >= 1100)
              await expect(
                page.getByRole("region", { name: "Right panel" }),
              ).toBeVisible();
          },
        ],
      ];
      await steps.reduce(async (before, [name, step]) => {
        await before;
        await step();
        const now = await frameBoxes(page);
        widths[name] = now.rail;
        expect.soft(now.top, `top row on ${name}`).toEqual(first.top);
        expect.soft(now.search, `search on ${name}`).toEqual(first.search);
        expect.soft(now.rows, `rail rows on ${name}`).toEqual(first.rows);
      }, Promise.resolve());
      if ((page.viewportSize()?.width ?? 0) >= 1100) {
        await togglePanel(page, false);
        widths["project home without the panel"] = await widthOf(sidebar(page));
        await togglePanel(page, true);
        widths["project home, panel open again"] = await widthOf(sidebar(page));
      }
      await page.reload();
      await expect(
        sidebar(page)
          .or(page.getByRole("button", { name: "Show the sidebar" }))
          .first(),
      ).toBeVisible();
      const reloaded = await frameBoxes(page);
      widths["after a reload"] = reloaded.rail;
      test.info().annotations.push({
        description: JSON.stringify(widths),
        type: "rail widths",
      });
      expect(widths).toEqual(
        Object.fromEntries(Object.keys(widths).map((key) => [key, first.rail])),
      );
      expectQuiet(watched);
    });

    test("a shut sidebar drawer stays shut on every page", async ({ page }) => {
      test.skip(!isMobile(page), "The sidebar is a drawer below 768 px.");
      await openIn(page, await projectUrl("web"));
      const drawer = page.getByRole("dialog", { name: "Sidebar" });
      await ["Routines", "Agents", "Goals", "Inbox"].reduce(
        async (before, name) => {
          await before;
          await go(
            page,
            railLink(page, name),
            new RegExp(`/${name.toLowerCase()}$`, "u"),
          );
          await expect(drawer).toBeHidden();
          await expect(
            page.getByRole("button", { name: "Show the sidebar" }),
          ).toBeVisible();
        },
        Promise.resolve(),
      );
    });
  },
);
