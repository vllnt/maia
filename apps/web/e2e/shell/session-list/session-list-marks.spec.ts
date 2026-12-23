import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { nodeClientOf, stopSession } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  projectUrl,
  rightPanel,
  showPanel,
  stackOf,
  type Theme,
  watchPage,
} from "../layout/shell.ts";

/**
 * A listed Session's marks on the seeded Node: a Session started from the
 * page creates a child through its own `session_create` tool (`Call:` on
 * the stand-in Codex, `codex-driver.ts`, whose JSON ends the words). The
 * parent then stops, so the test holds one of the Node's eight running
 * Sessions at a time, and gets a goal; the child runs a turn that starts
 * with `Wait:`, which lasts 20 seconds. The parent's row in the Home
 * panel and in Workspace Home marks the goal and counts the working child.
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

type Client = Awaited<ReturnType<typeof nodeClientOf>>;

/** Request options whose message ids never repeat within one test. */
const requestsOf = (key: string) => {
  const sent = { count: 0 };
  return (step: string) => {
    sent.count += 1;
    return {
      messageId: `request_web_marks_${step}_${key}_${String(sent.count)}`,
    };
  };
};

/** Starts the page's parent Session, whose first turn creates a child; the parent's id. */
const startParent = async (page: Page, theme: Theme, key: string) => {
  const stack = await stackOf();
  const words = `Call: session_create ${JSON.stringify({
    commandId: `command_web_marks_child_${key}`,
    executor: EXECUTOR_IDS.codex,
    expectedRevision: "0",
    title: `Child of ${key}`,
    workspaceId: stack.seeded.workspaces.web,
  })}`;
  await openIn(page, await projectUrl("web", "/s/new"), { theme });
  await composer(page).fill(words);
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page).toHaveURL(/\/s\/(?!new)[^/?]+$/u, { timeout: 30_000 });
  const parentId = /\/s\/([^/?]+)$/u.exec(page.url())?.[1] ?? "";
  started.push(parentId);
  return parentId;
};

/**
 * Runs `command` at the Session's current revision until the Node takes
 * it: after a revision that moved, or a running slot not yet free, it
 * runs again with the same command id, as the Node asks.
 */
const atCurrentRevision = async (
  client: Client,
  request: ReturnType<typeof requestsOf>,
  {
    command,
    sessionId,
  }: {
    readonly command: (revision: string) => Promise<unknown>;
    readonly sessionId: string;
  },
) => {
  await expect(async () => {
    const { session } = await client.showSession(
      { sessionId },
      request("show"),
    );
    await command(session.revision);
  }).toPass({ timeout: 30_000 });
};

/** Starts the child and sends it a turn that works for 20 seconds. */
const startWorking = async (
  client: Client,
  request: ReturnType<typeof requestsOf>,
  { childId, key }: { readonly childId: string; readonly key: string },
) => {
  await atCurrentRevision(client, request, {
    command: async (revision) =>
      client.startSession(
        {
          commandId: `command_web_marks_start_${key}`,
          expectedRevision: revision,
          sessionId: childId,
        },
        request("start"),
      ),
    sessionId: childId,
  });
  await expect
    .poll(
      async () =>
        client
          .showSession({ sessionId: childId }, request("show"))
          .then(({ session }) => session.state),
      { timeout: 30_000 },
    )
    .toBe("running");
  await atCurrentRevision(client, request, {
    command: async (revision) =>
      client.sendTurn(
        {
          commandId: `command_web_marks_turn_${key}`,
          expectedRevision: revision,
          input: { text: "Wait: build the marks", type: "text" },
          sessionId: childId,
        },
        request("turn"),
      ),
    sessionId: childId,
  });
};

/** A stopped parent Session with a goal and one child whose turn works now; the parent's id. */
const parentWithWorkingChild = async (page: Page, theme: Theme) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${theme}`;
  const request = requestsOf(key);
  const parentId = await startParent(page, theme, key);
  const childOf = async () =>
    client
      .listSessions({ parentSessionId: parentId }, request("list"))
      .then(({ items }) => items[0]?.id);
  await expect.poll(childOf, { timeout: 30_000 }).toBeDefined();
  const childId = (await childOf()) ?? "";
  started.push(childId);
  await stopSession(stack.node.root, parentId);
  await client.setGoal(
    {
      commandId: `command_web_marks_goal_${key}`,
      sessionId: parentId,
      text: GOAL,
    },
    request("goal"),
  );
  await startWorking(client, request, { childId, key });
  return parentId;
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
        const parentId = await parentWithWorkingChild(page, theme);
        await openIn(page, await projectUrl("web"), { theme });
        await showPanel(page);
        const row = rightPanel(page)
          .getByRole("region", { name: "Sessions" })
          .getByRole("link")
          .and(page.locator(`[href$="/s/${parentId}"]`));
        const goal = row.getByRole("img", { name: `Goal: ${GOAL}` });
        await expect(goal).toBeVisible({ timeout: 20_000 });
        await expect(goal).toHaveAttribute("title", `Goal: ${GOAL}`);
        await expect(
          row.getByRole("img", { name: "1 sub-agent working" }),
        ).toBeVisible({ timeout: 20_000 });
        await goal.hover();
        await shoot(page, `list-marks-${theme}`);
        await expectLayoutHolds(page);

        // Workspace Home lists the same row with the same marks.
        await openIn(page, await inProject("web"), { theme });
        const homeRow = page.locator(`[data-home-row="${parentId}"]`);
        await expect(
          homeRow.getByRole("img", { name: `Goal: ${GOAL}` }),
        ).toBeVisible({ timeout: 20_000 });
        await expect(
          homeRow.getByRole("img", { name: "1 sub-agent working" }),
        ).toBeVisible();
        await shoot(page, `home-marks-${theme}`);
        expectQuiet(guards);
      });
    });
  },
);
