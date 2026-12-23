import { expect, type Page, test } from "@playwright/test";

import { idOf } from "../seed/seed.ts";

import {
  composer,
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  seededOf,
  showPanel,
  watchPage,
} from "./layout/shell.ts";

const right = rightPanel;

const bottom = (page: Page) =>
  page.getByRole("region", { name: "Bottom panel" });

/**
 * The tool panes "+" opens (owner decision 17). Terminal and Logs start in
 * the bottom panel; "+" selects a pane where it already is and opens a
 * closed one in the panel whose "+" the person pressed.
 */
const TOOLS = [
  "Terminal",
  "Files",
  "Changes",
  "Pull request",
  "Checks",
  "Logs",
] as const;

/** The seeded Session "work", whose panes read its worktree. */
const workUrl = async () =>
  projectUrl("web", `/s/${idOf(await seededOf(), "work")}`);

test.describe("the dock on a Session of the Web Project", () => {
  TOOLS.map((tool) => {
    test(
      `"+" in the right panel shows ${tool}`,
      { tag: "@flow:session-panes" },
      async ({ page }) => {
        const watched = watchPage(page);
        await openIn(page, await workUrl());
        await showPanel(page);
        await right(page).getByRole("button", { name: "Open a pane" }).click();
        await page
          .getByRole("menuitem", { name: new RegExp(`^${tool}`, "u") })
          .click();
        // A tab's name carries its status: "Changes +16 −4", "Checks 2 failed".
        const name = new RegExp(`^${tool}( |$)`, "u");
        await expect(page.getByRole("tab", { name })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        // The Node serves a pane, or the pane says the Node does not offer it.
        await expect(page.getByRole("tabpanel", { name })).toBeVisible();
        expectQuiet(watched);
      },
    );
  });

  test(
    "Terminal moves from the bottom panel to the right panel and back",
    { tag: "@flow:session-terminal" },
    async ({ page }) => {
      test.skip(
        (page.viewportSize()?.width ?? 0) < 1100,
        "Below 1100 px the right panel is a drawer that covers the bottom panel.",
      );
      await openIn(page, await workUrl());
      const terminal = { exact: true, name: "Terminal" } as const;
      // The bottom panel starts shut; "+" shows Terminal where it lives.
      await right(page).getByRole("button", { name: "Open a pane" }).click();
      await page.getByRole("menuitem", { name: /^Terminal/u }).click();
      await expect(bottom(page).getByRole("tab", terminal)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await bottom(page)
        .getByRole("button", { name: "Terminal actions" })
        .click();
      await page.getByRole("menuitem", { name: "Move to right" }).click();
      await expect(right(page).getByRole("tab", terminal)).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(bottom(page).getByRole("tab", terminal)).toHaveCount(0);
      await right(page)
        .getByRole("button", { name: "Terminal actions" })
        .click();
      await page.getByRole("menuitem", { name: "Move to bottom" }).click();
      await expect(bottom(page).getByRole("tab", terminal)).toBeVisible();
      await expect(right(page).getByRole("tab", terminal)).toHaveCount(0);
    },
  );
});

/** A tab is the selected one: its name carries a status after its label. */
const expectSelected = async (page: Page, label: string) => {
  const tab = page.getByRole("tab", {
    name: new RegExp(`^${label}( |$)`, "u"),
  });
  await expect(tab).toHaveAttribute("aria-selected", "true");
};

test.describe("the tools' keys and the panel's shortcuts", () => {
  test(
    "a tool's key opens its pane outside a text field and types inside one",
    { tag: "@flow:session-panes" },
    async ({ page }) => {
      const watched = watchPage(page);
      await openIn(page, await workUrl());
      // In the message box the keys are letters.
      await composer(page).click();
      await page.keyboard.type("bf");
      await expect(composer(page)).toHaveValue(/bf$/u);
      await expect(page.getByRole("tab", { name: /^Browser/u })).toHaveCount(0);
      await composer(page).fill("");
      // Esc leaves the message box for the conversation, outside any text field.
      await page.keyboard.press("Escape");
      await page.keyboard.press("b");
      await expectSelected(page, "Browser");
      await page.keyboard.press("l");
      await expectSelected(page, "Linked pull requests");
      await page.keyboard.press("t");
      await expect(
        bottom(page).getByRole("tab", { exact: true, name: "Terminal" }),
      ).toHaveAttribute("aria-selected", "true");
      // A Project's page has no Session pane: the keys open none there.
      await openIn(page, await projectUrl("web"));
      await page.locator("body").press("b");
      await expect(page.getByRole("tab", { name: /^Browser/u })).toHaveCount(0);
      expectQuiet(watched);
    },
  );

  test(
    "Mod+\\ toggles the right panel and Mod+Shift+M maximizes it",
    { tag: "@flow:session-panes" },
    async ({ page }) => {
      test.skip(
        (page.viewportSize()?.width ?? 0) < 1100,
        "Below 1100 px the right panel is a drawer.",
      );
      const watched = watchPage(page);
      await openIn(page, await workUrl());
      await showPanel(page);
      await page.locator("body").press("ControlOrMeta+Backslash");
      await expect(right(page)).toHaveCount(0);
      await page.locator("body").press("ControlOrMeta+Backslash");
      await expect(right(page)).toBeVisible();
      await page.locator("body").press("ControlOrMeta+Shift+M");
      await expect(
        right(page).getByRole("button", { name: "Restore panel size" }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.locator("body").press("ControlOrMeta+Shift+M");
      await expect(
        right(page).getByRole("button", { name: "Maximize panel" }),
      ).toBeVisible();
      expectQuiet(watched);
    },
  );
});
