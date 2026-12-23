import { expect, test } from "@playwright/test";

import { runCli, stopSession } from "../../stack/node.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

const snoozeFromCli = async (sessionId: string) => {
  const { node } = await stackOf();
  const started = performance.now();
  const show = await runCli(node, ["--json", "session", "show", sessionId]);
  expect(show.code).toBe(0);
  const { session } = JSON.parse(show.stdout).result.result;
  expect(session.usageLimit).toMatchObject({
    replayable: true,
    snoozed: false,
  });
  const shown = performance.now();
  const snooze = await runCli(node, [
    "--json",
    "session",
    "usage-limit",
    "set",
    sessionId,
    "snooze",
    "--expected-revision",
    session.revision,
  ]);
  await test.info().attach("usage-limit-cli", {
    body: JSON.stringify({
      show: {
        bytes: Buffer.byteLength(show.stdout),
        milliseconds: shown - started,
      },
      snooze: {
        bytes: Buffer.byteLength(snooze.stdout),
        milliseconds: performance.now() - shown,
      },
    }),
    contentType: "application/json",
  });
  expect(snooze.code).toBe(0);
  expect(
    JSON.parse(snooze.stdout).result.result.session.usageLimit.snoozed,
  ).toBe(true);
};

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
      if (sessionId === undefined) throw new Error("Session URL has no ID.");
      const banner = page.getByRole("group", { name: "Usage limit" });
      await expect(banner.getByText("Usage limit reached")).toBeVisible();
      await expect(
        page.getByRole("button", { exact: true, name: "Usage limit reached" }),
      ).toBeDisabled();
      await page.screenshot({
        path: test.info().outputPath("composer-action-limited.png"),
      });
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
      await snoozeFromCli(sessionId);
      await expect(snooze).toHaveAttribute("aria-pressed", "true");
      await resume.click();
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
