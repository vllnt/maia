import { expect, type Page, type Route, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { replyTo } from "../../flows/fixture.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";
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
 * Pause, Resume and the Session's state on the seeded Node. A Session with
 * a goal pauses through one confirm in the page (`session.pause.preview`,
 * then `session.pause.confirm`), which stops its running turn; Resume lifts
 * the pause (`goal.transition` to active) and a message sent next runs. A
 * Session the Node stopped offers Resume (`session.resume`) in the composer.
 * The test executor holds `Hold:` turns until a steer or stop.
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

const action = (page: Page, name: string) =>
  page.getByRole("button", { exact: true, name });

const shot = (page: Page, state: string) =>
  page.screenshot({
    path: test.info().outputPath(`composer-action-${state}.png`),
  });

/** Holds a real operation long enough to capture its disabled busy action. */
const seeBusy = async (
  page: Page,
  {
    label,
    method,
    state,
  }: {
    label: string;
    method: string;
    state: string;
  },
  press: () => Promise<void>,
) => {
  const url = "**/panel/api/operations";
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const methods = calledMethods(page);
  const hold = async (route: Route) => {
    if (requestedOperation(route.request())?.method === method) await promise;
    await route.fallback();
  };
  await page.route(url, hold);
  try {
    await press();
    await expect(action(page, label)).toBeDisabled();
    await expect
      .poll(() => methods.filter((name) => name === method))
      .toEqual([method]);
    await shot(page, state);
    await composer(page).press("Enter");
    await expect(action(page, label)).toBeDisabled();
    expect(methods.filter((name) => name === method)).toEqual([method]);
  } finally {
    resolve(true);
    await page.unroute(url, hold);
  }
};

test.describe(
  "Pause and Resume on a Session",
  { tag: "@flow:session-pause" },
  () => {
    test("a Session with a goal pauses through one confirm and resumes", async ({
      page,
    }) => {
      const methods = calledMethods(page);
      const sessionId = await startSession(
        page,
        ownWords("Hold: tidy the tree"),
      );
      await expect(action(page, "Stop")).toBeVisible({ timeout: 20_000 });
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
      // The goal moves no Session revision: Pause shows once the page reads it.
      const pause = page.getByRole("button", { exact: true, name: "Pause" });
      await expect(pause).toBeVisible({ timeout: 15_000 });
      await expect(stateOf(page)).toHaveText("Running");
      const { activeTurn, queue } = await client.listTurnQueue(
        { sessionId },
        { messageId: `request_web_pause_queue_${sessionId}` },
      );
      expect(activeTurn?.state).toBe("running");
      expect(queue.map(({ inputPreview }) => inputPreview)).toEqual([
        "/goal clear",
        "/goal Keep the tree tidy",
      ]);

      await pause.click();
      const confirm = page.getByRole("group", { name: "Pause this Session" });
      // The running turn and both native goal commands are open.
      await expect(confirm).toContainText("3 open turns stop");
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
        ownWords("Hold: list the tree"),
      );
      await expect(action(page, "Stop")).toBeVisible({ timeout: 20_000 });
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
      const pause = page.getByRole("button", { exact: true, name: "Pause" });
      await expect(pause).toBeVisible({ timeout: 15_000 });
      await pause.click();
      const confirm = page.getByRole("group", { name: "Pause this Session" });
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(stateOf(page)).toHaveText("Running");
    });

    test("one composer action stops, resumes and sends", async ({ page }) => {
      const guards = watchPage(page);
      const sessionId = await startSession(
        page,
        ownWords("Hold: inspect branches"),
      );
      const stop = action(page, "Stop");
      const send = action(page, "Send message");
      await expect(stop).toBeVisible({ timeout: 20_000 });
      const box = page
        .locator('div[class*="--shell-composer-border"]')
        .filter({ has: composer(page) });
      const rightmost = box.getByRole("button").last();
      await expect(rightmost).toHaveAccessibleName("Stop");
      await expect(send).toHaveCount(0);
      await expectLayoutHolds(page);
      await shot(page, "stop");

      await composer(page).fill("Queue this draft");
      await expect(send).toBeEnabled();
      await expect(stop).toHaveCount(0);
      await composer(page).clear();
      await seeBusy(
        page,
        { label: "Stopping", method: "turn.interrupt", state: "stopping" },
        () => stop.click(),
      );
      await expect(send).toBeDisabled();
      await expect(stop).toHaveCount(0);
      await shot(page, "idle");

      await stopFromElsewhere(sessionId);
      const resume = action(page, "Resume");
      await expect(resume).toBeEnabled({ timeout: 30_000 });
      await expect(rightmost).toHaveAccessibleName("Resume");
      await expect(stateOf(page)).toHaveCount(0);
      await expect(send).toHaveCount(0);
      await shot(page, "resume");
      await seeBusy(
        page,
        {
          label: "Resuming Session",
          method: "session.resume",
          state: "resuming",
        },
        () => resume.click(),
      );
      await expect(send).toBeDisabled({ timeout: 30_000 });

      const next = ownWords("Count the open issues");
      await composer(page).fill(next);
      await expect(send).toBeEnabled();
      await shot(page, "send");
      await seeBusy(
        page,
        { label: "Sending message", method: "turn.send", state: "sending" },
        () => composer(page).press("Enter"),
      );
      await expect(conversation(page).getByText(replyTo(next))).toBeVisible({
        timeout: 60_000,
      });
      await expect(composer(page)).toHaveValue("");
      expectQuiet(guards);
    });

    test("the running composer queues or steers through the Node", async ({
      page,
    }) => {
      const guards = watchPage(page);
      await startSession(page, ownWords("Hold: check send modes"));
      await expect(action(page, "Stop")).toBeEnabled();
      const methods = calledMethods(page);
      const queued = ownWords("Queue the branch check");
      await composer(page).fill(queued);
      await action(page, "Send message").click();
      await expect(page.getByRole("list", { name: "1 queued" })).toBeVisible();
      expect(methods.filter((method) => method === "turn.send")).toEqual([
        "turn.send",
      ]);

      const steered = ownWords("Check the working tree first");
      await composer(page).fill(steered);
      await composer(page).press("ControlOrMeta+Enter");
      await expect(
        conversation(page).getByText(`Steered: ${steered}`),
      ).toBeVisible();
      expect(
        methods.filter((method) => method.startsWith("turn.steer")),
      ).toEqual(["turn.steer.preview", "turn.steer.confirm"]);
      expect(methods.filter((method) => method === "turn.send")).toEqual([
        "turn.send",
      ]);
      expectQuiet(guards);
    });
  },
);
