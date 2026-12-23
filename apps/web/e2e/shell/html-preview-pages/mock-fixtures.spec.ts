import { expect, type Page, test } from "@playwright/test";

import { replyTo } from "../../flows/fixture.ts";
import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  openIn,
  openRail,
  ownWords,
  projectUrl,
  seededOf,
  sidebar,
} from "../layout/shell.ts";

/**
 * A page's `?mock=` fixture on the shell specs' front
 * (`src/connection/fixtures`): `reader` lets the page read the Node and
 * refuses its writes, until a page loads without `?mock=`.
 */
const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const sessionUrl = async () =>
  projectUrl("web", `/s/${idOf(await seededOf(), "work")}`);

const send = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  return conversation(page)
    .getByRole("article", { name: "You" })
    .filter({ hasText: words });
};

test(
  "?mock=reader shows the Session and refuses a send, until a plain address drops it",
  { tag: "@flow:session-send" },
  async ({ context, page }) => {
    await openIn(page, `${await sessionUrl()}?mock=reader`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const laid = await context.cookies();
    expect(laid.find(({ name }) => name === "maia-fixture")?.value).toBe(
      "reader",
    );
    const refused = ownWords("Refused by the reader fixture");
    await expect(await send(page, refused)).toContainText("Not sent");
    await expect(composer(page)).toHaveValue(refused);
    await expectLayoutHolds(page);

    await page.goto(await sessionUrl());
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const cleared = await context.cookies();
    expect(cleared.filter(({ name }) => name === "maia-fixture")).toEqual([]);
    const words = ownWords("Sent once the fixture is gone");
    await send(page, words);
    await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
      timeout: 60_000,
    });
  },
);

[
  {
    fixture: "refused",
    words: "The Node does not let this session read this.",
  },
  {
    fixture: "offline",
    words: "The Node did not answer. Check that it is running.",
  },
].map(({ fixture, words }) => {
  test(
    `?mock=${fixture} says why the page is empty, in the page and the Machine health card, and names no Workspace`,
    { tag: "@flow:loading-and-errors" },
    async ({ page }) => {
      test.setTimeout(90_000);
      await openIn(page, `${await projectUrl("web")}?mock=${fixture}`);
      const failure = page.getByRole("alert").filter({ hasText: words });
      await expect(failure).toBeVisible({ timeout: 45_000 });
      await expect(failure.getByRole("button")).not.toHaveCount(0);
      await openRail(page);
      await expect(
        sidebar(page).getByRole("region", { name: "Machine health" }),
      ).toContainText(words, { timeout: 30_000 });
      await expect(
        page.getByText("Workspace", { exact: true }),
        "no Workspace the Node never named",
      ).toHaveCount(0);
      await expectLayoutHolds(page);
    },
  );
});
