import type { LocalNodeClient } from "@maiaos/sdk";
import {
  expect,
  type Locator,
  type Page,
  type Route,
  test,
} from "@playwright/test";

import { operationOf, refuse } from "../../codex/faked.ts";
import type { BareProject } from "../../seed/seed.ts";
import { options } from "../../seed/seed-steps.ts";
import {
  freshCode,
  signInUrl,
  type StackOf,
  startBareStack,
  workspaceUrl,
} from "../../stack/stack.ts";
import {
  expectNoElementOverflow,
  expectOverlaysInView,
} from "../layout/layout.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  expectTouchTargets,
  settleAnimations,
  type Theme,
  THEMES,
  watchPage,
  whenHydrated,
} from "../layout/shell.ts";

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
const fieldOf = async <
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

const layoutOf = (page: Page) => page.getByRole("group", { name: "Layout" });

const expectView = async (page: Page, view: "Board" | "List" | "Triage") => {
  await expect(
    layoutOf(page).getByRole("button", { name: view }),
  ).toHaveAttribute("aria-pressed", "true");
  await expectNoHorizontalOverflow(page);
};

/** The `data-goal-id` of the focused element: the task link J and K move to. */
const focusedTaskOf = (page: Page) =>
  page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.dataset.goalId
      : undefined,
  );

/** Files a task from the create line with Enter; the line clears once the Node took it. */
const fileTask = async (page: Page, title: string) => {
  const create = page.getByRole("textbox", { name: "New task" });
  await create.fill(title);
  await create.press("Enter");
  await expect(taskLink(page, title)).toBeVisible();
  await expect(create).toHaveValue("");
};

/** The id of a task once the Node lists it. */
const filedIdOf = async (stack: Bare, workspaceId: string, title: string) => {
  await expect.poll(() => taskIdOf(stack, workspaceId, title)).toBeDefined();
  const taskId = await taskIdOf(stack, workspaceId, title);
  if (taskId === undefined) throw new Error("The Node holds no new task.");
  return taskId;
};

/** Waits for the drawer's read of the task's text: Edit text and E wait for it. */
const expectTextRead = async (drawer: Locator) => {
  await expect(drawer.getByText("Loading the task's text…")).toHaveCount(0);
};

