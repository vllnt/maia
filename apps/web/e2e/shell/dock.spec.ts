import { expect, type Page, test } from "@playwright/test";

import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  watchPage,
} from "./shell.ts";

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

test.describe("the dock on the Web Project", () => {
  TOOLS.map((tool) => {
    test(
      `"+" in the right panel shows ${tool}`,
      { tag: "@flow:session-panes" },
      async ({ page }) => {
        const watched = watchPage(page);
        await openIn(page, await projectUrl("web"));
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
      await openIn(page, await projectUrl("web"));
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
