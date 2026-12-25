import { expect, type Locator, type Page } from "@playwright/test";

import { stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  isMobile,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
} from "../layout/shell.ts";

export const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** The id of the Session the page shows, from its address. */
export const shownSession = (page: Page) => {
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  return id;
};

/** Sends `words` from the composer and waits for the stand-in's reply to them. */
export const sendAndHear = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    conversation(page).getByRole("article", { name: "Reply" }).last(),
  ).toContainText(words, { timeout: 60_000 });
};

/** Opens a Session with two exchanges, stops it so its slot frees, and returns it with both prompts. */
export const twoTurnSession = async (page: Page) => {
  const first = ownWords("Remember the word FALCON");
  const second = ownWords("Remember the word HERON");
  await openIn(page, await projectUrl("web", "/s/new"));
  await composer(page).fill(first);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  await expect(
    conversation(page).getByRole("article", { name: "Reply" }).last(),
  ).toContainText(first, { timeout: 60_000 });
  await sendAndHear(page, second);
  const source = shownSession(page);
  const stack = await stackOf();
  await stopSession(stack.node.root, source);
  return { first, second, source };
};

/**
 * Shows the actions of `message` as a person would: a hover where a pointer
 * hovers, a tap on a phone, whose row takes no room until then.
 */
export const reveal = async (page: Page, message: Locator) => {
  await (isMobile(page)
    ? message.tap({ position: { x: 4, y: 4 } })
    : message.hover());
};

/** Chooses `action` in the "More" menu of `message`, until the fork dialog shows. */
export const chooseAndConfirm = async (
  page: Page,
  message: Locator,
  action: string,
) => {
  const dialog = page.getByRole("dialog", { name: "Fork this Session" });
  // A live read can draw the message again while its menu opens; open it until the dialog shows.
  await expect(async () => {
    await reveal(page, message);
    await message.getByRole("button", { name: "More message actions" }).click();
    await page.getByRole("menuitem", { name: action }).click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Fork Session" }).click();
  await expect(dialog).toContainText("Forked. Receipt", { timeout: 60_000 });
  await expectLayoutHolds(page);
  await dialog.getByRole("button", { name: "Open the fork" }).click();
};

/** Presses Tab `times` times, one after another. */
export const pressTab = async (page: Page, times: number) => {
  await Array.from({ length: times }).reduce<Promise<void>>(async (before) => {
    await before;
    await page.keyboard.press("Tab");
  }, Promise.resolve());
};

/** What the page's clipboard holds. */
export const clipboardOf = (page: Page) =>
  page.evaluate(() => navigator.clipboard.readText());

/** The fork's first reply, once the page opened the fork. */
export const forkReply = async (page: Page, source: string) => {
  await expect(page).not.toHaveURL(new RegExp(`/s/${source}$`, "u"), {
    timeout: 15_000,
  });
  return conversation(page).getByRole("article", { name: "Reply" }).first();
};
