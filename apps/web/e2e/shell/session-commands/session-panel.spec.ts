import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  openIn,
  openRail,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  sidebar,
  type Theme,
  THEMES,
  watchPage,
} from "../layout/shell.ts";

/**
 * The right panel by scope: a Session's page shows its Session tabs, a
 * Project's page its Project tabs; each Session keeps its own tab; the
 * rail lists a Project's Sessions; the panel commands land on pages that
 * show their tab.
 */

const PROJECT_TABS = ["Home", "Automation", "GitHub", "Settings"] as const;

/** A tab by its label; its name may carry a status after the label. */
const tab = (page: Page, label: string) =>
  page.getByRole("tab", { name: new RegExp(`^${label}( |$)`, "u") });

const expectSelected = async (page: Page, label: string) => {
  await expect(tab(page, label)).toHaveAttribute("aria-selected", "true");
};

const workId = async () => idOf(await seededOf(), "work");

const sessionUrl = async () => projectUrl("web", `/s/${await workId()}`);

/** A Session's row in the rail, under its Project. */
const railSession = (page: Page, id: string) =>
  sidebar(page).locator(`[data-rail-session="${id}"] [data-rail-row]`);

/** Another Session the rail lists beside the open one. */
const otherRailId = async (page: Page, openId: string) => {
  await openRail(page);
  const id = await sidebar(page)
    .locator(`[data-rail-session]:not([data-rail-session="${openId}"])`)
    .first()
    .getAttribute("data-rail-session");
  if (id === null) throw new Error("The rail lists no other Session.");
  return id;
};

/** Opens a pane of the right panel from its "+" menu. */
const addPane = async (page: Page, label: string) => {
  await rightPanel(page).getByRole("button", { name: "Open a pane" }).click();
  await page
    .getByRole("menuitem", { name: new RegExp(`^${label}`, "u") })
    .click();
  await expectSelected(page, label);
};

/** Goes to a Session through its rail row, as a person does. */
const viaRail = async (page: Page, id: string) => {
  await openRail(page);
  await railSession(page, id).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`, "u"));
};

/** Goes back to the Session before: the rail lists its first Sessions and the open one, so it may not show that one. */
const backTo = async (page: Page, id: string) => {
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`, "u"));
};

/** The right tab the dock stored for a Project's page. */
const storedProjectTab = async (page: Page) => {
  const raw = await page.evaluate(() =>
    localStorage.getItem("maia.preview.dock"),
  );
  return /"right":\{[^}]*"active":"(\w+)"/u.exec(raw ?? "")?.[1];
};

const expectNoProjectTab = async (page: Page) => {
  await Promise.all(
    PROJECT_TABS.map(async (label) => {
      await expect(tab(page, label)).toHaveCount(0);
    }),
  );
};

