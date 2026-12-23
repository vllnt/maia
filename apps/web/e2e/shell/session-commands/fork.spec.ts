import { expect, type Locator, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  isMobile,
  openIn,
  ownWords,
  projectUrl,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * Fork on the seeded Node, as the CLI does it: the person forks from the
 * newest reply and confirms; the page then starts the new Session
 * (`session.start`), which waits idle. The Node puts the source's turns
 * before the fork's first message, so its first turn carries the
 * conversation and the next message. The stand-in Codex repeats each turn's
 * words (`codex-driver.ts`).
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

/**
 * Shows the actions of `message` as a person would: a hover where a pointer
 * hovers, a tap on a phone, whose row takes no room until then.
 */
const reveal = async (page: Page, message: Locator) => {
  await (isMobile(page)
    ? message.tap({ position: { x: 4, y: 4 } })
    : message.hover());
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
const pressTab = async (page: Page, times: number) => {
  await Array.from({ length: times }).reduce<Promise<void>>(async (before) => {
    await before;
    await page.keyboard.press("Tab");
  }, Promise.resolve());
};

/** What the page's clipboard holds. */
const clipboardOf = (page: Page) =>
  page.evaluate(() => navigator.clipboard.readText());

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

    test(
      "phone taps reveal Copy and More, then open the fork preview",
      { tag: "@phone-actions" },
      async ({ browserName, context, page }) => {
        test.skip(
          !isMobile(page),
          "The collapsed action row belongs to phones.",
        );
        if (browserName === "chromium")
          await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await openIn(page, await projectUrl("web", "/s/new"));
        await composer(page).fill(
          "Read this example.\n```js\nconst value = 1;\n```",
        );
        await page.getByRole("button", { name: "Send message" }).tap();
        const reply = conversation(page)
          .getByRole("article", { name: "Reply" })
          .last();
        const prose = reply.getByText("Heard: Read this example.", {
          exact: true,
        });
        const copy = reply.getByRole("button", { name: "Copy message" });
        await prose.tap();
        await copy.tap();
        await expect(
          reply.getByRole("button", { exact: true, name: "Copied" }),
        ).toBeVisible();
        await expect(copy).toBeVisible();
        await prose.tap();
        await expect(copy).toBeHidden();
        await prose.tap();
        await composer(page).tap();
        await expect(copy).toBeHidden();
        await prose.tap();
        await page.keyboard.press("Escape");
        await expect(copy).toBeHidden();

        // The highlighter mounts after the plain fallback.
        const pre = reply.locator("pre:has(code span)");
        await pre.tap();
        await expect(copy).toBeHidden();
        await Promise.all(
          [pre, pre.locator("code")].map(async (element) => {
            await expect(element).toHaveCSS("font-size", "12px");
            await expect(element).toHaveCSS("line-height", "19px");
          }),
        );
        await prose.tap();
        await reply.getByRole("button", { name: "More message actions" }).tap();
        await page.getByRole("menuitem", { name: "Fork from here" }).tap();
        await expect(
          page.getByRole("dialog", { name: "Fork this Session" }),
        ).toBeVisible();
      },
    );

    test("reaches a message's actions by tap and by keyboard alone: Copy copies the exact text and Fork opens its preview", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await page
        .context()
        .grantPermissions(["clipboard-read", "clipboard-write"]);
      const { second } = await twoTurnSession(page);
      const prompts = conversation(page).getByRole("article", { name: "You" });
      const prompt = prompts.last();
      const more = prompt.getByRole("button", { name: "More message actions" });

      // A tap, or a hover, shows the row; its Copy copies what the person sent.
      await reveal(page, prompt);
      await prompt.getByRole("button", { name: "Copy message" }).click();
      await expect.poll(() => clipboardOf(page)).toBe(second);
      await page.evaluate(() => navigator.clipboard.writeText(""));

      // By keyboard alone: Tab from the reply before it reaches its More
      // button, which a phone's shut row offers alone and a wider row after
      // its two icons.
      const firstMore = conversation(page)
        .getByRole("article", { name: "Reply" })
        .first()
        .getByRole("button", { name: "More message actions" });
      await composer(page).click();
      await expect(
        prompt.getByRole("button", { exact: true, name: "Copied" }),
      ).toBeHidden();
      await firstMore.focus();
      await pressTab(page, isMobile(page) ? 1 : 3);
      await expect(more).toBeFocused();
      const box = await more.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(isMobile(page) ? 44 : 28);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(isMobile(page) ? 44 : 28);

      // Escape shuts the menu and gives the focus back to More.
      await page.keyboard.press("Enter");
      const copy = page.getByRole("menuitem", { name: "Copy message" });
      await expect(copy).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(copy).toBeHidden();
      await expect(more).toBeFocused();

      // Copy from the menu by the keys.
      await page.keyboard.press("Enter");
      await expect(copy).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(() => clipboardOf(page)).toBe(second);

      // The arrows still move between the messages' rows.
      await more.focus();
      await page.keyboard.press("ArrowUp");
      await expect(
        conversation(page)
          .getByRole("toolbar", { name: "Message actions" })
          .locator("button:focus"),
      ).toHaveCount(1);
      await expect(more).not.toBeFocused();
      await expect(page.getByRole("menu")).toHaveCount(0);
      // Again from the row the arrow reached: it moves back, opening no menu.
      await page.keyboard.press("ArrowDown");
      await expect(
        prompt.locator("[data-message-bar] button:focus"),
      ).toHaveCount(1);
      await expect(page.getByRole("menu")).toHaveCount(0);

      const bars = conversation(page).getByRole("button", {
        name: "More message actions",
      });
      const staysAtEdge = async (edge: Locator, arrow: string) => {
        await edge.focus();
        await page.keyboard.press(arrow);
        await expect(edge).toBeFocused();
        await expect(page.getByRole("menu")).toHaveCount(0);
      };
      await staysAtEdge(bars.first(), "ArrowUp");
      await staysAtEdge(bars.last(), "ArrowDown");

      // Fork from the first reply, whose turn the Node names, by the keys
      // opens its preview. A live read can draw the message again while its
      // menu opens; open it until the dialog shows.
      const fork = page.getByRole("menuitem", { name: "Fork from here" });
      const dialog = page.getByRole("dialog", { name: "Fork this Session" });
      await expect(async () => {
        await page.keyboard.press("Escape");
        await firstMore.focus();
        await page.keyboard.press("Enter");
        await expect(fork).toBeVisible({ timeout: 2000 });
        // The menu's type-ahead: a typed letter moves to the entry it starts.
        await page.keyboard.press("f");
        await expect(fork).toBeFocused({ timeout: 2000 });
        await page.keyboard.press("Enter");
        await expect(dialog).toBeVisible({ timeout: 2000 });
      }).toPass({ timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expectLayoutHolds(page);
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
        await reveal(page, prompt);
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
        await reveal(page, reply);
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

      // The Node holds the fork running and idle; its first message takes the source's turns first.
      const session = await stateOf(fork);
      expect(session.state).toBe("running");
      expect(session.labels?.["fork-of"]).toBe(source);
      // The address changes before the page draws the fork: wait for the fork's own view, still empty.
      const forkView = page.getByRole("region", { name: `${first} (fork)` });
      await expect(forkView).toBeVisible({ timeout: 15_000 });
      await expect(
        forkView.getByText("This Session has no messages yet."),
      ).toBeVisible({ timeout: 15_000 });

      await sendAndHear(page, ownWords("Name the word you remember"));
      await expect(
        conversation(page).getByRole("article", { name: "Reply" }).first(),
      ).toContainText(first, { timeout: 60_000 });
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });
  },
);
