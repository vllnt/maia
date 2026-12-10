import type { LocalNodeClient } from "@maiaos/sdk";
import { expect, type Locator, type Page, test } from "@playwright/test";

import type { BareProject } from "../seed.ts";
import { options } from "../seed-steps.ts";
import {
  freshCode,
  signInUrl,
  type StackOf,
  startBareStack,
  workspaceUrl,
} from "../stack.ts";

import {
  expectNoHorizontalOverflow,
  expectQuiet,
  expectTouchTargets,
  type Theme,
  THEMES,
  watchPage,
  whenHydrated,
} from "./shell.ts";

/**
 * The Tasks page by key, on its own Node (`startBareStack`) so the shared
 * seed's tasks stay as they are: `V` cycles List, Board and Triage, `C`
 * files a new task in Triage, `P` then `1` sets it urgent, `Y` in Triage
 * accepts it, and `E` in its drawer edits its text at the revision it read,
 * with the update in its activity log. A change made elsewhere while the
 * editor is open shows the reload hint. Each theme drives its own tasks.
 */

type Bare = StackOf<Readonly<Record<"docs" | "web", BareProject>>>;

/** A long, multi-line text: the editor keeps every line and the first becomes the title. */
const LONG_TEXT = [
  "Publish the quarterly export report",
  "",
  "Pull the numbers from the billing export, check each region against the ledger, and attach the summary to the release notes.",
  "Flag any region that moved more than five percent since last quarter, with the reason.",
].join("\n");

const workspaceOf = async (client: LocalNodeClient, projectId: string) => {
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId },
    options("task_board_workspaces"),
  );
  const [workspace] = items;
  if (workspace === undefined) throw new Error("The Project has no Workspace.");
  return workspace.id;
};

/** The task as the Node holds it now. */
const taskOf = async (stack: Bare, taskId: string) => {
  const { task } = await stack.node.client.showBoardTask(
    { taskId },
    options(`task_board_show_${taskId}_${String(Date.now())}`),
  );
  return task;
};

/** One field of the task as the Node holds it now, for `expect.poll`. */
const fieldOf = async <TKey extends "priority" | "state" | "title">(
  stack: Bare,
  taskId: string,
  key: TKey,
) => {
  const task = await taskOf(stack, taskId);
  return task[key];
};

/** The id of the task titled `title` on the Workspace's board. */
const taskIdOf = async (stack: Bare, workspaceId: string, title: string) => {
  const { items } = await stack.node.client.listBoardTasks(
    { limit: 50, workspaceId },
    options(`task_board_list_${String(Date.now())}`),
  );
  return items.find((task) => task.title === title)?.id;
};

const useStack = () => {
  const held: { stack?: Bare; workspaceId?: string } = {};
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    held.stack = await startBareStack({});
    held.workspaceId = await workspaceOf(
      held.stack.node.client,
      held.stack.seeded.web.projectId,
    );
  });
  test.afterAll(async () => {
    await held.stack?.front.close();
    await held.stack?.node.stop();
  });
  return () => {
    if (held.stack === undefined || held.workspaceId === undefined)
      throw new Error("The Node did not start.");
    return { stack: held.stack, workspaceId: held.workspaceId };
  };
};

const openTasks = async (page: Page, stack: Bare, theme: Theme) => {
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  await page.goto(
    workspaceUrl(
      stack,
      stack.seeded.web.home,
      `/tasks?project=${stack.seeded.web.projectId}`,
    ),
  );
  await expect(page.locator("html")).toHaveClass(new RegExp(theme, "u"));
  await whenHydrated(page);
};

const taskLink = (scope: Locator | Page, title: string) =>
  scope.getByRole("link").filter({ hasText: title });

/** The List's lane section whose heading starts with `lane`. */
const laneOf = (page: Page, lane: string) =>
  page.locator("section").filter({
    has: page.getByRole("heading", { name: new RegExp(`^${lane}, `, "u") }),
  });

const expectView = async (page: Page, view: "Board" | "List" | "Triage") => {
  await expect(
    page.getByRole("radiogroup", { name: "Layout" }).getByRole("radio", {
      name: view,
    }),
  ).toBeChecked();
  await expectNoHorizontalOverflow(page);
};

