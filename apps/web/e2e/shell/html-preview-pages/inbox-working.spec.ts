import { expect, type Page, test } from "@playwright/test";

import { stopSession } from "../../stack/node.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * The Inbox's Working section on the seeded Node: a Session whose turn runs
 * shows under the queue, apart from it, and one press opens it. A turn that
 * starts with `Wait:` runs for 20 seconds on the stand-in Codex
 * (`codex-driver.ts`).
 */

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** Starts a Session in the Web Project with `words` and returns its id. */
const startSession = async (page: Page, words: string) => {
  await openIn(page, await projectUrl("web", "/s/new"));
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  started.push(id);
  return id;
};

test.describe("the Inbox's Working section", { tag: "@flow:inbox" }, () => {
  test("a running Session shows apart from the queue, and opens in one press", async ({
    page,
  }) => {
    const id = await startSession(page, ownWords("Wait: sort the shelf"));
    const watched = watchPage(page);
    await openIn(page, await inProject("web", "/inbox"));
    const working = page.getByRole("region", { name: "Working" });
    const link = working.locator(`a[href$="/s/${id}"]`);
    await expect(link).toBeVisible({ timeout: 15_000 });
    // The row's first line is the Session's title.
    const title = await link.locator(".truncate").first().textContent();
    if (title === null || title === "")
      throw new Error("The row names no title.");
    // It waits on no one: the queue does not list it.
    await expect(
      page.getByRole("list", { name: "All items" }).getByText(title),
    ).toHaveCount(0);
    // The other tabs filter the queue alone.
    await page.getByRole("button", { name: /^Mentions/u }).click();
    await expect(working).toHaveCount(0);
    await page.getByRole("button", { name: /^All/u }).click();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}$`, "u"));
    expectQuiet(watched);
  });
});
