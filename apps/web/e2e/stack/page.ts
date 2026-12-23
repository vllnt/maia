import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

import { type ProjectKey, PROJECTS } from "../flows/fixture.ts";

import { freshLink, type Stack } from "./stack.ts";

/**
 * Where the screenshots of a run land. Set `WEB_SHOTS_DIR` to keep them
 * outside the repository. Git ignores the default folder.
 */
export const SHOTS =
  process.env.WEB_SHOTS_DIR ??
  join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    "..",
    ".artifacts",
    "web",
  );

/** Collects the console errors and uncaught exceptions the page raises. */
export const collectErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error")
      errors.push(`${message.text()} (${message.location().url})`);
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

export const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

export const sidebarOf = (page: Page) =>
  page.getByRole("complementary", { name: "Sidebar" });

export const paneOf = (page: Page) =>
  page.getByRole("complementary", { name: "Right pane" });

export const menuButton = (page: Page) =>
  page.getByRole("button", { name: "Menu" });

export const paneToggle = (page: Page) =>
  page.getByRole("button", { name: "Right pane" });

/** The top bar's title: `Web fixture`, or `#web-fixture › Title`. */
export const crumbsOf = (page: Page) =>
  page.getByRole("banner").getByRole("navigation", { name: "Breadcrumb" });

/** The size of an element on the page, in pixels. */
export const sizeOf = async (target: Locator) => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("The element is not on the page.");
  return { height: box.height, width: box.width };
};

/** The Menu button exists below the desktop breakpoint, where the sidebar starts shut. */
export const isNarrow = (page: Page) => menuButton(page).isVisible();

/** Signs in with a printed code on the Sessions page and waits for its top bar. */
export const signIn = async (page: Page, stack: Stack) => {
  const code = new URL(await freshLink(stack)).hash.replace("#code=", "");
  await page.goto(`${stack.front.origin}/sessions#code=${code}`);
  await expect(crumbsOf(page)).toBeVisible();
};

/** On a narrow screen the sidebar stays shut until the Menu button opens it. */
export const openSidebar = async (page: Page) => {
  if ((await isNarrow(page)) && !(await sidebarOf(page).isVisible())) {
    await menuButton(page).click();
    await expect(sidebarOf(page)).toBeVisible();
  }
};

/** The Menu button, which stays above the open sidebar, shuts it again. */
export const closeSidebar = async (page: Page) => {
  if ((await isNarrow(page)) && (await sidebarOf(page).isVisible())) {
    await menuButton(page).click();
    await expect(sidebarOf(page)).toBeHidden();
  }
};

/** Opens or shuts the right pane with the top bar's toggle, and waits for it to say so. */
export const setPane = async (page: Page, open: boolean) => {
  const expanded =
    (await paneToggle(page).getAttribute("aria-expanded")) === "true";
  if (expanded !== open) await paneToggle(page).click();
  await expect(paneToggle(page)).toHaveAttribute("aria-expanded", String(open));
  await (open
    ? expect(paneOf(page)).toBeVisible()
    : expect(paneOf(page)).toBeHidden());
};

/** Opens a Project from the sidebar: its row opens its major Session. */
export const openProject = async (page: Page, project: ProjectKey) => {
  await openSidebar(page);
  await sidebarOf(page)
    .getByRole("link", { exact: true, name: PROJECTS[project].slug })
    .click();
  await expect(crumbsOf(page)).toContainText(PROJECTS[project].name);
};

/**
 * The right pane is open beside the page on a wide screen and a sheet over it
 * on a narrow one. A press on the tab that already shows counts as a choice
 * and ends the default tab, so a press goes to Threads when Details shows.
 */
export const showThreads = async (page: Page) => {
  await setPane(page, true);
  const tab = paneOf(page).getByRole("tab", { name: "Threads" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
};

/**
 * Switches the theme from the sidebar. On a narrow screen the right pane
 * covers the page, so it shuts first and opens again after. A page with no
 * right pane (Updates) has no toggle and nothing to shut.
 */
export const chooseTheme = async (page: Page, name: "Dark" | "Light") => {
  const narrow = await isNarrow(page);
  const reopen =
    narrow &&
    (await paneToggle(page).count()) > 0 &&
    (await paneToggle(page).getAttribute("aria-expanded")) === "true";
  if (reopen) await setPane(page, false);
  await openSidebar(page);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.getByRole("menuitem", { name }).click();
  await expect(page.locator("html")).toHaveClass(
    name === "Dark" ? /dark/u : /light/u,
  );
  // The toggle's menu closes when the pointer leaves it, not on a choice.
  await page.mouse.move(700, 400);
  await expect(page.getByRole("menu")).toBeHidden();
  await closeSidebar(page);
  if (reopen) await setPane(page, true);
};

/** The page as it stands has no accessibility violation, dark and then light. The page starts dark. */
export const expectAccessibleInBothThemes = async (page: Page) => {
  await expectNoViolations(page);
  await chooseTheme(page, "Light");
  await expectNoViolations(page);
};

export const shot = async (page: Page, name: string) => {
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
