import { expect, type Locator, type Page, test } from "@playwright/test";

import { requestedOperation } from "../faked.ts";
import { nodeClientOf, stopSession } from "../node.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "./shell.ts";

/**
 * Fork on the seeded Node, as the CLI does it: the person forks from the
 * newest reply and confirms; the page then starts the new Session and sends
 * the source's turns to it as its first turn (`session.start`, then
 * `turn.send`), so the fork runs with the conversation and takes the next
 * message. The stand-in Codex repeats each turn's words (`codex-driver.ts`).
 */

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.beforeEach(({ page }) => {
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method !== "session.start") return;
    const sessionId: unknown =
      typeof operation.parameters === "object" && operation.parameters !== null
        ? Reflect.get(operation.parameters, "sessionId")
        : undefined;
    if (typeof sessionId === "string") started.push(sessionId);
  });
});

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** The id of the Session the page shows, from its address. */
const shownSession = (page: Page) => {
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  return id;
};

/** Sends `words` from the composer and waits for the stand-in's reply to them. */
const sendAndHear = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    conversation(page).getByRole("article", { name: "Reply" }).last(),
  ).toContainText(words, { timeout: 60_000 });
};

/** Opens a Session with two exchanges, stops it so its slot frees, and returns it with both prompts. */
const twoTurnSession = async (page: Page) => {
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

/** Chooses `action` in the "More" menu of `message`, until the fork dialog shows. */
const chooseAndConfirm = async (
  page: Page,
  message: Locator,
  action: string,
) => {
  const dialog = page.getByRole("dialog", { name: "Fork this Session" });
  // A live read can draw the message again while its menu opens; open it until the dialog shows.
  await expect(async () => {
    await message.hover();
    await message.getByRole("button", { name: "More message actions" }).click();
    await page.getByRole("menuitem", { name: action }).click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await dialog.getByRole("button", { name: "Fork Session" }).click();
  await expect(dialog).toContainText("Forked. Receipt", { timeout: 60_000 });
  await expectLayoutHolds(page);
  await dialog.getByRole("button", { name: "Open the fork" }).click();
};

/** The fork's first reply, once the page opened the fork. */
const forkReply = async (page: Page, source: string) => {
  await expect(page).not.toHaveURL(new RegExp(`/s/${source}$`, "u"), {
    timeout: 15_000,
  });
  return conversation(page).getByRole("article", { name: "Reply" }).first();
};

test.describe(
  "Fork, retry or edit at any turn",
  { tag: "@flow:session-fork-switch" },
  () => {
    test("forks from an earlier reply, with the conversation up to it alone", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { first, second, source } = await twoTurnSession(page);
      const replies = conversation(page).getByRole("article", {
        name: "Reply",
      });

      await chooseAndConfirm(page, replies.first(), "Fork from here");

      const reply = await forkReply(page, source);
      await expect(reply).toContainText(first, { timeout: 60_000 });
      await expect(reply).not.toContainText(second);
      expectQuiet(watched);
    });

    test("retries a reply in a fork that sends its prompt again", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { first, second, source } = await twoTurnSession(page);
      const replies = conversation(page).getByRole("article", {
        name: "Reply",
      });

      await chooseAndConfirm(page, replies.last(), "Retry");

      const reply = await forkReply(page, source);
      await expect(reply).toContainText(first, { timeout: 60_000 });
      await expect(reply).toContainText(second);
      await expect(reply).not.toContainText(`Heard: ${second}`);
      expectQuiet(watched);
    });

    test("edits a prompt and sends the edited text in a fork", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const { first, second, source } = await twoTurnSession(page);
      const edited = ownWords("Remember the word EGRET");
      const prompt = conversation(page)
        .getByRole("article", { name: "You" })
        .last();
      await expect(async () => {
        await prompt.hover();
        await prompt
          .getByRole("button", { name: "More message actions" })
          .click();
        await page
          .getByRole("menuitem", { name: "Edit and send again" })
          .click({ timeout: 2000 });
        await expect(
          prompt.getByRole("textbox", { name: "Edit message" }),
        ).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 30_000 });
      const editor = prompt.getByRole("textbox", { name: "Edit message" });
      await expect(editor).toHaveValue(second);
      await editor.fill(edited);
      await expectLayoutHolds(page);
      await prompt
        .getByRole("button", { name: "Send in a new Session" })
        .click();
      const dialog = page.getByRole("dialog", { name: "Fork this Session" });
      await dialog.getByRole("button", { name: "Fork Session" }).click();
      await expect(dialog).toContainText("Forked. Receipt", {
        timeout: 60_000,
      });
      await dialog.getByRole("button", { name: "Open the fork" }).click();

      const reply = await forkReply(page, source);
      await expect(reply).toContainText(edited, { timeout: 60_000 });
      await expect(reply).toContainText(first);
      await expect(reply).not.toContainText(second);
      expectQuiet(watched);
    });
  },
);

test.describe(
  "Fork a Session from the page",
  { tag: "@flow:session-fork-switch" },
  () => {
    test("the fork starts, takes the conversation as its first turn and takes the next message", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const first = ownWords("Remember the word OSPREY");
      await openIn(page, await projectUrl("web", "/s/new"));
      await composer(page).fill(first);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, {
        timeout: 30_000,
      });
      const source = shownSession(page);
      const reply = conversation(page)
        .getByRole("article", { name: "Reply" })
        .last();
      await expect(reply).toContainText(first, { timeout: 60_000 });

      // The seed fills most of the Node's Session slots: the stopped source hands its slot to
      // the fork, which reads the source's completed turns, not its runtime.
      const stack = await stackOf();
      const { root } = stack.node;
      const client = await nodeClientOf(root);
      const stateOf = async (sessionId: string) => {
        const shown = await client.showSession(
          { sessionId },
          {
            messageId: `request_web_fork_show_${sessionId}_${String(Date.now())}`,
          },
        );
        return shown.session;
      };
      await stopSession(root, source);
      await expect
        .poll(
          async () => {
            const { state } = await stateOf(source);
            return state;
          },
          { timeout: 30_000 },
        )
        .toBe("stopped");

      const dialog = page.getByRole("dialog", { name: "Fork this Session" });
      // A live read can draw the reply again while its menu opens; open it until the dialog shows.
      await expect(async () => {
        await reply.hover();
        await reply
          .getByRole("button", { name: "More message actions" })
          .click();
        await page
          .getByRole("menuitem", { name: "Fork from here" })
          .click({ timeout: 2000 });
        await expect(dialog).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 30_000 });
      await dialog.getByRole("button", { name: "Fork Session" }).click();
      await expect(dialog).toContainText("Forked. Receipt", {
        timeout: 60_000,
      });
      await expectLayoutHolds(page);
      await dialog.getByRole("button", { name: "Open the fork" }).click();
      await expect(page).not.toHaveURL(new RegExp(`/s/${source}$`, "u"), {
        timeout: 15_000,
      });
      const fork = shownSession(page);

      // The Node holds the fork running, with the source's turns as its first turn.
      const session = await stateOf(fork);
      expect(session.state).toBe("running");
      expect(session.labels?.["fork-of"]).toBe(source);
      await expect(
        conversation(page).getByRole("article", { name: "Reply" }).first(),
      ).toContainText(first, { timeout: 60_000 });

      await sendAndHear(page, ownWords("Name the word you remember"));
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });
  },
);
