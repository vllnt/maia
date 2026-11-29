import { expect, type Page, test } from "@playwright/test";

import { FIXTURES, PROJECTS } from "../fixture.ts";
import { idOf } from "../seed.ts";
import { expectLayoutHolds } from "../shell/layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  projectRow,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  urlOf,
  watchPage,
  whenHydrated,
} from "../shell/shell.ts";

/**
 * The static export as a shell hosts it: one HTML file per page, the shell
 * served for every `/preview` path the export has no file for, no Next
 * server. A person signs in through the test Node, opens a Workspace, a
 * Project and a Session, goes back, and reloads a deep link.
 */
const MAIN = FIXTURES.find(({ key }) => key === "main")?.title ?? "main";

/** A screen's title, after the unread count the attention views put first, as "(2) ". */
const titled = (name: string) =>
  new RegExp(`^(?:\\(\\d+\\) )?${name} · Maia$`, "u");

/**
 * Loads `address` afresh, a path the export has no file for, so the host
 * answers with the root page: the Web Project's Workspace, which is not the
 * one `/preview` opens first.
 */
const openByAddress = async (page: Page, address: string) => {
  await page.goto(address);
  await whenHydrated(page);
  await expect(page).toHaveURL(address);
};

const sessionRow = (page: Page) =>
  rightPanel(page)
    .getByRole("region", { name: "Sessions" })
    .getByRole("link", { name: new RegExp(MAIN, "u") });

const sessionHeading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: MAIN });

test.describe("the static export, served as a shell serves it", () => {
  test(
    "opens a Workspace, a Project and a Session, back and reload included",
    {
      tag: "@flow:frame",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await urlOf());
      await expect(page).toHaveURL(/\/preview\/w\/[^/]+$/u);
      await expect(page).toHaveTitle(titled("Workspace"));
      await expectLayoutHolds(page);

      await openByAddress(page, await inProject("web"));
      await expect(page).toHaveTitle(titled("Workspace"));

      await projectRow(page, PROJECTS.web.name).click();
      await expect(page).toHaveURL(await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await expect(composer(page)).toBeVisible();

      await showPanel(page);
      await sessionRow(page).click();
      const session = await projectUrl(
        "web",
        `/s/${idOf(await seededOf(), "main")}`,
      );
      await expect(page).toHaveURL(session);
      await expect(sessionHeading(page)).toBeVisible();
      await expect(
        page.getByRole("log", { name: "Conversation" }),
      ).toBeVisible();
      await expect(page).toHaveTitle(titled("Session"));

      await page.goBack();
      await expect(page).toHaveURL(await projectUrl("web"));
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      await page.goForward();
      await expect(sessionHeading(page)).toBeVisible();

      await page.reload();
      await whenHydrated(page);
      await expect(page).toHaveURL(session);
      await expect(sessionHeading(page)).toBeVisible();
      await expectLayoutHolds(page);
      expectQuiet(watched);
    },
  );

  test(
    "a Project's Routines address keeps its #routines through the move to the Project's Home",
    {
      tag: "@flow:routines",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/routines"));
      await expect(page).toHaveURL(`${await projectUrl("web")}#routines`);
      await expect(
        page.getByRole("heading", { level: 1, name: PROJECTS.web.name }),
      ).toBeVisible();
      expectQuiet(watched);
    },
  );

  test(
    "/ opens the shell, and an unknown section says so inside it",
    {
      tag: "@flow:not-found",
    },
    async ({ page }) => {
      const watched = watchPage(page);
      const shell = await urlOf();
      await openIn(page, shell.replace(/\/preview$/u, "/"));
      await expect(page).toHaveURL(/\/preview\/w\/[^/]+$/u);
      await page.goto(await urlOf("/settings/no-such-section"));
      await whenHydrated(page);
      await expect(page.getByText("There is no such section")).toBeVisible();
      await expect(page.getByRole("banner")).toBeVisible();
      await expect(page).toHaveTitle(titled("Settings"));
      expectQuiet(watched);
    },
  );
});