test.describe(
  "Tasks by key on a fresh Node",
  { tag: "@flow:task-board" },
  () => {
    test.describe.configure({ mode: "serial" });
    const stackOf = useStack();

    THEMES.forEach((theme) => {
      test(`views, create, priority, accept and edit with its activity (${theme})`, async ({
        page,
      }, info) => {
        test.setTimeout(180_000);
        const { stack, workspaceId } = stackOf();
        const watched = watchPage(page);
        const title = `Draft the ${theme} rollout notes on ${info.project.name}`;
        await openTasks(page, stack, theme);
        await expectView(page, "List");

        // V cycles the three views and comes back to the List.
        await page.keyboard.press("v");
        await expectView(page, "Board");
        await page.keyboard.press("v");
        await expectView(page, "Triage");
        await page.keyboard.press("v");
        await expectView(page, "List");

        await expectTouchTargets(page, [
          ...(await page.getByRole("radio").all()),
          page.getByRole("textbox", { name: "New task" }),
          page.getByRole("combobox", { name: "New task priority" }),
          page.getByRole("button", { name: "Add to backlog" }),
          page.getByRole("searchbox", { name: "Search tasks" }),
        ]);

        // C focuses the create line; Enter files the task in Triage.
        await page.keyboard.press("c");
        const create = page.getByRole("textbox", { name: "New task" });
        await expect(create).toBeFocused();
        await create.fill(title);
        await create.press("Enter");
        await expect(taskLink(laneOf(page, "Triage"), title)).toBeVisible();
        await expect
          .poll(() => taskIdOf(stack, workspaceId, title))
          .toBeDefined();
        const taskId = await taskIdOf(stack, workspaceId, title);
        if (taskId === undefined)
          throw new Error("The Node holds no new task.");
        await expect
          .poll(async () => fieldOf(stack, taskId, "state"))
          .toBe("triage");
        await create.press("Escape");

        // P then 1 sets the focused task urgent.
        await taskLink(page, title).focus();
        await page.keyboard.press("p");
        await page.keyboard.press("1");
        await expect(
          taskLink(page, title).getByTitle("Priority: urgent"),
        ).toBeVisible();
        await expect
          .poll(async () => fieldOf(stack, taskId, "priority"))
          .toBe("urgent");

        // The Board shows it as a card in its Triage lane.
        await page.keyboard.press("v");
        await expectView(page, "Board");
        const board = page.getByRole("region", { name: "Task board" });
        await expect(
          board.getByRole("heading", { name: /^In review, /u }),
        ).toBeAttached();
        await expect(taskLink(board, title)).toBeAttached();

        // Y in the Triage queue accepts it into the backlog.
        await page.keyboard.press("v");
        await expectView(page, "Triage");
        const queue = page.getByRole("heading", {
          name: /^Needs a decision, /u,
        });
        await expect(queue).toBeVisible();
        await taskLink(page, title).focus();
        await page.keyboard.press("y");
        await expect(taskLink(page, title)).toHaveCount(0);
        await expect
          .poll(async () => fieldOf(stack, taskId, "state"))
          .toBe("ready");

        // In its drawer, E edits the whole text; Save sends it at the revision read.
        await page.keyboard.press("v");
        await expectView(page, "List");
        await taskLink(laneOf(page, "Backlog"), title).click();
        const drawer = page.getByRole("dialog", { name: "Task" });
        await expect(
          drawer.getByRole("heading", { name: title }),
        ).toBeVisible();
        await page.keyboard.press("e");
        const text = drawer.getByRole("textbox", { name: "Task text" });
        await expect(text).toBeFocused();
        const edited = `${LONG_TEXT}\nFor ${theme} on ${info.project.name}.`;
        expect(edited.length).toBeGreaterThan(200);
        await text.fill(edited);
        await drawer.getByRole("button", { exact: true, name: "Save" }).click();
        const [firstLine = ""] = LONG_TEXT.split("\n");
        await expect(
          drawer.getByRole("heading", { name: firstLine }),
        ).toBeVisible();
        await expect
          .poll(async () => fieldOf(stack, taskId, "title"))
          .toBe(firstLine);
        await expect(
          drawer.getByText(/^Updated the task: .*text/u).first(),
        ).toBeVisible();

        // A change made elsewhere while the editor is open shows the reload hint.
        await drawer.getByRole("button", { name: /^Edit text/u }).click();
        await expect(text).toBeFocused();
        const { revision } = await taskOf(stack, taskId);
        await stack.node.client.updateBoardTask(
          {
            commandId: `command_task_board_low_${taskId}`,
            expectedRevision: revision,
            priority: "low",
            taskId,
          },
          options(`task_board_low_${taskId}`),
        );
        const stale = drawer.getByRole("status").filter({
          hasText: "This task changed since you started editing",
        });
        await expect(stale).toBeVisible();
        await stale.getByRole("button", { name: "Reload it" }).click();
        await expect(stale).toHaveCount(0);
        await expect(text).toBeVisible();
        await text.focus();

        // Esc leaves the editor first, then the drawer.
        await text.press("Escape");
        await expect(text).toHaveCount(0);
        await expect(drawer).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();
        await expectNoHorizontalOverflow(page);
        expectQuiet(watched);
      });
    });
  },
);
