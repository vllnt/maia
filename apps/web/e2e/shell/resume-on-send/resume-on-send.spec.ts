import { expect, type Page, test } from "@playwright/test";

import { stopSession } from "../../stack/node.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * A message to a stopped Session (AUTO-RESUME). The Node resumes the
 * Session in the same `turn.send`, on the stand-in harness's own thread
 * (`thread/resume`, `codex-driver.ts`), and runs the message: the page
 * shows "Resuming…" under it, never "Not sent", and the composer stays
 * clear until the reply ("Heard: <words>") comes.
 */

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const replyTo = (page: Page, words: string) =>
  conversation(page)
    .getByRole("article", { name: "Reply" })
    .filter({ hasText: words });

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** Records each status line the page shows, so a short-lived one still counts. */
const recordStatuses = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    Reflect.set(window, "__statuses", seen);
    new MutationObserver(() => {
      const shown = [...document.querySelectorAll('[role="status"]')].map(
        (node) => node.textContent,
      );
      seen.push(...shown.filter((text) => !seen.includes(text)));
    }).observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  });

const statusesOf = (page: Page) =>
  page.evaluate(() => {
    const seen: unknown = Reflect.get(window, "__statuses");
    return Array.isArray(seen) ? seen.map(String) : [];
  });

test.describe(
  "a message to a stopped Session",
  { tag: "@flow:session-resume-on-send" },
  () => {
    test("resumes the Session and runs the message, with no error", async ({
      page,
    }) => {
      const guards = watchPage(page);
      const first = ownWords("Resume first");
      await openIn(page, await projectUrl("web", "/s/new"));
      await composer(page).fill(first);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, {
        timeout: 30_000,
      });
      const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
      if (id === undefined) throw new Error("The page opened no Session.");
      started.push(id);
      await expect(replyTo(page, first)).toHaveCount(1, { timeout: 60_000 });

      const stack = await stackOf();
      await stopSession(stack.node.root, id);
      await expect(
        page.getByRole("button", { exact: true, name: "Resume" }),
      ).toBeEnabled({ timeout: 30_000 });

      const next = ownWords("Resume then");
      await recordStatuses(page);
      await composer(page).fill(next);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(replyTo(page, next)).toHaveCount(1, { timeout: 60_000 });
      expect(await statusesOf(page)).toContain("Resuming…");
      await expect(composer(page)).toHaveValue("");
      await expect(page.getByText("Not sent")).toHaveCount(0);
      await expect(page.getByText("Resuming…")).toHaveCount(0);
      expectQuiet(guards);
    });
  },
);
