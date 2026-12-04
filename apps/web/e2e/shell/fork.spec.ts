import { expect, type Page, test } from "@playwright/test";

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
