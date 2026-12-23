import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { PROJECTS, replyTo } from "../../flows/fixture.ts";
import { stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  isMobile,
  openIn,
  ownWords,
  projectUrl,
  showPanel,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * A person's first turn on the seeded Node: a New Session in the Web
 * Project sends its message to the stand-in Codex, the page moves to the
 * new Session and shows the reply, and the Sessions panel lists it. A turn
 * that starts with `Wait:` keeps running for 20 seconds
 * (`codex-driver.ts`), so the page shows the Session at work.
 */
const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

/**
 * A live mark on screen: an `AsciiSpinner` is an image named for its state,
 * as in the transcript's notice of a turn at work. The Sessions panel's row
 * hides its mark from the accessibility tree, and below 1100 px the panel is a
 * drawer over the transcript, so the motion checks leave the panel shut.
 */
const liveMark = (page: Page) =>
  page
    .getByRole("img", { name: /^(\d+ )?(running|working|thinking)$/iu })
    .filter({ visible: true })
    .first();

/** The animation on the mark's frames, which its `::before` draws. */
const motionOf = (page: Page) =>
  liveMark(page).evaluate(
    (element) => getComputedStyle(element, "::before").animationName,
  );

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

/** Opens a New Session in the Web Project, sends `words` and waits for the Session's own page. */
const startSession = async (page: Page, words: string) => {
  await openIn(page, await projectUrl("web", "/s/new"));
  await expect(
    page.getByRole("heading", {
      name: `What should we work on in ${PROJECTS.web.name}?`,
    }),
  ).toBeVisible();
  const message = composer(page);
  if (!isMobile(page)) await expect(message).toBeFocused();
  await message.fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
};

/**
 * Records each Session the page starts as its `session.start` goes out, so a
 * test that fails before the Session's page opens still stops it.
 */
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

/** Every viewport runs on the one shared Node, so each test hands back the Sessions it started. */
test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

test.describe(
  "a New Session on the seeded Node",
  { tag: "@flow:session-new" },
  () => {
    test("runs its first turn and shows the reply", async ({ page }) => {
      const watched = watchPage(page);
      const words = ownWords("Count the open pull requests");
      await startSession(page, words);
      await expect(
        conversation(page).getByRole("article", { name: "You" }).last(),
      ).toContainText(words);
      await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
        timeout: 60_000,
      });
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("the Sessions panel lists the new Session after its turn", async ({
      page,
    }) => {
      const words = ownWords("List the stale branches");
      await startSession(page, words);
      await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
        timeout: 60_000,
      });
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await expect(
        page
          .getByRole("region", { name: "Sessions" })
          .getByRole("link", { name: new RegExp(words, "u") }),
      ).toHaveCount(1);
    });
  },
);

test.describe("a long transcript", { tag: "@flow:session-transcript" }, () => {
  /** Items `Fill:` grows the thread to (`codex-driver.ts`): past the rows a chat renders whole. */
  const ITEMS = 150;

  test("shows its newest messages, scrolls back to its oldest and takes the next turn", async ({
    page,
  }) => {
    const watched = watchPage(page);
    const fill = ownWords(`Fill: ${String(ITEMS)}`);
    await startSession(page, fill);
    const transcript = conversation(page);
    await expect(transcript.getByText(replyTo(fill))).toBeVisible({
      timeout: 60_000,
    });
    // The DOM holds the messages near the viewport, not the whole thread.
    expect(await transcript.getByRole("article").count()).toBeLessThan(60);
    const oldest = transcript.getByText(/^Item 0: check the next part/u);
    await expect(async () => {
      await transcript.evaluate((element) => {
        element.scrollTop = -element.scrollHeight;
      });
      await expect(oldest).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await page.getByRole("button", { name: "Jump to latest" }).click();
    await expect(transcript.getByText(replyTo(fill))).toBeVisible();
    const next = ownWords("Check the long thread again");
    await composer(page).fill(next);
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(transcript.getByText(replyTo(next))).toBeVisible({
      timeout: 60_000,
    });
    expectQuiet(watched);
  });
});

test.describe(
  "ASCII motion on a Session at work",
  { tag: "@flow:session-transcript" },
  () => {
    test("animates while motion is allowed", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await startSession(page, "Wait: read the whole tree");
      await expect(liveMark(page)).toBeVisible({ timeout: 15_000 });
      // The mark can render again as the page settles, so the check polls.
      await expect.poll(() => motionOf(page)).toMatch(/^ascii-/u);
    });

    test("keeps still under prefers-reduced-motion", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await startSession(page, "Wait: read the whole tree again");
      await expect(liveMark(page)).toBeVisible({ timeout: 15_000 });
      await expect.poll(() => motionOf(page)).toBe("none");
    });
  },
);

test.describe(
  "Stop on a Session at work",
  { tag: "@flow:session-interrupt" },
  () => {
    test("Stop ends the running turn at once", async ({ page }) => {
      // A `Wait:` turn runs 20 s; the Stop lands well before it would end.
      await startSession(page, ownWords("Wait: count the files"));
      const stop = page.getByRole("button", { name: "Stop" });
      await expect(stop).toBeVisible({ timeout: 15_000 });
      await stop.click();
      // A refused Stop leaves the button up until the turn ends on its own, 20 s on.
      await expect(stop).toHaveCount(0, { timeout: 8000 });
      await expect(liveMark(page)).toHaveCount(0);
    });
  },
);
