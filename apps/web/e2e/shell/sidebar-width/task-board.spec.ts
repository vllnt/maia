import { expect, test } from "@playwright/test";

import { workspaceUrl } from "../../stack/stack.ts";
import {
  expectNoElementOverflow,
  expectOverlaysInView,
} from "../layout/layout.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  expectTouchTargets,
  settleAnimations,
  THEMES,
  watchPage,
  whenHydrated,
} from "../layout/shell.ts";

import {
  changeElsewhere,
  expectTextRead,
  expectView,
  fieldOf,
  filedIdOf,
  fileElsewhere,
  fileTask,
  focusedTaskOf,
  laneOf,
  layoutOf,
  LONG_TEXT,
  openTasks,
  taskLink,
  useStack,
  workspaceOf,
} from "./task-board/board-steps.ts";

/**
 * The Tasks page by key, on its own Node (`startBareStack`) so the shared
 * seed's tasks stay as they are: `V` cycles List, Board and Triage, `C`
 * files a new task in Triage, `P` then `1` sets it urgent, `Y` in Triage
 * accepts it, and `E` in its drawer edits its text at the revision it read,
 * with the update in its activity log. A change made elsewhere while the
 * editor is open shows the reload hint. Each theme drives its own tasks.
 */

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
