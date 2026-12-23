import { expect, test } from "@playwright/test";

import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  projectUrl,
  watchPage,
} from "../layout/shell.ts";

test(
  "finds and highlights older history from the Session header",
  {
    tag: "@flow:session-transcript",
  },
  async ({ page }, info) => {
    test.skip(
      info.project.name.startsWith("tablet"),
      "Desktop and phone cover the shared search.",
    );
    const watched = watchPage(page);
    await openIn(page, await projectUrl("web", "/s/new"));
    await composer(page).fill("Fill: 260");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByText(/Heard: Fill: 260/u)).toBeInViewport({
      timeout: 60_000,
    });
    await expect(
      log.getByText("Item 1: here is what I found.", { exact: true }),
    ).toHaveCount(0);

    const opener = page.getByRole("button", { name: "Find in Session" });
    await expect(opener).toBeVisible();
    await (info.project.name === "desktop"
      ? page.keyboard.press("ControlOrMeta+f")
      : opener.tap());
    const bar = page.getByRole("search", { name: "Find in Session" });
    const input = bar.getByRole("searchbox");
    await expect(input).toBeFocused();
    await input.fill("here is WHAT I found.");
    const count = bar.getByRole("status");
    const active = log.locator("[data-find-current]");
    await expect(count).toHaveText("1 of 52");
    await expect(active).toContainText("Item 1: here is what I found.");
    await expect(
      active.getByText("Item 1: here is what I found.", { exact: true }),
    ).toBeInViewport();
    await expect
      .poll(() =>
        page.evaluate(() => CSS.highlights.get("maia-find-active")?.size),
      )
      .toBe(1);
    await expectLayoutHolds(page);
    await page.screenshot({ path: info.outputPath("find-in-session.png") });

    await input.press("Enter");
    await expect(count).toHaveText("2 of 52");
    await expect(active).toContainText("Item 2: here is what I found.");
    await input.press("Shift+Enter");
    await expect(count).toHaveText("1 of 52");
    await input.press("Shift+Enter");
    await expect(count).toHaveText("52 of 52");
    await expect(active).toContainText("Item 252: here is what I found.");
    await bar.getByRole("button", { name: "Next match" }).click();
    await expect(count).toHaveText("1 of 52");
    await input.press("Escape");
    await expect(bar).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(log.getByText(/Heard: Fill: 260/u)).toBeInViewport();
    expectQuiet(watched);
  },
);
