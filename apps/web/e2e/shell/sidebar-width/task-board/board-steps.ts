import type { LocalNodeClient } from "@maiaos/sdk";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { operationOf } from "../../../codex/faked.ts";
import type { BareProject } from "../../../seed/seed.ts";
import { options } from "../../../seed/seed-steps.ts";
import {
  freshCode,
  signInUrl,
  type StackOf,
  startBareStack,
  workspaceUrl,
} from "../../../stack/stack.ts";
import {
  expectNoHorizontalOverflow,
  type Theme,
  whenHydrated,
} from "../../layout/shell.ts";

type Bare = StackOf<Readonly<Record<"docs" | "web", BareProject>>>;

/** A long, multi-line text: the editor keeps every line and the first becomes the title. */
export const LONG_TEXT = [
  "Publish the quarterly export report",
  "",
  "Pull the numbers from the billing export, check each region against the ledger, and attach the summary to the release notes.",
  "Flag any region that moved more than five percent since last quarter, with the reason.",
].join("\n");

export const workspaceOf = async (
  client: LocalNodeClient,
  projectId: string,
) => {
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
export const fieldOf = async <
  TKey extends "personAssignee" | "priority" | "state" | "text" | "title",
>(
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

export const useStack = () => {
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

export const openTasks = async (page: Page, stack: Bare, theme: Theme) => {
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

export const taskLink = (scope: Locator | Page, title: string) =>
  scope.getByRole("link").filter({ hasText: title });

/** The List's lane section whose heading starts with `lane`. */
export const laneOf = (page: Page, lane: string) =>
  page.locator("section").filter({
    has: page.getByRole("heading", { name: new RegExp(`^${lane}, `, "u") }),
  });

export const layoutOf = (page: Page) =>
  page.getByRole("group", { name: "Layout" });

export const expectView = async (
  page: Page,
  view: "Board" | "List" | "Triage",
) => {
  await expect(
    layoutOf(page).getByRole("button", { name: view }),
  ).toHaveAttribute("aria-pressed", "true");
  await expectNoHorizontalOverflow(page);
};

/** The `data-goal-id` of the focused element: the task link J and K move to. */
export const focusedTaskOf = (page: Page) =>
  page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.dataset.goalId
      : undefined,
  );

/** Files a task from the create line with Enter; the line clears once the Node took it. */
export const fileTask = async (page: Page, title: string) => {
  const create = page.getByRole("textbox", { name: "New task" });
  await create.fill(title);
  await create.press("Enter");
  await expect(taskLink(page, title)).toBeVisible();
  await expect(create).toHaveValue("");
};

/** The id of a task once the Node lists it. */
export const filedIdOf = async (
  stack: Bare,
  workspaceId: string,
  title: string,
) => {
  await expect.poll(() => taskIdOf(stack, workspaceId, title)).toBeDefined();
  const taskId = await taskIdOf(stack, workspaceId, title);
  if (taskId === undefined) throw new Error("The Node holds no new task.");
  return taskId;
};

/** Waits for the drawer's read of the task's text: Edit text and E wait for it. */
export const expectTextRead = async (drawer: Locator) => {
  await expect(drawer.getByText("Loading the task's text…")).toHaveCount(0);
};

/** Moves the task to a newer revision from outside the page, as another client would. */
export const changeElsewhere = async (
  stack: Bare,
  taskId: string,
  tag: string,
) => {
  const { revision } = await taskOf(stack, taskId);
  await stack.node.client.updateBoardTask(
    {
      commandId: `command_task_board_${tag}_${taskId}`,
      expectedRevision: revision,
      priority: "low",
      taskId,
    },
    options(`task_board_${tag}_${taskId}`),
  );
};

/**
 * Holds the page's `method` requests until `release`, then lets them reach
 * the Node: a slow answer, with what the page sent in `seen`.
 */
export const hold = async (page: Page, method: string) => {
  const seen: unknown[] = [];
  const gate: { open?: () => void } = {};
  const opened = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  await page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    if (operation?.method === method) {
      seen.push(operation.parameters);
      await opened;
    }
    await route.fallback();
  });
  return {
    release: async () => {
      gate.open?.();
      await page.unroute("**/panel/api/operations");
    },
    seen,
  };
};

/** Files a task through the SDK, as another client would, and gives it back. */
export const fileElsewhere = async (
  stack: Bare,
  workspaceId: string,
  {
    tag,
    ...fields
  }: {
    readonly needs?: readonly string[];
    readonly tag: string;
    readonly text: string;
  },
) => {
  const { task } = await stack.node.client.createBoardTask(
    {
      commandId: `command_task_board_${tag}`,
      path: "goals",
      workspaceId,
      ...fields,
    },
    options(`task_board_${tag}`),
  );
  return task;
};

/** The count of the Workspace's tasks titled `title`. */
export const countOf = async (
  stack: Bare,
  workspaceId: string,
  title: string,
) => {
  const { items } = await stack.node.client.listBoardTasks(
    { limit: 50, workspaceId },
    options(`task_board_count_${String(Date.now())}`),
  );
  return items.filter((task) => task.title === title).length;
};
