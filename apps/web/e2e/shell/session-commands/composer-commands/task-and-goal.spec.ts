import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../../codex/faked.ts";
import { expectLayoutHolds } from "../../layout/layout.ts";
import {
  composer,
  expectQuiet,
  openIn,
  ownWords,
  projectUrl,
  seededOf,
  watchPage,
} from "../../layout/shell.ts";

import { openSession } from "./shared.ts";

/** The methods of the Node requests the page sent, in order. */
const sentMethods = (page: Page) => {
  const methods: string[] = [];
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation !== undefined) methods.push(operation.method);
  });
  return methods;
};

test.describe(
  "Maia's /task and /goal in a chat",
  { tag: "@flow:session-commands" },
  () => {
    test("/goal opens the Session's goal sheet with its text and never adds a task", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const methods = sentMethods(page);
      await openSession(page, "main", { offerFor: 30_000 });
      const goal = [
        "Ship the release notes for the board rename, with every link checked",
        "and each page that names the Tasks page read once more by a person,",
        "then hand the draft to the reviewer before the end of the day.",
      ].join("\n");
      await composer(page).fill(`/goal ${goal}`);
      await page.getByRole("button", { name: "Send message" }).click();
      const sheet = page.getByRole("form", { name: /^(Set|Edit) the goal$/u });
      await expect(sheet.getByRole("textbox", { name: "Goal" })).toHaveValue(
        goal,
      );
      await expect(sheet.getByRole("textbox", { name: "Goal" })).toBeFocused();
      await expect(composer(page)).toHaveValue("");
      await expectLayoutHolds(page);
      await sheet.getByRole("button", { name: "Cancel" }).click();
      await expect(sheet).toHaveCount(0);
      expect(methods).not.toContain("board.task.create");
      expect(methods).not.toContain("goal.set");
      expectQuiet(watched);
    });

    test("/task adds a task to the Project's board and opens the Tasks page", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const methods = sentMethods(page);
      const { projects } = await seededOf();
      await openIn(page, await projectUrl("docs"));
      const title = ownWords("Proofread the Tasks page");
      await composer(page).fill(`/task ${title}`);
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(page).toHaveURL(
        new RegExp(`/tasks\\?project=${projects.docs}$`, "u"),
      );
      await expect(
        page.getByRole("link").filter({ hasText: title }),
      ).toHaveCount(1, { timeout: 15_000 });
      expect(methods).toContain("board.task.create");
      expectQuiet(watched);
    });
  },
);
