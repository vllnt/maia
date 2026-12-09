import { expect, type Page, test } from "@playwright/test";

import { replyTo } from "../fixture.ts";
import { idOf } from "../seed.ts";

import { expectLayoutHolds } from "./layout.ts";
import { composer, openIn, ownWords, projectUrl, seededOf } from "./shell.ts";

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
