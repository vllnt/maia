import { expect, type Locator, type Page, test } from "@playwright/test";

import { FIXTURES, PROJECTS } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import {
  expectQuiet,
  expectTouchTargets,
  inProject,
  isMobile,
  isTablet,
  openIn,
  openRail,
  projectRow,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  sidebar,
  watchPage,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * Back and Forward on the seeded Node: the browser's buttons, and the edge
 * swipe of the mobile shell, which runs the same step. Each move adds one
 * history entry, so one Back undoes it; a "Back to" link goes back rather
 * than stacking the page it leaves; and a layer that covers the page (a
 * drawer, a phone sheet) takes one entry while open, so Back closes it and
 * leaves the page unchanged.
 */
const historyLength = (page: Page) =>
  page.evaluate(() => globalThis.history.length);

const WEB = PROJECTS.web.name;
const REVIEW = FIXTURES.find(({ key }) => key === "review")?.title ?? "";

/** Waits until the page shows `url`, then checks the history holds `length` entries. */
const expectAt = async (page: Page, url: RegExp | string, length: number) => {
  await expect(page).toHaveURL(url);
  await expect.poll(() => historyLength(page)).toBe(length);
};

/** The sidebar's rows, each leading to a page of its own. */
const RAIL_ROWS: readonly {
  readonly name: string;
  readonly row: (page: Page) => Locator;
  readonly url: RegExp;
}[] = [
  ...(["Inbox", "Tasks", "Agents", "Routines"] as const).map((name) => ({
    name,
    row: (page: Page) =>
      sidebar(page)
        .getByRole("list", { name: "Workspace pages" })
        .getByRole("link", { name: new RegExp(`^${name}`, "u") }),
    url: new RegExp(`/${name.toLowerCase()}$`, "u"),
  })),
  {
    name: "a Project",
    row: (page: Page) => projectRow(page, WEB),
    url: /\/p\/[^/]+$/u,
  },
  {
    name: "Settings",
    row: (page: Page) =>
      sidebar(page).getByRole("link", { exact: true, name: "Settings" }),
    url: /\/preview\/settings/u,
  },
];

const backArrow = (page: Page) =>
  page.getByRole("link", { name: new RegExp(`^Back to .*${WEB}`, "u") });

/** The Web Project's Session that the right panel lists, opened from its row. */
const openReview = async (page: Page) => {
  await showPanel(page);
  await rightPanel(page)
    .getByRole("region", { name: "Sessions" })
    .getByRole("link")
    .filter({ has: page.getByText(REVIEW, { exact: true }) })
    .click();
  await expect(page).toHaveURL(
    await projectUrl("web", `/s/${idOf(await seededOf(), "review")}`),
  );
};

/** Opens the bottom dock with its shortcut, Mod+J. */
const toggleBottom = async (page: Page) => {
  const mac = await page.evaluate(() =>
    /mac|iphone|ipad|ipod/iu.test(navigator.userAgent),
  );
  await page.keyboard.press(mac ? "Meta+j" : "Control+j");
};

/**
 * The layers that cover the page on a phone, each with how it opens, how it
 * shows, and the control that closes it.
 */
const PHONE_LAYERS: readonly {
  readonly close: (page: Page) => Promise<void>;
  readonly layer: (page: Page) => Locator;
  readonly name: string;
  /** The layer belongs to a Session's page. */
  readonly onSession?: true;
  readonly open: (page: Page) => Promise<void>;
}[] = [
  {
    close: async (page) => {
      await page.keyboard.press("Escape");
    },
    layer: (page) => page.getByRole("dialog", { name: "Sidebar" }),
    name: "the sidebar drawer",
    open: openRail,
  },
  {
    close: async (page) => {
      await page.getByRole("button", { name: "Hide right panel" }).click();
    },
    layer: (page) => page.getByRole("dialog", { name: "Panel" }),
    name: "the right panel's drawer",
    open: showPanel,
  },
  {
    close: async (page) => {
      await page.getByRole("button", { name: "Hide bottom panel" }).click();
    },
    layer: (page) => page.getByRole("region", { name: "Bottom panel" }),
    name: "the bottom panel's sheet",
    onSession: true,
    open: toggleBottom,
  },
  {
    close: async (page) => {
      await page.keyboard.press("Escape");
    },
    layer: (page) => page.getByRole("dialog", { name: "Inbox" }),
    name: "the Inbox popover",
    open: async (page) => {
      await page.getByRole("button", { name: /^Inbox/u }).click();
    },
  },
];

/** Opens the Web Project's page from the Workspace's home, so Back has a page to return to. */
const openProjectFromHome = async (page: Page) => {
  await openIn(page, await inProject("web"));
  const home = page.url();
  await openRail(page);
  await projectRow(page, WEB).click();
  const project = await projectUrl("web");
  await expect(page).toHaveURL(project);
  return { home, project };
};

/**
 * The Web Project's page opened from Home, or, for a layer that belongs to
 * a Session (the bottom panel), one of its Sessions opened from the Project's
 * page: where the layer opens, and the page before it.
 */
const openPage = async (page: Page, onSession = false) => {
  const { home, project } = await openProjectFromHome(page);
  if (!onSession) return { at: project, before: home };
  await openRail(page);
  await sidebar(page)
    .locator("[data-rail-session] [data-rail-row]")
    .first()
    .click();
  await expect(page).toHaveURL(/\/s\/[^/?]+$/u);
  return { at: page.url(), before: project };
};

test.describe(
  "Back and Forward on the seeded Node",
  { tag: "@flow:frame" },
  () => {
    RAIL_ROWS.map(({ name, row, url }) => {
      test(`the sidebar's ${name} row adds one entry, and one Back returns`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await inProject("web"));
        const home = page.url();
        const before = await historyLength(page);
        await openRail(page);
        await row(page).first().click();
        await expectAt(page, url, before + 1);
        await page.goBack();
        await expectAt(page, home, before + 1);
        expectQuiet(watched);
      });
    });

    test("a Session's back arrow goes back to its Project: Back and Forward never reopen the Session", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { home, project } = await openProjectFromHome(page);
      await openReview(page);
      const length = await historyLength(page);
      await expectTouchTargets(page, [backArrow(page)]);
      await backArrow(page).click();
      await expectAt(page, project, length);
      await page.goBack();
      await expectAt(page, home, length);
      await page.goForward();
      await expectAt(page, project, length);
      expectQuiet(watched);
    });

    test("opened from a link, a Session's back arrow moves to its Project and Back returns to the Session", async ({
      page,
    }) => {
      const session = await projectUrl(
        "web",
        `/s/${idOf(await seededOf(), "review")}`,
      );
      await openIn(page, session);
      const length = await historyLength(page);
      await backArrow(page).click();
      await expectAt(page, await projectUrl("web"), length + 1);
      await page.goBack();
      await expectAt(page, session, length + 1);
    });

    test("Settings' Back to app goes back to the page the person left", async ({
      page,
    }) => {
      const { home, project } = await openProjectFromHome(page);
      await openRail(page);
      await sidebar(page)
        .getByRole("link", { exact: true, name: "Settings" })
        .click();
      await expect(page).toHaveURL(/\/preview\/settings/u);
      // On a phone the sidebar's drawer adds its entry; Back to app goes back past it.
      await openRail(page);
      const length = await historyLength(page);
      await sidebar(page).getByRole("link", { name: "Back to app" }).click();
      await expectAt(page, project, length);
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toHaveCount(
        0,
      );
      await page.goBack();
      await expectAt(page, home, length);
    });

    PHONE_LAYERS.map(({ close, layer, name, onSession, open }) => {
      test(`on a phone, Back closes ${name} and keeps the page`, async ({
        page,
      }) => {
        test.skip(
          !isMobile(page),
          "Below 768 px alone these layers cover the page.",
        );
        const watched = watchPage(page);
        const { at } = await openPage(page, onSession);
        const length = await historyLength(page);
        await open(page);
        await expect(layer(page)).toBeVisible();
        await expect.poll(() => historyLength(page)).toBe(length + 1);
        await page.goBack();
        await expect(layer(page)).toBeHidden();
        await expectAt(page, at, length + 1);
        expectQuiet(watched);
      });

      test(`on a phone, closing ${name} by its control leaves no entry behind`, async ({
        page,
      }) => {
        test.skip(
          !isMobile(page),
          "Below 768 px alone these layers cover the page.",
        );
        const { at, before } = await openPage(page, onSession);
        await open(page);
        await expect(layer(page)).toBeVisible();
        await close(page);
        await expect(layer(page)).toBeHidden();
        await expect(page).toHaveURL(at);
        // One Back leaves the page: no step stays behind for the shut layer.
        await page.goBack();
        await expect(page).toHaveURL(before);
      });
    });

    test("on a phone, a pane the drawer sends to the bottom sheet keeps one entry, and Back closes the sheet", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "Below 768 px alone the docks are sheets.");
      const { at } = await openPage(page, true);
      const length = await historyLength(page);
      await showPanel(page);
      await rightPanel(page)
        .getByRole("button", { name: "Open a pane" })
        .click();
      await page.getByRole("menuitem", { name: /^Terminal/u }).click();
      const sheet = page.getByRole("region", { name: "Bottom panel" });
      await expect(sheet).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Panel" })).toBeHidden();
      await expect.poll(() => historyLength(page)).toBe(length + 1);
      await page.goBack();
      await expect(sheet).toBeHidden();
      await expectAt(page, at, length + 1);
    });

    test("below 1100 px, Back closes the right panel's drawer and keeps the page; its control leaves no entry", async ({
      page,
    }) => {
      test.skip(
        !isTablet(page),
        "The phone runs this above; from 1100 px the panel sits beside the page.",
      );
      const { home, project } = await openProjectFromHome(page);
      const length = await historyLength(page);
      const drawer = page.getByRole("dialog", { name: "Panel" });
      await showPanel(page);
      await expect(drawer).toBeVisible();
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expectAt(page, project, length + 1);
      await showPanel(page);
      await page.getByRole("button", { name: "Hide right panel" }).click();
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(project);
      await page.goBack();
      await expect(page).toHaveURL(home);
    });

    test("below 1100 px, a tab picked in the right panel's drawer stays in the address once the drawer closes", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page) && !isTablet(page),
        "From 1100 px the panel sits beside the page.",
      );
      const { project } = await openProjectFromHome(page);
      const drawer = page.getByRole("dialog", { name: "Panel" });
      const tab = (name: string) =>
        rightPanel(page).getByRole("tab", { exact: true, name });
      await showPanel(page);
      await tab("GitHub").click();
      await expect(page).toHaveURL(`${project}?panel=github`);
      // Closed by Back, the drawer leaves the page at the tab it showed.
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(`${project}?panel=github`);
      await showPanel(page);
      await expect(tab("GitHub")).toHaveAttribute("aria-selected", "true");
      await tab("Settings").click();
      await expect(page).toHaveURL(`${project}?panel=settings`);
      // Closed by its control, too.
      await page.getByRole("button", { name: "Hide right panel" }).click();
      await expect(drawer).toBeHidden();
      await expect(page).toHaveURL(`${project}?panel=settings`);
      await showPanel(page);
      await expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
    });

    test("on a phone, a move from the bottom panel's sheet closes it, and Back returns to the page under it", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "Below 768 px alone the docks are sheets.");
      const { at, before } = await openPage(page, true);
      const length = await historyLength(page);
      const sheet = page.getByRole("region", { name: "Bottom panel" });
      await toggleBottom(page);
      await expect(sheet).toBeVisible();
      await page.locator("body").press("g");
      await page.locator("body").press("i");
      await expect(page).toHaveURL(await inProject("web", "/inbox"));
      await expect(sheet).toBeHidden();
      await expect.poll(() => historyLength(page)).toBe(length + 1);
      await page.goBack();
      await expectAt(page, at, length + 1);
      await expect(sheet).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(before);
    });

    test("on a phone, hiding the right panel over the bottom panel's sheet keeps the sheet and its entry", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "Below 768 px alone the docks are sheets.");
      const { at } = await openPage(page, true);
      const length = await historyLength(page);
      const sheet = page.getByRole("region", { name: "Bottom panel" });
      const drawer = page.getByRole("dialog", { name: "Panel" });
      await toggleBottom(page);
      await expect(sheet).toBeVisible();
      await page.keyboard.press("]");
      await expect(drawer).toBeVisible();
      await page.getByRole("button", { name: "Hide right panel" }).click();
      await expect(drawer).toBeHidden();
      await expect(sheet).toBeVisible();
      await expectAt(page, at, length + 1);
      await page.goBack();
      await expect(sheet).toBeHidden();
      await expectAt(page, at, length + 1);
    });

    test("on a phone, the Inbox popover shut and opened again before Back lands stays open, with one entry", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page),
        "Below 768 px alone the popover covers the page.",
      );
      const { project } = await openProjectFromHome(page);
      const length = await historyLength(page);
      // Three presses in one task: where each renders at once (Chromium), the
      // third opens it before the second's Back lands; WebKit batches them.
      // Either way the step waits for that Back, if any, to land.
      await page.evaluate(async () => {
        const bell = [...document.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-label") ?? "").startsWith("Inbox"),
        );
        const settled = new Promise((resolve) => {
          globalThis.addEventListener("popstate", resolve, { once: true });
          globalThis.setTimeout(resolve, 500);
        });
        bell?.click();
        bell?.click();
        bell?.click();
        await settled;
      });
      const inbox = page.getByRole("dialog", { name: "Inbox" });
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.isArray(Reflect.get(new Object(history.state), "maiaLayers")),
          ),
        )
        .toBe(true);
      await expect(inbox).toBeVisible();
      await expect.poll(() => historyLength(page)).toBe(length + 1);
      await page.goBack();
      await expect(inbox).toBeHidden();
      await expectAt(page, project, length + 1);
    });

    test("on a phone, Forward onto a shut popover's entry, then the popover again: Back closes it", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page),
        "Below 768 px alone the popover covers the page.",
      );
      const { home, project } = await openProjectFromHome(page);
      const length = await historyLength(page);
      const bell = page.getByRole("button", { name: /^Inbox/u });
      const inbox = page.getByRole("dialog", { name: "Inbox" });
      await bell.click();
      await expect(inbox).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(inbox).toBeHidden();
      await expectAt(page, project, length + 1);
      // Forward returns to the entry the shut popover left.
      await page.goForward();
      await bell.click();
      await expect(inbox).toBeVisible();
      await page.goBack();
      await expect(inbox).toBeHidden();
      await expect(page).toHaveURL(project);
      await page.goBack();
      await expect(page).toHaveURL(home);
    });

    test("on a phone, after a reload on the sidebar drawer's entry, the popover's control leaves no entry behind", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page),
        "Below 768 px alone the layers cover the page.",
      );
      const { home, project } = await openProjectFromHome(page);
      await openRail(page);
      // The reload keeps the drawer's entry and shuts the drawer.
      await page.reload();
      await whenHydrated(page);
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toHaveCount(
        0,
      );
      const inbox = page.getByRole("dialog", { name: "Inbox" });
      await page.getByRole("button", { name: /^Inbox/u }).click();
      await expect(inbox).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(inbox).toBeHidden();
      await expect(page).toHaveURL(project);
      // One Back leaves the Project: no dead entry stays for either layer.
      await page.goBack();
      await expect(page).toHaveURL(home);
    });

    test("on a phone, the Inbox popover's Open Inbox on the Inbox page closes it and stays, and one Back leaves", async ({
      page,
    }) => {
      test.skip(
        !isMobile(page),
        "Below 768 px alone the popover covers the page.",
      );
      const home = await inProject("web");
      const inbox = await inProject("web", "/inbox");
      await openIn(page, home);
      await openRail(page);
      await RAIL_ROWS[0]?.row(page).click();
      await expect(page).toHaveURL(inbox);
      const popover = page.getByRole("dialog", { name: "Inbox" });
      await page.getByRole("button", { name: /^Inbox/u }).click();
      await expect(popover).toBeVisible();
      // The link closes the popover and moves to the page in view: one Back, not two.
      await popover.getByRole("link", { name: "Open Inbox" }).click();
      await expect(popover).toBeHidden();
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.isArray(Reflect.get(new Object(history.state), "maiaLayers")),
          ),
        )
        .toBe(false);
      await expect(page).toHaveURL(inbox);
      await page.goBack();
      await expect(page).toHaveURL(home);
    });

    test("closing a New Routine form opened from its link leaves no entry that Back reopens", async ({
      page,
    }) => {
      const home = await inProject("web");
      const project = await projectUrl("web");
      await openIn(page, home);
      await page.goto(`${project}?new=1`);
      await whenHydrated(page);
      const form = page.getByRole("form", { name: "New Routine" });
      await expect(form).toBeVisible();
      const length = await historyLength(page);
      await form.getByRole("button", { exact: true, name: "Close" }).click();
      await expect(form).toBeHidden();
      await expectAt(page, project, length);
      await page.goBack();
      await expect(page).toHaveURL(home);
      await page.goForward();
      await expect(page).toHaveURL(project);
      await expect(form).toBeHidden();
    });

    test("on a phone, the sidebar drawer giving way to the right panel's keeps the panel open, and Back closes it", async ({
      page,
    }) => {
      test.skip(!isMobile(page), "Below 768 px alone the sidebar is a drawer.");
      const { project } = await openProjectFromHome(page);
      const length = await historyLength(page);
      await openRail(page);
      await page.keyboard.press("]");
      const drawer = page.getByRole("dialog", { name: "Panel" });
      await expect(drawer).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toBeHidden();
      await expect.poll(() => historyLength(page)).toBe(length + 1);
      await page.goBack();
      await expect(drawer).toBeHidden();
      await expectAt(page, project, length + 1);
    });

    test("Back to app goes back to a page whose address holds a filter", async ({
      page,
    }) => {
      const home = await inProject("web", "?mine=1");
      await openIn(page, home);
      await openRail(page);
      await sidebar(page)
        .getByRole("link", { exact: true, name: "Settings" })
        .click();
      await expect(page).toHaveURL(/\/preview\/settings/u);
      await openRail(page);
      const length = await historyLength(page);
      await sidebar(page).getByRole("link", { name: "Back to app" }).click();
      await expect(page).toHaveURL(home);
      // Back, not a new entry: Forward still holds Settings.
      await expect.poll(() => historyLength(page)).toBe(length);
      await page.goForward();
      await expect(page).toHaveURL(/\/preview\/settings/u);
    });

    test("on a wide window, panes beside the page and the Inbox popover add no entry", async ({
      page,
    }) => {
      test.skip(
        isMobile(page) || isTablet(page),
        "From 1100 px the docks sit beside the page.",
      );
      const { at } = await openPage(page, true);
      const length = await historyLength(page);
      await page.getByRole("button", { name: "Hide right panel" }).click();
      await expect(rightPanel(page)).toBeHidden();
      await toggleBottom(page);
      await expect(
        page.getByRole("region", { name: "Bottom panel" }),
      ).toBeVisible();
      await page.getByRole("button", { name: /^Inbox/u }).click();
      await expect(page.getByRole("dialog", { name: "Inbox" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expectAt(page, at, length);
    });
  },
);
