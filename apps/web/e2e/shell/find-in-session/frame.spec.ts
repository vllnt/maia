import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { calmHost, layNodeStatus } from "../../codex/faked/lay.ts";
import { AGENTS, CONTAINERS, PROJECTS } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { sizeOf } from "../../stack/page.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  isMobile,
  openIn,
  openQuestion,
  openRail,
  projectRow,
  projectUrl,
  seededOf,
  sidebar,
  topBarRemovals,
  urlOf,
  watchPage,
  watchTopBar,
} from "../layout/shell.ts";

/**
 * The frame around every page on the seeded Node: the sidebar with the
 * Workspace's Projects and their Agents, the top bar, the Workspace
 * switcher, the dividers and the drawers below each breakpoint.
 */
const widthOf = async (target: Locator) => {
  // Right after load the panes can leave the page for a moment and come
  // back, so the read retries until the element has a box.
  const measured = { width: 0 };
  await expect(async () => {
    ({ width: measured.width } = await sizeOf(target));
  }).toPass();
  return measured.width;
};

const WEB = PROJECTS.web.name;

/** The Web Project's row, opened to show its Agents. */
const expandWeb = async (page: Page) => {
  const row = projectRow(page, WEB);
  if ((await row.getAttribute("aria-expanded")) === "true") return row;
  await row.focus();
  await page.keyboard.press("ArrowRight");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  return row;
};

const agentsOf = (page: Page) =>
  sidebar(page)
    .getByRole("group", { name: `${WEB} Agents` })
    .getByRole("treeitem");

/**
 * Opens the docs Workspace's Inbox once the seeded question waits there,
 * and reads the count its All tab shows.
 */
const openInboxWithQuestion = async (page: Page) => {
  await openQuestion();
  await openIn(page, await inProject("docs", "/inbox"));
  await expect(
    page
      .getByRole("region", { name: "Inbox" })
      .getByText(/asked you a question/u)
      .first(),
  ).toBeVisible();
  const all = page
    .getByRole("navigation", { name: "Inbox filters" })
    .getByRole("button", { name: /^All/u });
  const listed = Number(/\d+/u.exec((await all.textContent()) ?? "")?.[0]);
  expect(listed, "the Inbox lists what waits on the person").toBeGreaterThan(0);
  return listed;
};

/** The top bar's bell as it reads with `unread` items. */
const bellOf = (page: Page, unread: number) =>
  page
    .getByRole("banner")
    .getByRole("button", { name: `Inbox, ${String(unread)} unread` });

/** The count in front of the tab's title, `(3) Maia`; none reads 0. */
const tabCountOf = (title: string) =>
  Number(/^\((\d+)\) /u.exec(title)?.[1] ?? 0);

/**
 * Every long border on a window edge, or within 12 px of one: a line that
 * doubles the window's own edge.
 */
const scanEdgeLines = () =>
  [...document.querySelectorAll("body *")].flatMap((element) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || box.width === 0) return [];
    const near = 12;
    const tall = box.height > window.innerHeight / 2;
    const wide = box.width > window.innerWidth / 2;
    const name = element.id === "" ? element.tagName : `#${element.id}`;
    const sides = [
      tall &&
        window.innerWidth - box.right < near &&
        style.borderRightWidth !== "0px" &&
        "right",
      wide &&
        window.innerHeight - box.bottom < near &&
        style.borderBottomWidth !== "0px" &&
        "bottom",
      tall && box.left < near && style.borderLeftWidth !== "0px" && "left",
    ];
    return sides.flatMap((side) =>
      side === false ? [] : [`${side} edge: ${name}`],
    );
  });

/**
 * The frame fills the window: `filler`, the region that ends the row, reaches
 * the window's right and bottom edges, and no line runs along an edge. The
 * centre's bottom gap may be 1 px: the shut bottom dock's resize handle, a
 * transparent strip the pane library draws 1 px high. The read retries while
 * a sheet slides in.
 */
const expectFrameFillsWindow = async (page: Page, filler: Locator) => {
  await expect(async () => {
    expect(await page.evaluate(scanEdgeLines)).toEqual([]);
    const box = await filler.boundingBox();
    const view = page.viewportSize();
    const gaps =
      box === null || view === null
        ? undefined
        : {
            bottom: Math.round(view.height - box.y - box.height),
            right: Math.round(view.width - box.x - box.width),
          };
    expect(gaps?.right).toBe(0);
    expect(gaps?.bottom).toBeLessThanOrEqual(1);
  }).toPass({ timeout: 10_000 });
};

