import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { nodeClientOf, stopSession } from "../node.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
  type Theme,
  watchPage,
} from "./shell.ts";

/**
 * A listed Session's marks on the seeded Node: a Session started from the
 * page creates a child through its own `session_create` tool (`Call:` on
 * the stand-in Codex, `codex-driver.ts`, whose JSON ends the words, so a
 * command id names each project and theme); the child then runs a turn
 * that starts with `Wait:`, which lasts 20 seconds, and the parent gets a
 * goal.
 * The parent's row in Home marks the goal and counts the working child.
 */

const GOAL = "Ship the list marks";

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/**
 * A parent Session with a goal and one child whose turn works now; the
 * command id its title names, which a shortened title still shows whole.
 */
const parentWithWorkingChild = async (page: Page, theme: Theme) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${theme}`;
  const options = (step: string) => ({
    messageId: `request_web_marks_${step}_${key}`,
  });
  const title = `Call: session_create ${JSON.stringify({
    commandId: `command_web_marks_child_${key}`,
    executor: EXECUTOR_IDS.codex,
    expectedRevision: "0",
    title: `Child of ${key}`,
    workspaceId: stack.seeded.workspaces.web,
  })}`;
  await openIn(page, await projectUrl("web", "/s/new"), { theme });
  await composer(page).fill(title);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const parentId = /\/s\/([^/?]+)$/u.exec(page.url())?.[1] ?? "";
  started.push(parentId);
  const reads = { count: 0 };
  const read = (step: string) => {
    reads.count += 1;
    return options(`${step}_${String(reads.count)}`);
  };
  const childOf = async () => {
    const { items } = await client.listSessions(
      { parentSessionId: parentId },
      read("list"),
    );
    return items[0];
  };
  await expect
    .poll(async () => childOf().then((found) => found?.id), {
      timeout: 30_000,
    })
    .toBeDefined();
  const child = await childOf();
  if (child === undefined) throw new Error("The parent made no child.");
  started.push(child.id);
  await client.startSession(
    {
      commandId: `command_web_marks_start_${key}`,
      expectedRevision: child.revision,
      sessionId: child.id,
    },
    options("start"),
  );
  const shown = async () =>
    client
      .showSession({ sessionId: child.id }, read("show"))
      .then(({ session }) => session);
  await expect
    .poll(async () => shown().then(({ state }) => state), { timeout: 30_000 })
    .toBe("running");
  const ready = await shown();
  await client.sendTurn(
    {
      commandId: `command_web_marks_turn_${key}`,
      expectedRevision: ready.revision,
      input: { text: "Wait: build the marks", type: "text" },
      sessionId: child.id,
    },
    options("turn"),
  );
  await client.setGoal(
    {
      commandId: `command_web_marks_goal_${key}`,
      sessionId: parentId,
      text: GOAL,
    },
    options("goal"),
  );
  return `command_web_marks_child_${key}`;
};

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};

test.describe(
  "A listed Session's goal and sub-agents",
  { tag: "@flow:session-list-marks" },
  () => {
    (["light", "dark"] as const).forEach((theme) => {
      test(`Home marks the parent's goal and counts its working child, in the ${theme} theme`, async ({
        page,
      }) => {
        test.setTimeout(90_000);
        const guards = watchPage(page);
        const named = await parentWithWorkingChild(page, theme);
        await openIn(page, await projectUrl("web"), { theme });
        await showPanel(page);
        const row = rightPanel(page)
          .getByRole("region", { name: "Sessions" })
          .getByRole("link")
          .filter({ hasText: named });
        const goal = row.getByRole("img", { name: `Goal: ${GOAL}` });
        await expect(goal).toBeVisible({ timeout: 20_000 });
        await expect(goal).toHaveAttribute("title", `Goal: ${GOAL}`);
        await expect(
          row.getByRole("img", { name: "1 sub-agent working" }),
        ).toBeVisible({ timeout: 20_000 });
        await goal.hover();
        await shoot(page, `list-marks-${theme}`);
        await expectLayoutHolds(page);
        expectQuiet(guards);
      });
    });
  },
);
