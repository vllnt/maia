import { randomUUID } from "node:crypto";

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
 * A must-read text (MUSTREAD-1) on the seeded Node: a Session posts it
 * through its `inbox_post` worker tool, as a model would. The stand-in
 * Codex (`codex-driver.ts`) calls the tool for a turn that starts with
 * `Call:`. The Inbox lists the item by its title, its detail renders the
 * Markdown, raw HTML stays text, and Mark read removes it.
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

const MARKDOWN = [
  "# Release draft",
  "",
  "- Ship the inbox",
  "- Tag the release",
  "",
  "<b>kept as text</b>",
].join("\n");

test.describe("a must-read text", { tag: "@flow:inbox" }, () => {
  test("a Session posts it, the Inbox shows it until Mark read", async ({
    page,
  }) => {
    const title = ownWords("Read the release draft");
    const input = { commandId: randomUUID(), markdown: MARKDOWN, title };
    await startSession(page, `Call: inbox_post ${JSON.stringify(input)}`);
    await expect(
      page
        .getByRole("log", { name: "Conversation" })
        .getByRole("article", { name: "Reply" })
        .last(),
    ).toContainText("Called inbox_post: {", { timeout: 60_000 });

    const watched = watchPage(page);
    await openIn(page, await inProject("web", "/inbox"));
    const row = page
      .getByRole("region", { name: "Inbox" })
      .locator("[data-inbox-row]")
      .filter({ hasText: title });
    await expect(row).toHaveCount(1, { timeout: 15_000 });
    await row.click();

    const text = page.getByRole("region", { name: "The text to read" });
    await expect(
      text.getByRole("heading", { name: "Release draft" }),
    ).toBeVisible();
    await expect(text.getByRole("listitem")).toHaveText([
      "Ship the inbox",
      "Tag the release",
    ]);
    await expect(text).toContainText("<b>kept as text</b>");
    await expect(text.locator("b")).toHaveCount(0);

    await page.getByRole("button", { name: "Mark read" }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
    expectQuiet(watched);
  });
});
