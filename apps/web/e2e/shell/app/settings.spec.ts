import { expect, test } from "@playwright/test";

import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  openIn,
  openRail,
  seededOf,
  sidebar,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

/** Every Settings section (`settings/catalog.ts`), by id and heading. */
const SECTIONS = [
  ["account", "Account"],
  ["appearance", "Appearance"],
  ["shortcuts", "Keyboard shortcuts"],
  ["notifications", "Notifications"],
  ["workspace", "Workspace"],
  ["usage", "Usage"],
  ["skills", "Skills"],
  ["instructions", "Instructions"],
  ["secrets", "Secrets"],
  ["source-control", "Source control & issues"],
  ["clis", "CLIs and accounts"],
  ["machines", "Machines"],
  ["node", "Node"],
] as const;

/**
 * Old section addresses and the section each leads to now (`MOVED` in
 * `settings/catalog.ts`), one per new home; Agents, Tasks and Routines lead
 * to the Workspace's own screens.
 */
const MOVED = [
  ["sign-in", "account"],
  ["members", "workspace"],
  ["rules", "instructions"],
  ["providers", "clis"],
  ["webhooks", "node"],
  ["integrations", "source-control"],
  ["inbox", "notifications"],
] as const;

const settings = async (section = "") =>
  urlOf(`/settings${section === "" ? "" : `/${section}`}`);

test.describe(
  "Settings on the seeded Node",
  { tag: "@flow:settings-sections" },
  () => {
    SECTIONS.map(([id, title]) => {
      test(`${title} renders its heading, nothing overflows, nothing fails`, async ({
        page,
      }) => {
        const watched = watchPage(page);
        await openIn(page, await settings(id));
        await expect(
          page.getByRole("heading", { exact: true, level: 1, name: title }),
        ).toBeVisible();
        // The seeded Node serves every section; a part it lacks is a row that says so.
        await expect(page.getByTestId("not-offered")).toHaveCount(0);
        await expectLayoutHolds(page);
        expectQuiet(watched);
      });
    });

    test(
      "an old section's address leads to the section that took it over, and the Workspace section keeps the parts the Node lacks",
      { tag: "@flow:settings-sections" },
      async ({ page }) => {
        const watched = watchPage(page);
        await MOVED.reduce(async (before, [old, now]) => {
          await before;
          await openIn(page, await settings(old));
          await expect(page).toHaveURL(await settings(now));
        }, Promise.resolve());
        // Notifications, the last stop, leads on to the Workspace's own Inbox.
        await expect(page.locator('main a[href$="/inbox"]')).toBeVisible();
        await openIn(page, await settings("workspace"));
        await expect(
          page.getByText("Members and invites", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("Sign-in policy", { exact: true }),
        ).toBeVisible();
        expectQuiet(watched);
      },
    );

    test("the sections list links every section", async ({ page }) => {
      await openIn(page, await settings("account"));
      const nav = page.getByRole("navigation", { name: "Settings sections" });
      // From 768 px the sidebar lists the sections and the section takes the
      // whole centre; on a phone a section page links back to the list of all
      // sections, iOS Settings style.
      if (isMobile(page)) {
        await page.getByRole("link", { name: "All settings" }).click();
        await expect(page).toHaveURL(await settings());
      } else {
        await expect(
          sidebar(page).getByRole("navigation"),
        ).toHaveAccessibleName("Settings sections");
        await expect(
          nav.getByRole("link", { exact: true, name: "Account" }),
        ).toHaveAttribute("aria-current", "page");
      }
      await expect(nav.getByRole("link")).toHaveText(
        SECTIONS.map(([, title]) => new RegExp(title, "u")),
      );
      await nav.getByRole("link", { exact: true, name: "Machines" }).click();
      await expect(page).toHaveURL(await settings("machines"));
    });

    test("in Settings the sidebar lists the sections and leads back to the app", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { containers } = await seededOf();
      const goals = await urlOf(`/w/${containers.team}/tasks`);
      await openIn(page, goals);
      await openRail(page);
      await sidebar(page)
        .getByRole("link", { exact: true, name: "Settings" })
        .last()
        .click();
      await expect(page).toHaveURL(await settings());
      await openRail(page);
      const rail = sidebar(page);
      // The Workspace rail gives way to the Settings sections in the same sidebar.
      await expect(
        rail.getByRole("navigation", { name: "Workspace" }),
      ).toHaveCount(0);
      await expect(
        rail.getByRole("navigation", { name: "Settings sections" }),
      ).toBeVisible();
      // The filter narrows the list; a word no section has says so.
      const filter = rail.getByRole("searchbox", { name: "Filter settings" });
      await filter.fill("machin");
      await expect(
        rail
          .getByRole("navigation", { name: "Settings sections" })
          .getByRole("link"),
      ).toHaveText([/Machines/u]);
      await filter.fill("zzzz-no-such");
      await expect(rail.getByRole("status")).toHaveText(/No setting matches/u);
      await filter.fill("");
      await expectNoHorizontalOverflow(page);
      // Back to app returns to the Workspace page the person left for Settings.
      await rail.getByRole("link", { name: "Back to app" }).click();
      await expect(page).toHaveURL(goals);
      await openRail(page);
      await expect(
        sidebar(page).getByRole("navigation", { name: "Workspace" }),
      ).toBeVisible();
      expectQuiet(watched);
    });

    test("Esc in Settings goes back to the app", async ({ page }) => {
      test.skip(isMobile(page), "A phone has no Esc key to press.");
      const { containers } = await seededOf();
      const goals = await urlOf(`/w/${containers.team}/tasks`);
      await openIn(page, goals);
      await sidebar(page)
        .getByRole("link", { exact: true, name: "Settings" })
        .last()
        .click();
      await expect(page).toHaveURL(await settings());
      // Esc in the filter field stays in Settings; on the page it leaves.
      const filter = sidebar(page).getByRole("searchbox", {
        name: "Filter settings",
      });
      await filter.fill("node");
      await filter.press("Escape");
      await expect(filter).toHaveValue("");
      await expect(page).toHaveURL(await settings());
      await filter.blur();
      await page.keyboard.press("Escape");
      await expect(page).toHaveURL(goals);
    });

    test("Keep me signed in on this device toggles", async ({ page }) => {
      await openIn(page, await settings("account"));
      const remember = page.getByRole("switch", {
        name: "Keep me signed in on this device",
      });
      const before = await remember.getAttribute("aria-checked");
      await remember.click();
      await expect(remember).not.toHaveAttribute("aria-checked", before ?? "");
      await remember.click();
      await expect(remember).toHaveAttribute("aria-checked", before ?? "");
    });

    test("Account names the CLI line for a browser and lists the paired devices", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await settings("account"));
      // The seeded Node offers a browser no passkeys and no list of signed-in
      // browsers, so the section names the line that signs a browser in.
      await expect(
        page.getByRole("note").filter({ hasText: "maia panel open" }),
      ).toBeVisible();
      await expect(
        page.getByText("Signed-in browsers", { exact: true }),
      ).toHaveCount(0);
      const devices = page.getByRole("region", { name: "Paired devices" });
      await expect(devices.getByRole("listitem").first()).toContainText(
        "Operator",
      );
      expectQuiet(watched);
    });

    test(
      "an unknown section says so inside the shell",
      { tag: "@flow:not-found" },
      async ({ page }) => {
        await openIn(page, await settings("no-such-section"));
        await expect(page.getByText("There is no such section")).toBeVisible();
        await expect(page.getByRole("banner")).toBeVisible();
      },
    );
  },
);
