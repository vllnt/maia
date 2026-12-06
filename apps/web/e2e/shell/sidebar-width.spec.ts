import { expect, type Locator, type Page, test } from "@playwright/test";

import { PROJECTS } from "../fixture.ts";

import { settleAnimations } from "./layout.ts";
import {
  expectQuiet,
  inProject,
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
 * from a page without the right panel to one with it, opening and shutting
 * that panel, a reload and a window resize move the centre alone, in every
 * frame the browser paints. The top row and the rail's rows keep their
 * boxes. On a phone the sidebar is a drawer that stays shut until opened.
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

const rightPanel = (page: Page) =>
  page.getByRole("region", { name: "Right panel" });

const isDesktop = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1100;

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

type Frames = { stop: boolean; widths: number[] };

/** Records the sidebar's width in every frame the browser paints, until `paintedWidths`. */
const watchFrames = async (page: Page) => {
  await page.evaluate(() => {
    const frames: Frames = { stop: false, widths: [] };
    Object.assign(globalThis, { sidebarFrames: frames });
    const tick = () => {
      const aside = document.querySelector('aside[aria-label="Sidebar"]');
      if (aside !== null)
        frames.widths.push(Math.round(aside.getBoundingClientRect().width));
      if (!frames.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
};

/** The distinct widths the sidebar painted at since `watchFrames`; none after a reload. */
const paintedWidths = async (page: Page) =>
  page.evaluate(() => {
    const { sidebarFrames } = globalThis as unknown as {
      sidebarFrames?: Frames;
    };
    if (sidebarFrames === undefined) return [];
    sidebarFrames.stop = true;
    return [...new Set(sidebarFrames.widths)];
  });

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
  await (open
    ? expect(rightPanel(page)).toBeVisible()
    : expect(rightPanel(page)).toBeHidden());
};

/** Widens the sidebar by `steps` arrow presses on its divider; returns the new width. */
const widen = async (page: Page, steps: number) => {
  const before = await widthOf(sidebar(page));
  await page.getByRole("separator", { name: "Resize the sidebar" }).focus();
  await Array.from({ length: steps }).reduce(async (previous) => {
    await previous;
    await page.keyboard.press("ArrowRight");
  }, Promise.resolve());
  await expect.poll(async () => widthOf(sidebar(page))).toBeGreaterThan(before);
  await page
    .getByRole("banner")
    .first()
    .click({ position: { x: 1, y: 1 } });
  return widthOf(sidebar(page));
};

const SWITCHES = [
  ["routines", "Routines", /\/routines$/u],
  ["agents", "Agents", /\/agents$/u],
  ["goals", "Goals", /\/goals$/u],
  ["inbox", "Inbox", /\/inbox$/u],
] as const;

const PROJECT_PAGE = /\/p\/[^/]+/u;

test.describe(
  "the sidebar's width across pages",
  { tag: "@flow:frame" },
  () => {
    test("switching pages and the right panel keeps the rail, the top row and the rail's rows in place", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      if (!isMobile(page)) await widen(page, 1);
      const first = await frameBoxes(page);
      const widths: Record<string, readonly number[]> = {
        "project home": [first.rail],
      };
      /** Runs a step, then records each width the rail painted at and checks the boxes. */
      const record = async (name: string, step: () => Promise<void>) => {
        if (!isMobile(page)) await watchFrames(page);
        await step();
        const now = await frameBoxes(page);
        const painted = isMobile(page) ? [] : await paintedWidths(page);
        widths[name] = [...new Set([...painted, now.rail])];
        expect.soft(now.top, `top row on ${name}`).toEqual(first.top);
        expect.soft(now.search, `search on ${name}`).toEqual(first.search);
        expect.soft(now.rows, `rail rows on ${name}`).toEqual(first.rows);
      };
      await SWITCHES.reduce(async (before, [name, link, url]) => {
        await before;
        await record(name, async () => go(page, railLink(page, link), url));
      }, Promise.resolve());
      await record("project home with the panel", async () => {
        await go(page, projectRow(page, PROJECTS.web.name), PROJECT_PAGE);
        if (isDesktop(page)) await expect(rightPanel(page)).toBeVisible();
      });
      if (isDesktop(page)) {
        await record("project home without the panel", async () =>
          togglePanel(page, false),
        );
        await record("project home, panel open again", async () =>
          togglePanel(page, true),
        );
      }
      await record("after a reload", async () => {
        await page.reload();
      });
      await record("after a reload on Routines", async () => {
        await page.goto(await inProject("web", "/routines"));
      });
      await record("project home after that reload", async () =>
        go(page, projectRow(page, PROJECTS.web.name), PROJECT_PAGE),
      );
      test.info().annotations.push({
        description: JSON.stringify(widths),
        type: "rail widths",
      });
      expect(widths).toEqual(
        Object.fromEntries(
          Object.keys(widths).map((key) => [key, [first.rail]]),
        ),
      );
      expectQuiet(watched);
    });

    test("a window resize keeps the rail's width, and a narrow window takes the right panel's space first", async ({
      page,
    }) => {
      test.skip(!isDesktop(page), "The right panel is a drawer below 1100 px.");
      await openIn(page, await projectUrl("web"));
      await expect(rightPanel(page)).toBeVisible();
      const kept = await widen(page, 1);
      await page.setViewportSize({ height: 900, width: 1920 });
      await expect.poll(async () => widthOf(sidebar(page))).toBe(kept);
      await page.setViewportSize({ height: 900, width: 1150 });
      await expect.poll(async () => widthOf(sidebar(page))).toBe(kept);
      await go(page, railLink(page, "Routines"), /\/routines$/u);
      const wide = await widen(page, 2);
      await watchFrames(page);
      await go(page, projectRow(page, PROJECTS.web.name), PROJECT_PAGE);
      await expect(rightPanel(page)).toBeVisible();
      await settleAnimations(page);
      expect(await paintedWidths(page)).toEqual([wide]);
    });

    test("a Customise width previews without being kept, and the last width a person chose wins", async ({
      page,
    }) => {
      test.skip(isMobile(page), "The sidebar is a drawer below 768 px.");
      await openIn(page, await inProject("web", "/routines"));
      const dragged = await widen(page, 1);
      await sidebar(page)
        .getByRole("button", { name: /^Search…/u })
        .click();
      const launcher = page.getByRole("dialog", { name: "Launcher" });
      await launcher.getByRole("combobox").fill("Customise the interface");
      await page.keyboard.press("Enter");
      const width = page
        .getByRole("complementary", { name: "Customise" })
        .getByRole("slider", { name: /^Width/u });
      const preview = page.getByLabel("Preview of your changes");
      await width.fill("392");
      await expect.poll(async () => widthOf(sidebar(page))).toBe(392);
      await preview.getByRole("button", { name: "Discard" }).click();
      await expect.poll(async () => widthOf(sidebar(page))).toBe(dragged);
      await width.fill("208");
      await preview.getByRole("button", { name: "Keep" }).click();
      await expect.poll(async () => widthOf(sidebar(page))).toBe(208);
      await page.reload();
      await expect.poll(async () => widthOf(sidebar(page))).toBe(208);
      const later = await widen(page, 1);
      await page.reload();
      await expect.poll(async () => widthOf(sidebar(page))).toBe(later);
    });

    test("a hidden sidebar and a dragged right panel stay as they were after a reload", async ({
      page,
    }) => {
      test.skip(!isDesktop(page), "The right panel is a drawer below 1100 px.");
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      await expect(rightPanel(page)).toBeVisible();
      const rail = await widen(page, 1);
      await page.getByRole("separator", { name: "Resize the panel" }).focus();
      await page.keyboard.press("ArrowLeft");
      await page
        .getByRole("banner")
        .first()
        .click({ position: { x: 1, y: 1 } });
      const panel = await widthOf(rightPanel(page));
      await page.keyboard.press("[");
      await expect(sidebar(page)).toBeHidden();
      await page.reload();
      await expect(rightPanel(page)).toBeVisible();
      await settleAnimations(page);
      await expect(sidebar(page)).toBeHidden();
      expect(await widthOf(rightPanel(page))).toBe(panel);
      await page.keyboard.press("[");
      await expect.poll(async () => widthOf(sidebar(page))).toBe(rail);
      expectQuiet(watched);
    });

    test("loading Routines straight after a Project keeps the panel's pane shut, and the Project shows it again", async ({
      page,
    }) => {
      test.skip(!isDesktop(page), "The right panel is a drawer below 1100 px.");
      await openIn(page, await projectUrl("web"));
      await expect(rightPanel(page)).toBeVisible();
      await page.goto(await inProject("web", "/routines"));
      await expect(railRows(page)).toHaveCount(5);
      await settleAnimations(page);
      expect(await widthOf(page.locator("[data-panel]#panel"))).toBe(0);
      await expect(railRows(page)).toHaveCount(5);
      await page.goto(await projectUrl("web"));
      await expect(rightPanel(page)).toBeVisible();
      await settleAnimations(page);
      await expect(rightPanel(page)).toBeVisible();
    });

    test("a shut sidebar drawer stays shut on every page", async ({ page }) => {
      test.skip(!isMobile(page), "The sidebar is a drawer below 768 px.");
      await openIn(page, await projectUrl("web"));
      const drawer = page.getByRole("dialog", { name: "Sidebar" });
      await SWITCHES.reduce(async (before, [, link, url]) => {
        await before;
        await go(page, railLink(page, link), url);
        await expect(drawer).toBeHidden();
        await expect(
          page.getByRole("button", { name: "Show the sidebar" }),
        ).toBeVisible();
      }, Promise.resolve());
    });
  },
);