test.describe("the Session panel", { tag: "@flow:session-panes" }, () => {
  test("a Session's page shows its own tabs, Session first, and no Project tab", async ({
    page,
  }) => {
    const watched = watchPage(page);
    await openIn(page, await sessionUrl());
    await showPanel(page);
    const tabs = rightPanel(page).getByRole("tab");
    await expect(tabs.first()).toHaveAccessibleName(/^Session/u);
    await expectSelected(page, "Session");
    await expectNoProjectTab(page);
    await expect(page.getByRole("button", { name: "Tools" })).toHaveCount(0);
    await rightPanel(page).getByRole("button", { name: "Open a pane" }).click();
    const rows = page.getByRole("menu").getByRole("menuitem");
    await expect(rows.first()).toHaveText(/^Session/u);
    await expect(
      rows.filter({ hasText: /^(Home|Automation|GitHub|Settings)/u }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expectNoHorizontalOverflow(page);
    expectQuiet(watched);
  });

  test("each Session keeps its own tab and fold across Sessions and a reload", async ({
    page,
  }) => {
    test.skip(
      (page.viewportSize()?.width ?? 0) < 1100,
      "Below 1100 px the panel is a sheet the rail drawer covers.",
    );
    const watched = watchPage(page);
    const work = await workId();
    await openIn(page, await sessionUrl());
    const other = await otherRailId(page, work);
    await addPane(page, "Changes");
    await page.getByRole("button", { name: "Maximize panel" }).click();
    await expect(composer(page)).toHaveCount(0);
    await viaRail(page, other);
    await expect(composer(page)).toBeVisible();
    await expectSelected(page, "Session");
    await addPane(page, "Files");
    await backTo(page, work);
    await expectSelected(page, "Changes");
    await page.reload();
    await expectSelected(page, "Changes");
    await page.getByRole("button", { name: "Restore panel size" }).click();
    await page.getByRole("button", { name: "Hide right panel" }).click();
    await expect(rightPanel(page)).toHaveCount(0);
    await viaRail(page, other);
    await expectSelected(page, "Files");
    await backTo(page, work);
    await expect(rightPanel(page)).toHaveCount(0);
    expectQuiet(watched);
  });

  test("Show Session details reopens Files on the phone", async ({ page }) => {
    test.skip(!isMobile(page), "The details button belongs to the phone.");
    await openIn(page, await sessionUrl());
    await showPanel(page);
    await addPane(page, "Files");
    await page.keyboard.press("Escape");
    await expect(rightPanel(page)).toBeHidden();
    await page.getByRole("button", { name: "Show Session details" }).click();
    await expectSelected(page, "Files");
  });

  test("the rail lists the Project's Sessions, marks the open one, and Mod+Shift+S folds the panel", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const workRow = railSession(page, await workId());
    await openIn(page, await sessionUrl());
    const other = railSession(page, await otherRailId(page, await workId()));
    await expect(workRow).toHaveAttribute("aria-current", "page");
    await expect(other).not.toHaveAttribute("aria-current", "page");
    await workRow.focus();
    await workRow.press("ArrowLeft");
    await expect(
      workRow
        .locator("xpath=ancestor::li[@data-rail-project]")
        .locator("[data-rail-project-row]"),
    ).toBeFocused();
    if (isMobile(page)) {
      const box = await workRow.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      await other.click();
      // Switching closes the drawer.
      await expect(page.getByRole("dialog", { name: "Sidebar" })).toHaveCount(
        0,
      );
      expectQuiet(watched);
      return;
    }
    await showPanel(page);
    await page.locator("body").press("ControlOrMeta+Shift+S");
    await expect(rightPanel(page)).toHaveCount(0);
    await page.locator("body").press("ControlOrMeta+Shift+S");
    await expectSelected(page, "Session");
    expectQuiet(watched);
  });
});

test.describe(
  "a Project page's ?panel= on a cold load",
  {
    tag: "@flow:session-panes",
  },
  () => {
    test("All Sessions reopens Home at the same address", async ({ page }) => {
      const url = await projectUrl("load", "?panel=home");
      await openIn(page, url);
      await expectSelected(page, "Home");
      await rightPanel(page)
        .getByRole("button", { name: "Hide right panel" })
        .click();
      await expect(rightPanel(page)).toBeHidden();
      await openRail(page);
      await sidebar(page)
        .getByRole("treeitem", { name: /^All \d+ Sessions$/u })
        .click();
      await expectSelected(page, "Home");
      await expect(page).toHaveURL(url);
    });

    test("a moved GitHub tab follows the address and either dock can change it", async ({
      page,
    }) => {
      await page.addInitScript(() => {
        localStorage.setItem(
          "maia.preview.dock",
          JSON.stringify({
            bottom: {
              active: "settings",
              collapsed: true,
              panes: ["github", "settings"],
            },
            right: {
              active: "home",
              collapsed: false,
              panes: ["home", "automation"],
            },
          }),
        );
      });
      await openIn(page, await projectUrl("web", "?panel=github"));
      await expectSelected(page, "GitHub");
      await tab(page, "Settings").click();
      await expect(page).toHaveURL(/\?panel=settings$/u);
      if ((page.viewportSize()?.width ?? 0) < 1100) {
        await page.getByRole("button", { name: "Hide bottom panel" }).click();
        await expect(
          page.getByRole("region", { name: "Bottom panel" }),
        ).toBeHidden();
        await expect(page).toHaveURL(/\?panel=settings$/u);
        await showPanel(page);
      }
      await tab(page, "Home").click();
      await expect(page).toHaveURL(await projectUrl("web"));
    });

    (["settings", "automation", "github"] as const).forEach((view) => {
      test(`shows ${view} over a stored layout on Home and keeps the address`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await page.addInitScript(() => {
          // Sample the tab visible before a paint, ignoring the loading skeleton.
          const firstTab = () => {
            const selected = document.querySelector(
              '[data-dock-strip="right"] [aria-selected="true"]',
            );
            if (selected instanceof HTMLElement && selected.checkVisibility())
              document.documentElement.dataset.firstPanelTab = selected.id;
            else requestAnimationFrame(firstTab);
          };
          requestAnimationFrame(firstTab);
          localStorage.setItem(
            "maia.preview.dock",
            JSON.stringify({
              bottom: { collapsed: true, panes: [] },
              right: {
                active: "home",
                collapsed: false,
                panes: ["home", "automation", "github", "settings"],
              },
            }),
          );
        });
        await openIn(page, await projectUrl("web", `?panel=${view}`));
        // The dock stores the tab the address named once it read its layout.
        await expect.poll(() => storedProjectTab(page)).toBe(view);
        const label = {
          automation: "Automation",
          github: "GitHub",
          settings: "Settings",
        }[view];
        await expect(rightPanel(page)).toBeVisible();
        await expectSelected(page, label);
        await expect(page.locator("html")).toHaveAttribute(
          "data-first-panel-tab",
          `dock-tab-${view}`,
        );
        await expect(page).toHaveURL(new RegExp(`\\?panel=${view}$`, "u"));
        expectQuiet(watched);
      });
    });
  },
);

