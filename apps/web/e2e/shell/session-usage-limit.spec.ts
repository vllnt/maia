import { expect, test } from "@playwright/test";

import { stopSession } from "../node.ts";

import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "./shell.ts";

test(
  "snoozes a limited Session and resumes it at reset",
  {
    tag: "@flow:session-usage-limit",
  },
  async ({ page }) => {
    const guards = watchPage(page);
    const words = ownWords("Limit: continue");
    let sessionId: string | undefined;
    try {
      await openIn(page, await projectUrl("web", "/s/new"));
      await composer(page).fill(words);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
      sessionId = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
      const banner = page.getByRole("group", { name: "Usage limit" });
      await expect(banner.getByText("Usage limit reached")).toBeVisible();
      const time = banner.locator("time");
      await expect(time).toHaveText(/^Resets \d{2}:\d{2}$/u);
      const expectedTime = await time.evaluate((element: HTMLTimeElement) =>
        new Intl.DateTimeFormat(undefined, {
          hour: "2-digit",
          hourCycle: "h23",
          minute: "2-digit",
        }).format(new Date(element.dateTime)),
      );
      await expect(time).toHaveText(`Resets ${expectedTime}`);
      const bounds = await banner.boundingBox();
      const viewport = page.viewportSize();
      if (bounds === null || viewport === null)
        throw new Error("Usage limit banner has no viewport bounds.");
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
      const resume = banner.getByRole("button", { name: "Resume at reset" });
      const snooze = banner.getByRole("button", { name: "Snooze until reset" });
      await expect(resume).toHaveAttribute("aria-pressed", "true");
      await snooze.click();
      await expect(snooze).toHaveAttribute("aria-pressed", "true");
      await resume.click();
      await expect(resume).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.getByRole("article", { name: "Reply" }).filter({ hasText: words }),
      ).toHaveCount(1, { timeout: 45_000 });
      await expect(banner).toHaveCount(0);
      expectQuiet(guards);
    } finally {
      if (sessionId !== undefined) {
        const stack = await stackOf();
        await stopSession(stack.node.root, sessionId);
      }
    }
  },
);
