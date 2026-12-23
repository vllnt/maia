import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "./test-node/harness.js";
import { refuseMethod } from "./test-node/relay.js";
import { SEEDED } from "./test-node/seed/seed.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  ".artifacts",
  "app-2-2a",
);

/** What each screen shows: a seeded record, or the empty state of what the test Node lacks. */
const SCREENS = [
  { name: "Agents", shows: SEEDED.agent },
  { name: "Routines", shows: SEEDED.routine },
  { name: "Interactions", shows: "No Sessions in this Project yet." },
];

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

/** On a narrow page the navigation sits behind the Menu button. */
const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

const goTo = async (page: Page, name: string) => {
  await openNavigation(page);
  await page.getByRole("link", { name }).click();
  await expect(heading(page, name)).toBeVisible();
};

const screenshot = async (page: Page, name: string, project: string) => {
  await page.screenshot({
    fullPage: true,
    path: join(SHOTS, `${name}-${project}.png`),
  });
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

const open = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
};

test.describe("the local panel on a test Node", () => {
  test.beforeAll(async () => {
    run.harness = await startHarness();
  });

  test.afterAll(async () => {
    await run.harness?.stop();
  });

  test.beforeEach(async ({ page }) => {
    run.errors = await watchPage(page, harnessOf());
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("opens on the Agents screen with the Node named by its own profile and the seeded Agent listed", async ({
    page,
  }) => {
    const { profile } = await harnessOf().node.client.status({
      messageId: "panel_e2e_profile",
    });
    await open(page);
    await expect(page).toHaveTitle("Maia panel");
    await expect(heading(page, "Agents")).toBeVisible();
    await expect(page.getByRole("banner")).toContainText(profile);
    await expect(page.getByText(SEEDED.agent)).toBeVisible();
  });

  SCREENS.forEach(({ name, shows }) => {
    test(`shows ${name} by click with its record or its truthful empty state`, async ({
      page,
    }, testInfo) => {
      await open(page);
      await goTo(page, name);
      await expect(page.getByText(shows)).toBeVisible();
      await expect(page).toHaveURL(
        new RegExp(`screen=${name.toLowerCase()}`, "u"),
      );
      await expectNoViolations(page);
      await screenshot(page, name.toLowerCase(), testInfo.project.name);
    });
  });

  test("moves between the screens by keyboard", async ({ page }) => {
    await open(page);
    await openNavigation(page);
    await page.getByRole("link", { name: "Agents" }).focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Routines" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(heading(page, "Routines")).toBeVisible();
    await openNavigation(page);
    await page.getByRole("link", { name: "Routines" }).focus();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: "Interactions" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(heading(page, "Interactions")).toBeVisible();
  });

  test("goes back and forward through the screens", async ({ page }) => {
    await open(page);
    await goTo(page, "Routines");
    await goTo(page, "Interactions");
    await page.goBack();
    await expect(heading(page, "Routines")).toBeVisible();
    await page.goBack();
    await expect(heading(page, "Agents")).toBeVisible();
    await page.goForward();
    await expect(heading(page, "Routines")).toBeVisible();
  });

  test("names the request a Node without agents.list must serve", async ({
    page,
  }, testInfo) => {
    await refuseMethod(page, "agents.list", "unsupported_method");
    await open(page);
    await expect(page.getByText("Not on this Node yet")).toBeVisible();
    await expect(
      page.getByText(/agents\.list and agents\.show/u),
    ).toBeVisible();
    await expect(page.getByText(SEEDED.agent)).toHaveCount(0);
    await expectNoViolations(page);
    await screenshot(page, "unavailable", testInfo.project.name);
  });

  test("asks for a reload when the Node refuses the protocol version", async ({
    page,
  }, testInfo) => {
    await refuseMethod(page, "project.list", "protocol_incompatible");
    await open(page);
    await expect(heading(page, "Reload to update")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Reload now" }),
    ).toBeVisible();
    await expectNoViolations(page);
    await screenshot(page, "reload", testInfo.project.name);
  });
});