test.describe(
  "the panel commands from a Session",
  {
    tag: "@flow:session-panes",
  },
  () => {
    (
      [
        ["/sessions", "Home", "home"],
        ["/settings", "Settings", "settings"],
      ] as const
    ).forEach(([command, label, panel]) => {
      test(`${command} opens the Project's page on ${label}`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await sessionUrl());
        await composer(page).fill(command);
        await composer(page).press("Enter");
        await expect(page).toHaveURL(new RegExp(`\\?panel=${panel}$`, "u"));
        await expect(rightPanel(page)).toBeVisible();
        await expectSelected(page, label);
        expectQuiet(watched);
      });
    });
  },
);

/** A real draft: four lines, past 200 characters. */
const LONG_DRAFT = [
  "Check the Session panel with a long draft in the message box:",
  "the rail lists this Project's Sessions and marks the open one,",
  "the panel opens on the Session tab, and nothing scrolls sideways",
  "at this width, in this theme, with this text still in the box.",
].join("\n");

/** The rail's Sessions and the Session panel beside a long draft, with a screenshot of each. */
const showsPanelAndRail = async (page: Page, theme: Theme, label: string) => {
  const watched = watchPage(page);
  await openIn(page, await sessionUrl(), { theme });
  await composer(page).fill(LONG_DRAFT);
  await expect(composer(page)).toHaveValue(LONG_DRAFT);
  await openRail(page);
  await expect(railSession(page, await workId())).toBeVisible();
  await expectLayoutHolds(page);
  await shotOf(page, `${label}rail-sessions`, theme);
  if (isMobile(page)) await page.keyboard.press("Escape");
  await showPanel(page);
  await expectSelected(page, "Session");
  await expectLayoutHolds(page);
  await shotOf(page, `${label}session-panel`, theme);
  expectQuiet(watched);
};

THEMES.forEach((theme) => {
  test(
    `the Session panel and the rail's Sessions in the ${theme} theme`,
    { tag: "@flow:session-panes" },
    async ({ page }) => {
      await showsPanelAndRail(page, theme, "");
    },
  );
});

test.describe(
  "a split pane about 600 px wide",
  { tag: "@flow:session-panes" },
  () => {
    test.use({ viewport: { height: 900, width: 600 } });
    THEMES.forEach((theme) => {
      test(`shows the Session panel and the rail's Sessions in the ${theme} theme`, async ({
        page,
      }) => {
        test.skip(
          test.info().project.name !== "desktop",
          "One window project covers the split width.",
        );
        await showsPanelAndRail(page, theme, "split-");
      });
    });
  },
);