test.describe(
  "the shell frame on the seeded Node",
  { tag: "@flow:frame" },
  () => {
    test("/preview opens a Workspace of the Node", async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await urlOf());
      await expect(page).toHaveURL(/\/preview\/w\/[^/]+$/u);
      await expect(page).toHaveTitle(/· Maia$/u);
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("the sidebar runs search, New Session, Inbox, Tasks, Agents, Routines, then the Workspace's Projects", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web"));
      await openRail(page);
      const rail = sidebar(page);
      await expect(
        rail.getByRole("button", { name: /^Search…/u }),
      ).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
      await expect(
        rail
          .getByRole("list", { name: "Workspace pages" })
          .getByRole("listitem"),
      ).toHaveText([
        /New Session/u,
        /Inbox/u,
        /Tasks/u,
        /Agents/u,
        /Routines/u,
      ]);
      // Tasks wear the to-do list icon; the target stays the Session goal's.
      await expect(
        rail
          .getByRole("link", { name: /^Tasks/u })
          .locator("svg.lucide-list-todo"),
      ).toHaveCount(1);
      await expect(
        rail
          .getByRole("tree", { name: "Projects" })
          .getByRole("treeitem", { level: 1 }),
      ).toHaveText([new RegExp(WEB, "u")]);
      expectQuiet(watched);
    });

    test("the Web Project expands to its seeded Agents, then New Agent, and folds back", async ({
      page,
    }) => {
      await openIn(page, await inProject("web"));
      await openRail(page);
      const row = await expandWeb(page);
      await expect(
        agentsOf(page).filter({ hasText: AGENTS.reviewer.name }),
      ).toHaveCount(1);
      await expect(
        agentsOf(page).filter({ hasText: AGENTS.triager.name }),
      ).toHaveCount(1);
      await expect(agentsOf(page).last()).toHaveText("New Agent");
      await page.keyboard.press("ArrowLeft");
      await expect(row).toHaveAttribute("aria-expanded", "false");
      await expect(
        sidebar(page).getByRole("group", { name: `${WEB} Agents` }),
      ).toHaveCount(0);
    });

    test("the Projects tree is valid ARIA: treeitems and groups alone", async ({
      page,
    }) => {
      await openIn(page, await inProject("web"));
      await openRail(page);
      await expandWeb(page);
      const { violations } = await new AxeBuilder({ page })
        .include('[role="tree"]')
        .withRules(["aria-required-children", "aria-required-parent"])
        .analyze();
      expect(violations.map(({ id }) => id)).toEqual([]);
    });

    test("a click on a Project's chevron shows its Agents and keeps the page", async ({
      page,
    }) => {
      test.skip(
        isMobile(page),
        "A phone shows the chevron on the open Project.",
      );
      const home = await inProject("web");
      const { projects } = await seededOf();
      await openIn(page, home);
      const row = projectRow(page, WEB);
      await row.hover();
      await sidebar(page)
        .locator(`[data-rail-project="${projects.web}"] [data-rail-chevron]`)
        .click();
      await expect(row).toHaveAttribute("aria-expanded", "true");
      await expect(page).toHaveURL(home);
    });

    test("a Project row opens the Project's page", async ({ page }) => {
      await openIn(page, await inProject("web"));
      await openRail(page);
      await projectRow(page, WEB).click();
      await expect(page).toHaveURL(await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: WEB }),
      ).toBeVisible();
    });

    test("an Agent row opens the Agent's page", async ({ page }) => {
      const { agents } = await seededOf();
      await openIn(page, await inProject("web"));
      await openRail(page);
      await expandWeb(page);
      await agentsOf(page).filter({ hasText: AGENTS.reviewer.name }).click();
      await expect(page).toHaveURL(
        await inProject("web", `/agents/${agents.reviewer}`),
      );
      await expect(
        page.getByRole("heading", { level: 1, name: AGENTS.reviewer.name }),
      ).toBeVisible();
    });

    test("the frame mounts once: the top bar never leaves the page after load", async ({
      page,
    }) => {
      await watchTopBar(page);
      await openIn(page, await projectUrl("web"));
      // The page connects right after hydration; give it time to settle.
      await page.waitForLoadState("networkidle");
      expect(await topBarRemovals(page)).toBe(0);
    });

    test("the top bar holds the Inbox bell, Node status and the avatar, and no usage ring without a reading", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await inProject("web"));
      const bar = page.getByRole("banner");
      await expect(
        bar.getByRole("button", { name: /^Inbox(, \d+ unread)?$/u }),
      ).toBeVisible();
      await expect(
        bar.getByRole("button", { name: /^Account menu, /u }),
      ).toBeVisible();
      // Below `md` the Node dot folds away.
      if (!isMobile(page)) {
        await expect(
          bar.getByRole("link", { name: /\. Open Node settings$/u }),
        ).toBeVisible();
      }
      // The seeded Node has no signed-in account, so no allowance reads in percent and no
      // usage ring shows: the ring is never made up (`topbar/status.test.ts` covers its readings).
      await expect(
        bar.getByRole("link", { name: /^Usage: .*\. Open providers$/u }),
      ).toHaveCount(0);
      expectQuiet(watched);
    });

    test(
      "a Session's question reaches the Inbox, and the bell counts what the Inbox counts",
      { tag: "@flow:inbox" },
      async ({ page }) => {
        const watched = watchPage(page);
        // The bell also rings for the machine (`node.status`): a calm one keeps the host's load out.
        await layNodeStatus(page, { hostHealth: calmHost() });
        const listed = await openInboxWithQuestion(page);
        await expect(bellOf(page, listed)).toBeVisible();
        expectQuiet(watched);
      },
    );

    test(
      "a machine's warning adds one to the bell and the tab, and the Inbox lists only what waits on the person",
      { tag: "@flow:inbox" },
      async ({ page }) => {
        const watched = watchPage(page);
        await layNodeStatus(page, { hostHealth: calmHost() });
        const listed = await openInboxWithQuestion(page);
        await expect(bellOf(page, listed)).toBeVisible();
        // The question's Node item counts in the tab first: read the count once it shows.
        await expect(page).toHaveTitle(/^\(\d+\) /u);
        const before = tabCountOf(await page.title());
        // The later route answers first: the next 5-second read finds the disk almost full.
        await layNodeStatus(page, {
          hostHealth: {
            ...calmHost(),
            diskFreeGib: 4,
            diskFreePercent: 4,
            diskPressure: "warn",
            pressure: { level: "warn", resources: ["disk"] },
          },
        });
        const bell = bellOf(page, listed + 1);
        await expect(bell).toBeVisible();
        await expect(page).toHaveTitle(
          new RegExp(`^\\(${String(before + 1)}\\) `, "u"),
        );
        await expect(
          page.getByRole("navigation", { name: "Inbox filters" }),
        ).toContainText(`All${String(listed)}`);
        await bell.click();
        await expect(
          page
            .getByRole("dialog", { name: "Inbox" })
            .getByText(/is almost out of disk space/u),
        ).toBeVisible();
        expectQuiet(watched);
      },
    );

    test(
      "the Workspace switcher names the Workspace and switches to another the Node holds",
      { tag: "@flow:workspace-switch" },
      async ({ page }) => {
        const watched = watchPage(page);
        const { containers } = await seededOf();
        await openIn(page, await inProject("web"));
        const bar = page.getByRole("banner");
        const name = /^Workspace: .+ Switch Workspace$/u;
        await bar
          .getByRole("menuitem", { name })
          .or(bar.getByRole("button", { name }))
          .click();
        const team = new RegExp(CONTAINERS.team.name, "u");
        await page
          .getByRole("menuitemradio", { name: team })
          .or(page.getByRole("button", { name: team }))
          .first()
          .click();
        await expect(page).toHaveURL(await urlOf(`/w/${containers.team}`));
        // Workspace Home's own heading is "Sessions"; the top bar names the Workspace.
        const switched = new RegExp(
          `^Workspace: ${CONTAINERS.team.name}\\..* Switch Workspace$`,
          "u",
        );
        await expect(
          bar
            .getByRole("menuitem", { name: switched })
            .or(bar.getByRole("button", { name: switched })),
        ).toBeVisible();
        await expect(
          page.getByRole("region", { name: "Workspace Home" }),
        ).toBeVisible();
        expectQuiet(watched);
      },
    );

    test("on a phone the top bar's sidebar button opens the sidebar", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page),
        "The sidebar sits beside the page from 768 px.",
      );
      await openIn(page, await inProject("web"));
      await page.getByRole("button", { name: "Show the sidebar" }).click();
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Show the sidebar" }),
      ).toBeHidden();
    });

    test("the centre and the right panel reach the window's edges, with no line on them", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"), { theme: "dark" });
      const centre = page.locator("#preview-centre");
      if ((page.viewportSize()?.width ?? 0) < 1100) {
        await expectFrameFillsWindow(page, centre);
        await page.getByRole("button", { name: "Show the panel" }).click();
        await expectFrameFillsWindow(
          page,
          page.getByRole("dialog", { name: "Panel" }),
        );
        expectQuiet(watched);
        return;
      }
      const panel = page.getByRole("region", { name: "Right panel" });
      await expectFrameFillsWindow(page, panel);
      await page.getByRole("button", { name: "Maximize panel" }).click();
      await expect(centre).toHaveCount(0);
      await expectFrameFillsWindow(page, panel);
      await page.getByRole("button", { name: "Restore panel size" }).click();
      await page.getByRole("button", { name: "Hide right panel" }).click();
      await expect(panel).toBeHidden();
      await expectFrameFillsWindow(page, centre);
      await page.keyboard.press("[");
      await expect(sidebar(page)).toBeHidden();
      await expectFrameFillsWindow(page, centre);
      expectQuiet(watched);
    });

    test("the right panel's divider resizes with the arrow keys", async ({
      page,
    }) => {
      test.skip(
        (page.viewportSize()?.width ?? 0) < 1100,
        "Below 1100 px the right panel is a drawer.",
      );
      await openIn(page, await projectUrl("web"));
      const panel = page.getByRole("region", { name: "Right panel" });
      const before = await widthOf(panel);
      await page.getByRole("separator", { name: "Resize the panel" }).focus();
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => widthOf(panel)).toBeGreaterThan(before);
    });

    test("the sidebar's divider resizes with the arrow keys", async ({
      page,
    }) => {
      test.skip(isMobile(page), "The sidebar is a drawer below 768 px.");
      await openIn(page, await inProject("web"));
      const rail = sidebar(page);
      const before = await widthOf(rail);
      await page.getByRole("separator", { name: "Resize the sidebar" }).focus();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => widthOf(rail)).toBeGreaterThan(before);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await expect.poll(() => widthOf(rail)).toBeLessThan(before);
    });

    test("below 1100 px the right panel is a drawer that opens and shuts", async ({
      page,
    }) => {
      test.skip(
        (page.viewportSize()?.width ?? 0) >= 1100,
        "From 1100 px the right panel sits beside the page.",
      );
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web"));
      await page.getByRole("button", { name: "Show the panel" }).click();
      const panel = page.getByRole("dialog", { name: "Panel" });
      await expect(panel).toBeVisible();
      await expectLayoutHolds(page);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      expectQuiet(watched);
    });

    test("on a phone the sidebar drawer opens and shuts", async ({ page }) => {
      test.skip(
        !isMobile(page),
        "The sidebar sits beside the page from 768 px.",
      );
      await openIn(page, await projectUrl("web"));
      await expect(
        page.getByRole("complementary", { name: "Sidebar" }),
      ).toHaveCount(0);
      await openRail(page);
      await expectLayoutHolds(page);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeHidden();
    });

    test("on a phone the frame holds the height an on-screen keyboard leaves, with the page at the top", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "A desktop window raises no keyboard.");
      await page.addInitScript(fakeKeyboard);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
      );
      // Until the transcript loads, the page may push the composer below a short frame.
      await expect(
        page.getByRole("log", { name: "Conversation" }),
      ).toBeVisible();
      const message = composer(page);
      // A page taller than the window, scrolled down as WebKit scrolls it to a field.
      await page.evaluate(() => {
        const tall = document.createElement("div");
        tall.style.height = "2000px";
        document.body.append(tall);
      });
      await message.focus();
      const heightOf = () =>
        message.evaluate(
          (field) =>
            field.closest<HTMLElement>(".h-dvh")?.style.height ?? "no frame",
        );
      const openKeyboard = (height: number) =>
        page.evaluate((shown) => {
          window.scrollTo(0, 300);
          const fake = window.visualViewport as unknown as { height: number };
          fake.height = shown;
          window.visualViewport?.dispatchEvent(new Event("resize"));
        }, height);
      await openKeyboard(400);
      expect(await heightOf()).toBe("400px");
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      // Without a focused field the frame keeps its CSS height.
      await message.blur();
      await openKeyboard(400);
      expect(await heightOf()).toBe("");
    });
  },
);

/**
 * Stands a visual viewport the test sizes in for the browser's: Chromium
 * raises no on-screen keyboard. It starts as tall as the window.
 */
const fakeKeyboard = () => {
  const fake = Object.assign(new EventTarget(), {
    height: window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
    width: window.innerWidth,
  });
  Object.defineProperty(window, "visualViewport", { value: fake });
};
