import { expect, type Route, test } from "@playwright/test";

import { operationOf, refuse } from "../../../codex/faked.ts";
import { expectOverlaysInView } from "../../layout/layout.ts";
import {
  expectQuiet,
  settleAnimations,
  watchPage,
} from "../../layout/shell.ts";

import {
  countOf,
  expectTextRead,
  fieldOf,
  filedIdOf,
  fileElsewhere,
  hold,
  openTasks,
  taskLink,
  useStack,
} from "./board-steps.ts";

/**
 * What the Tasks page keeps when the Node's answers are slow, late or lost,
 * on its own Node (`startBareStack`) like the keys spec: the person's text
 * stays, a late refusal never settles the next Save, and a lost assignment
 * keeps its link and retries the same one.
 */

test.describe(
  "Tasks on a fresh Node when answers are slow, late or lost",
  { tag: "@flow:task-board" },
  () => {
    test.describe.configure({ mode: "serial" });
    const stackOf = useStack();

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
  },
);
