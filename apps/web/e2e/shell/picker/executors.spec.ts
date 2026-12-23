import { expect, type Page, test } from "@playwright/test";

import {
  expectNoHorizontalOverflow,
  expectNoSeriousViolations,
  expectQuiet,
  openIn,
  projectUrl,
  shotOf,
  THEMES,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

import { optionIn, pickerOf } from "./picker.ts";

/**
 * The coding CLIs as the seeded test Node reports them: the onboarding
 * Executors step and Settings, CLIs and accounts. Each status shows as a
 * dot and words; the screenshots are the evidence a reviewer compares.
 */
const PAGES = [
  {
    name: "onboarding-executors",
    open: async (page: Page) => {
      await expect(
        page.getByRole("heading", {
          exact: true,
          level: 1,
          name: "Set up Maia",
        }),
      ).toBeVisible();
      await page
        .getByRole("navigation", { name: "Setup steps" })
        .getByRole("button", { name: /^Connect executors/u })
        .click();
      await expect(
        page.getByRole("heading", {
          exact: true,
          level: 2,
          name: "Connect executors",
        }),
      ).toBeVisible();
      await expect(
        page.getByText("Coding CLIs", { exact: true }),
      ).toBeVisible();
      // `connection.detect` has answered: the rows replaced their skeletons.
      await expect(page.getByText("Loading", { exact: true })).toHaveCount(0, {
        timeout: 20_000,
      });
      // The test Node has no Claude Code on its PATH and an approved stand-in Codex with an account.
      const rows = page.getByRole("region", { name: /Connect executors/u });
      await expect(
        rows.locator('[data-tone="broken"]', { hasText: "Not installed" }),
      ).toBeVisible();
      await expect(
        rows.locator('[data-tone="ok"]', { hasText: "Ready" }),
      ).toBeVisible();
      await expect(
        rows.locator('[data-tone="off"]', { hasText: "Not found" }),
      ).toHaveCount(4);
    },
    path: "/onboarding",
    title: "Onboarding, Connect executors",
  },
  {
    name: "settings-clis",
    open: async (page: Page) => {
      await expect(
        page.getByRole("heading", {
          exact: true,
          level: 1,
          name: "CLIs and accounts",
        }),
      ).toBeVisible();
      // `connection.detect` with upkeep: Claude Code is missing, the stand-in Codex is ready.
      const clis = page.getByRole("region", { name: /Coding CLIs/u });
      await expect(
        clis.locator('[data-tone="broken"]', { hasText: "Not installed" }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(
        clis.locator('[data-tone="ok"]', { hasText: "Ready" }),
      ).toBeVisible();
    },
    path: "/settings/clis",
    title: "Settings, CLIs and accounts",
  },
] as const;

/** The setup steps in order, as their buttons and headings name them. */
const STEPS = ["Connect executors", "Import", "Projects", "Machines", "Done"];

test.describe("Onboarding", { tag: "@flow:onboarding" }, () => {
  test("walks every setup step from its step list", async ({ page }) => {
    const watched = watchPage(page);
    await openIn(page, await urlOf("/onboarding"));
    const steps = page.getByRole("navigation", { name: "Setup steps" });
    await STEPS.reduce(async (before, step) => {
      await before;
      await steps
        .getByRole("button", { name: new RegExp(`^${step}`, "u") })
        .click();
      await expect(
        page
          .locator("#onboarding-step")
          .getByRole("heading", { exact: true, level: 2, name: step }),
      ).toBeVisible();
    }, Promise.resolve());
    expectQuiet(watched);
  });
});

test.describe(
  "Coding CLIs show their status",
  { tag: "@flow:onboarding" },
  () => {
    PAGES.map(({ name, open, path, title }) =>
      THEMES.map((theme) => {
        test(`${title} in the ${theme} theme`, async ({ page }) => {
          const watched = watchPage(page);
          await openIn(page, await urlOf(path), { theme });
          await open(page);
          await expect(page.getByTestId("centre-skeleton")).toHaveCount(0, {
            timeout: 20_000,
          });
          await expectNoHorizontalOverflow(page);
          await expectNoSeriousViolations(page);
          await shotOf(page, name, theme);
          expectQuiet(watched);
        });
      }),
    );
  },
);

test.describe(
  "the start picker shows each executor's status",
  { tag: "@flow:session-picker" },
  () => {
    test("the stand-in Codex, the one executor the test Node registers, is green and ready", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", "/s/new"));
      await pickerOf(page).click();
      // The harness rail marks each harness with its status dot and names the status in its title.
      const codex = optionIn(page, "Harness", /^Codex/u).first();
      await expect(codex.locator('[data-tone="ok"]')).toBeVisible({
        timeout: 20_000,
      });
      await expect(codex).toHaveAttribute("title", /Ready/u);
      await expectNoHorizontalOverflow(page);
      await shotOf(page, "start-picker-executors", "light");
      expectQuiet(watched);
    });
  },
);
