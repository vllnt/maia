import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../faked.ts";
import { replyTo } from "../fixture.ts";
import { nodeClientOf, stopSession } from "../node.ts";

import { expectLayoutHolds } from "./layout.ts";
import { composer, openIn, ownWords, projectUrl, stackOf } from "./shell.ts";

/**
 * Pause, Resume and the Session's state on the seeded Node. A Session with
 * a goal pauses through one confirm in the page (`session.pause.preview`,
 * then `session.pause.confirm`), which stops its running turn; Resume lifts
 * the pause (`goal.transition` to active) and a message sent next runs. A
 * Session the Node stopped says Stopped, and Resume (`session.resume`)
 * takes the next message at once. A turn that starts with `Wait:` runs for
 * 20 seconds on the stand-in Codex (`codex-driver.ts`).
 */

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const stateOf = (page: Page) =>
  page.getByRole("status", { name: "Session state" });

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

/** Starts a Session in the Web Project with `words` and returns its id, from the page's address. */
const startSession = async (page: Page, words: string) => {
  await openIn(page, await projectUrl("web", "/s/new"));
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const id = /\/s\/([^/?]+)$/u.exec(page.url())?.[1];
  if (id === undefined) throw new Error("The page opened no Session.");
  return id;
};

/**
 * Sends `words` from the composer and waits for the stand-in's reply. The
 * Node puts a Session's goal before the words of each turn, so the reply
 * holds the words rather than equals them.
 */
const sendAndHear = async (page: Page, words: string) => {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(
    conversation(page).getByRole("article", { name: "Reply" }).last(),
  ).toContainText(words, { timeout: 60_000 });
};

/** Stops a Session as another client would, under a command id of this file's own. */
const stopFromElsewhere = async (sessionId: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.showSession(
    { sessionId },
    { messageId: `request_web_pause_show_${sessionId}` },
  );
  await client.stopSession(
    {
      commandId: `command_web_pause_stop_${sessionId}`,
      expectedRevision: session.revision,
      sessionId,
    },
    { messageId: `request_web_pause_stop_${sessionId}` },
  );
};

/** The methods the page calls, in order. */
const calledMethods = (page: Page) => {
  const methods: string[] = [];
  page.on("request", (request) => {
    const method = requestedOperation(request)?.method;
    if (method !== undefined) methods.push(method);
  });
  return methods;
};

test.describe(
  "Pause and Resume on a Session",
  { tag: "@flow:session-interrupt" },
  () => {
    test("a Session with a goal pauses through one confirm and resumes", async ({
      page,
    }) => {
      const methods = calledMethods(page);
      const sessionId = await startSession(
        page,
        ownWords("Wait: tidy the tree"),
      );
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      await client.setGoal(
        {
          commandId: `command_web_goal_${sessionId}`,
          sessionId,
          text: "Keep the tree tidy",
        },
        { messageId: `request_web_goal_${sessionId}` },
      );
      await expect(stateOf(page)).toHaveText("Running", { timeout: 15_000 });

      await page.getByRole("button", { exact: true, name: "Pause" }).click();
      const confirm = page.getByRole("group", { name: "Pause this Session" });
      await expect(confirm).toContainText("1 open turn stops");
      // The one confirm is in the page: no dialog opens over it.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await confirm.getByRole("button", { name: "Pause Session" }).click();
      await expect(stateOf(page)).toHaveText("Paused", { timeout: 15_000 });
      await expect(confirm).toHaveCount(0);
      expect(methods).toContain("session.pause.preview");
      expect(methods).toContain("session.pause.confirm");
      await expectLayoutHolds(page);

      await page.getByRole("button", { exact: true, name: "Resume" }).click();
      await expect(stateOf(page)).toHaveCount(0, { timeout: 15_000 });
      expect(methods).toContain("goal.transition");
      await sendAndHear(page, ownWords("Count the files"));
      await expect(stateOf(page)).toHaveCount(0);
    });

    test("Cancel leaves the Session running", async ({ page }) => {
      const sessionId = await startSession(
        page,
        ownWords("Wait: list the tree"),
      );
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      await client.setGoal(
        {
          commandId: `command_web_goal_${sessionId}`,
          sessionId,
          text: "List the tree",
        },
        { messageId: `request_web_goal_${sessionId}` },
      );
      await expect(stateOf(page)).toHaveText("Running", { timeout: 15_000 });
      await page.getByRole("button", { exact: true, name: "Pause" }).click();
      const confirm = page.getByRole("group", { name: "Pause this Session" });
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(stateOf(page)).toHaveText("Running");
    });

    test("a stopped Session says so and Resume takes the next message", async ({
      page,
    }) => {
      const words = ownWords("Name the stale branches");
      const sessionId = await startSession(page, words);
      await expect(conversation(page).getByText(replyTo(words))).toBeVisible({
        timeout: 60_000,
      });
      await stopFromElsewhere(sessionId);
      await expect(stateOf(page)).toHaveText("Stopped", { timeout: 15_000 });
      await page.getByRole("button", { exact: true, name: "Resume" }).click();
      await expect(stateOf(page)).toHaveCount(0, { timeout: 30_000 });
      await sendAndHear(page, ownWords("Count the open issues"));
      await expect(stateOf(page)).toHaveCount(0);
    });
  },
);
