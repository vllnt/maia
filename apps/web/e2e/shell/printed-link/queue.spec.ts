import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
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
 * The queue over the composer on the seeded Node (D-357, D-437). Messages
 * sent while a turn runs wait in it, and each row offers Send now
 * (`turn.queue.promote`), Edit (`turn.show` for the whole text, then
 * `turn.queue.edit`) and Remove (`turn.cancel`). A turn that starts with
 * `Hold:` runs on the stand-in Codex until a steer or an interrupt ends
 * it (`codex-driver.ts`), so the queue waits behind it. A message sent now
 * reaches the Session once, whether the Node steers the held turn with it
 * ("Steered: <words>") or runs it next ("Heard: <words>").
 */

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const queueOf = (page: Page) => page.getByRole("list", { name: /queued$/u });

const rowOf = (page: Page, words: string) =>
  queueOf(page).getByRole("listitem").filter({ hasText: words });

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** The methods the page calls, in order. */
const calledMethods = (page: Page) => {
  const methods: string[] = [];
  page.on("request", (request) => {
    const method = requestedOperation(request)?.method;
    if (method !== undefined) methods.push(method);
  });
  return methods;
};

/** Starts a Session in the Web Project whose first turn holds, and returns its id. */
const startHeld = async (page: Page) => {
  await openIn(page, await projectUrl("web", "/s/new"));
  await composer(page).fill(ownWords("Hold: the long build"));
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  started.push(id);
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible({
    timeout: 30_000,
  });
  return id;
};

const queue = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(rowOf(page, words.slice(0, 40))).toBeVisible({
    timeout: 30_000,
  });
};

test.describe(
  "the queue over the composer",
  { tag: "@flow:session-queue" },
  () => {
    test("a queued message is edited whole, sent now, or removed", async ({
      page,
    }) => {
      const guards = watchPage(page);
      const methods = calledMethods(page);
      await startHeld(page);
      // Longer than the queue's 160-byte preview, so Edit reads the whole text.
      const long = ownWords(`First, ${"a long brief ".repeat(16)}end of brief`);
      const edited = ownWords("First, the short brief");
      const now = ownWords("Second, now");
      const dropped = ownWords("Third, never");
      await queue(page, long);
      await queue(page, now);
      await queue(page, dropped);
      await expect(queueOf(page)).toHaveAccessibleName("3 queued");
      await expectLayoutHolds(page);

      const first = rowOf(page, "First, a long brief");
      await first.hover();
      await first
        .getByRole("button", { name: /^Edit queued message/u })
        .click();
      const field = page.getByRole("textbox", {
        name: "Edit the queued message",
      });
      await expect(field).toHaveValue(long);
      await field.fill(edited);
      await field.press("Enter");
      await expect(rowOf(page, "First, the short brief")).toBeVisible();

      const third = rowOf(page, "Third, never");
      await third.hover();
      await third
        .getByRole("button", { name: /^Remove queued message/u })
        .click();
      await expect(third).toHaveCount(0);

      const second = rowOf(page, "Second, now");
      await second.hover();
      await second.getByRole("button", { name: /^Send now/u }).click();
      await expect(second).toHaveCount(0);

      const replies = conversation(page).getByRole("article", {
        name: "Reply",
      });
      await expect(replies.filter({ hasText: now })).toHaveCount(1, {
        timeout: 60_000,
      });
      await expect(replies.filter({ hasText: edited })).toHaveCount(1, {
        timeout: 60_000,
      });
      await expect(queueOf(page)).toHaveCount(0);
      await expect(replies.filter({ hasText: dropped })).toHaveCount(0);
      expect(methods).toEqual(
        expect.arrayContaining([
          "turn.cancel",
          "turn.queue.edit",
          "turn.queue.promote",
          "turn.show",
        ]),
      );
      expectQuiet(guards);
    });
  },
);