/** Moves the task to a newer revision from outside the page, as another client would. */
const changeElsewhere = async (stack: Bare, taskId: string, tag: string) => {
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
const hold = async (page: Page, method: string) => {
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
const fileElsewhere = async (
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
const countOf = async (stack: Bare, workspaceId: string, title: string) => {
  const { items } = await stack.node.client.listBoardTasks(
    { limit: 50, workspaceId },
    options(`task_board_count_${String(Date.now())}`),
  );
  return items.filter((task) => task.title === title).length;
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
          ...(await layoutOf(page).getByRole("button").all()),
          page.getByRole("textbox", { name: "New task" }),
          page.getByRole("combobox", { name: "New task priority" }),
          page.getByRole("button", { name: "Add to backlog" }),
          page.getByRole("searchbox", { name: "Search tasks" }),
        ]);

        // C focuses the create line; Enter files the task in Triage.
        await page.keyboard.press("c");
        const create = page.getByRole("textbox", { name: "New task" });
        await expect(create).toBeFocused();
        await fileTask(page, title);
        await expect(taskLink(laneOf(page, "Triage"), title)).toBeVisible();
        const taskId = await filedIdOf(stack, workspaceId, title);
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
        await expectTextRead(drawer);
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
        const editText = drawer.getByRole("button", { name: /^Edit text/u });
        await expectTextRead(drawer);
        await editText.click();
        await expect(text).toBeFocused();
        await changeElsewhere(stack, taskId, "low");
        const stale = drawer.getByRole("status").filter({
          hasText: "This task changed since you started editing",
        });
        await expect(stale).toBeVisible();
        // Reload waits for the newer text, so it never pairs old text with the new revision.
        const reload = stale.getByRole("button", { name: "Reload it" });
        await expect(reload).not.toHaveAttribute("aria-disabled", "true");
        await reload.click();
        await expect(stale).toHaveCount(0);
        await expect(text).toBeFocused();

        // Esc leaves the editor first and gives the focus back to Edit
        // text, so the drawer's keys still act; the next Esc closes it.
        await page.keyboard.press("Escape");
        await expect(text).toHaveCount(0);
        await expect(drawer).toBeVisible();
        await expect(editText).toBeFocused();
        await page.keyboard.press("s");
        await expect(drawer.locator("[data-goal-action]:focus")).toHaveCount(1);
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();
        await expectNoHorizontalOverflow(page);
        expectQuiet(watched);
      });

      test(`moves, searches, declines, and keeps a refused save (${theme})`, async ({
        page,
      }, info) => {
        test.setTimeout(180_000);
        const { stack, workspaceId } = stackOf();
        const watched = watchPage(page);
        const first = `Sort the ${theme} intake queue on ${info.project.name}`;
        const second = `Close the ${theme} duplicate report on ${info.project.name}`;
        await openTasks(page, stack, theme);
        await page.keyboard.press("c");
        await fileTask(page, first);
        await fileTask(page, second);
        const firstId = await filedIdOf(stack, workspaceId, first);
        const secondId = await filedIdOf(stack, workspaceId, second);
        await page.getByRole("textbox", { name: "New task" }).press("Escape");

        // J and K move the focus down and back up the list.
        await page.keyboard.press("j");
        const top = await focusedTaskOf(page);
        expect(top).toBeDefined();
        await page.keyboard.press("j");
        await expect.poll(() => focusedTaskOf(page)).not.toBe(top);
        await page.keyboard.press("k");
        await expect.poll(() => focusedTaskOf(page)).toBe(top);

        // X declines the focused task in Triage.
        await taskLink(page, first).focus();
        await page.keyboard.press("x");
        await expect
          .poll(async () => fieldOf(stack, firstId, "state"))
          .toBe("cancelled");

        // / searches the titles; F focuses the filters.
        await taskLink(page, second).focus();
        await page.keyboard.press("/");
        const search = page.getByRole("searchbox", { name: "Search tasks" });
        await expect(search).toBeFocused();
        await search.fill(second);
        await expect(taskLink(page, second)).toBeVisible();
        await expect(
          page.getByRole("link").filter({ hasText: /intake queue/u }),
        ).toHaveCount(0);
        await search.blur();
        await page.keyboard.press("f");
        await expect(page.locator("[aria-label='Filters'] :focus")).toHaveCount(
          1,
        );

        // In the drawer: A opens the assignee picker, S focuses the actions.
        await taskLink(page, second).click();
        const drawer = page.getByRole("dialog", { name: "Task" });
        await expect(
          drawer.getByRole("heading", { name: second }),
        ).toBeVisible();
        await expectTextRead(drawer);
        // On a phone the picker is its own sheet over the drawer.
        await page.keyboard.press("a");
        const picker = page.getByRole("listbox", { name: "Assignee" });
        await expect(picker).toBeVisible();
        await settleAnimations(page);
        await expectOverlaysInView(page);
        await page.keyboard.press("Escape");
        await expect(picker).toBeHidden();
        await expect(drawer).toBeVisible();
        const assignee = drawer.locator("[data-goal-assign]");
        await page.keyboard.press("s");
        await expect(drawer.locator("[data-goal-action]:focus")).toHaveCount(1);

        // A Save the Node refuses (the task moved) keeps the draft and says why.
        await page.keyboard.press("e");
        const text = drawer.getByRole("textbox", { name: "Task text" });
        await expect(text).toBeFocused();
        const draft = `${second}\n\nKeep this draft through a refusal.`;
        await text.fill(draft);
        await changeElsewhere(stack, secondId, "conflict");
        await expect(
          drawer.getByRole("status").filter({ hasText: "This task changed" }),
        ).toBeVisible();
        const save = drawer.getByRole("button", { exact: true, name: "Save" });
        await save.click();
        await expect(
          drawer.getByRole("alert").filter({
            hasText: "Someone changed this task since you opened it",
          }),
        ).toBeVisible();
        await expect(text).toHaveValue(draft);
        await expectTouchTargets(page, [
          save,
          drawer.getByRole("button", { exact: true, name: "Cancel" }),
          drawer.getByRole("button", { name: "Reload it" }),
          assignee,
          drawer.getByRole("combobox", { name: "Priority" }),
        ]);
        await expectNoElementOverflow(page);

        // Esc on Save leaves the editor, not the drawer.
        await save.focus();
        await page.keyboard.press("Escape");
        await expect(text).toHaveCount(0);
        await expect(drawer).toBeVisible();
        await expect(
          drawer.getByRole("button", { name: /^Edit text/u }),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();
        // The refusal is the answer under test: the browser logs the refused
        // request, the page logs nothing else and nothing else fails. The
        // HTTP status is the Node's to pick, so the check names the operation.
        expect(
          watched.errors.filter(
            (error) => !error.includes("Failed to load resource"),
          ),
        ).toEqual([]);
        expect(watched.failed).toHaveLength(1);
        expect(watched.failed[0]).toMatch(/^board\.task\.update \d{3}$/u);
      });
    });

    // Each step below lost what the person typed before this change; soft
    // checks let one run show every one of them.
    test("keeps the person's text through slow answers and task moves", async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      const { stack, workspaceId } = stackOf();
      const watched = watchPage(page);
      const tag = info.project.name.replaceAll(/[^a-z0-9]/gu, "_");
      const first = `Reconcile the ${tag} ledger export ${"with every regional total ".repeat(4).trim()}`;
      const longText = `${first}\n\nKeep the whole first line.`;
      expect(first.length).toBeGreaterThan(120);
      const long = await fileElsewhere(stack, workspaceId, {
        tag: `long_${tag}`,
        text: longText,
      });
      const dependent = await fileElsewhere(stack, workspaceId, {
        needs: [long.id],
        tag: `dep_${tag}`,
        text: `Ship the ${tag} ledger summary`,
      });
      await openTasks(page, stack, "light");

      // A second Enter while the first create waits sends nothing, and the
      // next draft typed meanwhile stays once the first answer comes.
      const creates = await hold(page, "board.task.create");
      await page.keyboard.press("c");
      const create = page.getByRole("textbox", { name: "New task" });
      const quick = `File the ${tag} audit once`;
      await create.fill(quick);
      await create.press("Enter");
      await create.press("Enter");
      const next = `The next ${tag} draft`;
      await create.fill(next);
      await creates.release();
      await expect(taskLink(page, quick).first()).toBeVisible();
      await expect.soft(taskLink(page, quick)).toHaveCount(1);
      await expect.soft(create).toHaveValue(next);
      expect.soft(creates.seen).toHaveLength(1);
      expect.soft(await countOf(stack, workspaceId, quick)).toBe(1);
      await create.fill("");
      await create.press("Escape");

      // E opens the exact text, not the title cut to 120 characters.
      await taskLink(page, long.title).click();
      const drawer = page.getByRole("dialog", { name: "Task" });
      const longHeading = drawer.getByRole("heading", { name: long.title });
      await expect(longHeading).toBeVisible();
      await expectTextRead(drawer);
      await page.keyboard.press("e");
      const text = drawer.getByRole("textbox", { name: "Task text" });
      await expect(text).toBeFocused();
      await expect.soft(text).toHaveValue(longText);

      // E with Save focused keeps the open draft.
      const draft = `${longText}\nA line for the ${tag} review.`;
      await text.fill(draft);
      const save = drawer.getByRole("button", { exact: true, name: "Save" });
      await save.focus();
      await page.keyboard.press("e");
      await expect.soft(text).toHaveValue(draft);
      await text.fill(draft);

      // While a Save waits, the text holds: a key typed then is not lost
      // when the answer closes the editor.
      const updates = await hold(page, "board.task.update");
      await save.click();
      await expect(
        drawer.getByRole("button", { name: "Saving…" }),
      ).toBeVisible();
      await text.press("End");
      await page.keyboard.type(" and more");
      await expect.soft(text).toHaveValue(draft);
      await updates.release();
      await expect(text).toHaveCount(0);
      await expect
        .poll(async () => fieldOf(stack, long.id, "text"))
        .toBe(draft);

      // A to B and back to A: the draft left on A does not come back.
      await expectTextRead(drawer);
      await page.keyboard.press("e");
      await expect(text).toBeFocused();
      await text.fill(`${draft}\nA draft left behind.`);
      await taskLink(drawer, dependent.title).click();
      await expect(
        drawer.getByRole("heading", { name: dependent.title }),
      ).toBeVisible();
      await page.goBack();
      await expect(longHeading).toBeVisible();
      await expect.soft(text).toHaveCount(0);
      expectQuiet(watched);
    });

    // Before this change the first Save's refusal landed in the second
    // editor; soft checks let one run show each step.
    test("a late answer to an earlier Save never settles the next one", async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      const { stack, workspaceId } = stackOf();
      const watched = watchPage(page);
      const tag = info.project.name.replaceAll(/[^a-z0-9]/gu, "_");
      const task = await fileElsewhere(stack, workspaceId, {
        tag: `late_${tag}`,
        text: `Tidy the ${tag} release checklist`,
      });
      const updates: Route[] = [];
      await page.route("**/panel/api/operations", async (route) => {
        if (operationOf(route)?.method === "board.task.update")
          updates.push(route);
        else await route.fallback();
      });
      await openTasks(page, stack, "light");
      await taskLink(page, task.title).click();
      const drawer = page.getByRole("dialog", { name: "Task" });
      await expect(
        drawer.getByRole("heading", { name: task.title }),
      ).toBeVisible();
      await expectTextRead(drawer);
      await page.keyboard.press("e");
      const text = drawer.getByRole("textbox", { name: "Task text" });
      await expect(text).toBeFocused();
      await text.fill(`${task.title}\n\nThe first save.`);
      const save = drawer.getByRole("button", { exact: true, name: "Save" });
      await save.click();

      // While it waits, the editor says why the text holds and what Close does.
      await expect
        .soft(drawer.getByRole("status").filter({ hasText: "Saving…" }))
        .toContainText("Close leaves the save running");
      await page.keyboard.press("Escape");
      await expect(text).toHaveCount(0);

      // The same task again, a second Save, then the first one's refusal.
      await page.keyboard.press("e");
      await expect(text).toBeFocused();
      const second = `${task.title}\n\nThe second save.`;
      await text.fill(second);
      await save.click();
      await expect.poll(() => updates.length).toBe(2);
      const [first, next] = updates;
      if (first === undefined || next === undefined)
        throw new Error("The page sent no second Save.");
      await refuse(first, operationOf(first)?.messageId, {
        code: "board_revision_conflict",
        message: "The task moved.",
        status: 409,
      });
      await expect
        .soft(
          drawer
            .getByRole("alert")
            .filter({ hasText: "Your earlier save was refused" }),
        )
        .toBeVisible();
      await expect
        .soft(drawer.getByRole("button", { name: "Saving…" }))
        .toBeVisible();
      await expect.soft(text).toHaveValue(second);
      await expect.soft(text).toHaveJSProperty("readOnly", true);

      // The second Save's own answer closes its editor.
      await next.fallback();
      await expect(text).toHaveCount(0);
      await expect
        .poll(async () => fieldOf(stack, task.id, "text"))
        .toBe(second);
      expect(
        watched.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
      expect(watched.failed).toEqual(["board.task.update 409"]);
    });

    // The Node commits the assignment but its answer never reaches the page.
    test("a filed task whose assignment went unanswered keeps its link and retries the same assignment", async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      const { stack, workspaceId } = stackOf();
      const watched = watchPage(page);
      const tag = info.project.name.replaceAll(/[^a-z0-9]/gu, "_");
      const title = `Rotate the ${tag} signing keys`;
      const assigns: unknown[] = [];
      const answers = { lost: true };
      await page.route("**/panel/api/operations", async (route) => {
        const operation = operationOf(route);
        if (operation?.method !== "board.task.assign") {
          await route.fallback();
          return;
        }
        assigns.push(operation.parameters);
        if (!answers.lost) {
          await route.fallback();
          return;
        }
        await route.fetch();
        await route.abort();
      });
      await openTasks(page, stack, "light");
      // The picker's search takes the focus with its first option
      // highlighted; Enter picks it, at every width.
      await page.getByRole("button", { name: "Assignee: any" }).click();
      await expect(
        page
          .getByRole("listbox", { name: "Assignee" })
          .getByRole("option")
          .first(),
      ).toHaveAttribute("aria-selected", "true");
      await settleAnimations(page);
      await expectOverlaysInView(page);
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: /^Assignee: (?!any)/u }),
      ).toBeVisible();

      const create = page.getByRole("textbox", { name: "New task" });
      await create.fill(title);
      await create.press("Enter");
      const notice = page
        .getByRole("alert")
        .filter({ hasText: "its assignment" });
      await expect(notice.getByRole("link", { name: title })).toBeVisible();
      await expect(create).toHaveValue("");

      // Retry sends the same assignment under its first command id.
      answers.lost = false;
      await notice
        .getByRole("button", { name: "Retry the assignment" })
        .click();
      await expect(notice).toHaveCount(0);
      expect(assigns).toHaveLength(2);
      expect(assigns[1]).toEqual(assigns[0]);
      expect(await countOf(stack, workspaceId, title)).toBe(1);
      const taskId = await filedIdOf(stack, workspaceId, title);
      expect(await fieldOf(stack, taskId, "personAssignee")).toBe(
        "actor_local_user",
      );
      expect(
        watched.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
      expect(watched.failed).toEqual([]);
    });

    // A lane past the window holds the rows near the viewport, never the
    // whole lane, and J walks every task in order across the window's edge.
    test("J and K walk a lane longer than the window", async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      const { stack } = stackOf();
      const watched = watchPage(page);
      const tag = info.project.name.replaceAll(/[^a-z0-9]/gu, "_");
      const { docs } = stack.seeded;
      const shelves = await workspaceOf(stack.node.client, docs.projectId);
      const total = 60;
      // One at a time: the Node's API takes a bounded number at once.
      await Array.from({ length: total }).reduce<Promise<unknown>>(
        async (previous, _, index) => {
          await previous;
          return fileElsewhere(stack, shelves, {
            tag: `shelf_${tag}_${String(index)}`,
            text: `Check the ${tag} archive shelf ${String(index)}`,
          });
        },
        Promise.resolve(),
      );
      await openTasks(page, stack, "light");
      await page.goto(
        workspaceUrl(stack, docs.home, `/tasks?project=${docs.projectId}`),
      );
      await whenHydrated(page);
      const lane = laneOf(page, "Backlog");
      await expect(
        page.getByRole("heading", { name: `Backlog, ${String(total)}` }),
      ).toBeVisible();
      await expect
        .poll(() => lane.locator("[data-goal-id]").count())
        .toBeLessThan(total);

      const walked: (string | undefined)[] = [];
      await Array.from({ length: total }).reduce(async (previous) => {
        await previous;
        await page.keyboard.press("j");
        walked.push(await focusedTaskOf(page));
      }, Promise.resolve());
      expect(new Set(walked).size).toBe(total);
      await expect(page.locator(":focus")).toBeInViewport();
      await page.keyboard.press("k");
      await expect.poll(() => focusedTaskOf(page)).toBe(walked.at(-2));
      expectQuiet(watched);
    });
  },
);
