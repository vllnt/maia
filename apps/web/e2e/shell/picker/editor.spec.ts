import { expect, test } from "@playwright/test";

import { fakeEditor } from "../../codex/faked/session-commands.ts";
import { idOf } from "../../seed/seed.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  isMobile,
  openIn,
  projectUrl,
  seededOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * Open in editor over a faked `editor.list` and `editor.open`: the test Node
 * opens no window on the machine that runs the suite, so the spec checks the
 * request each control sends. Every other request reaches the Node.
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "Open a Session's worktree in an editor",
  { tag: "@flow:open-in-editor" },
  () => {
    test("the header button, the picker and the shortcut each open the Session, and the picked editor is kept", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await fakeEditor(page);
      const sessionId = idOf(await seededOf(), "review");
      await openIn(page, await projectUrl("web", `/s/${sessionId}`));
      const open = page.getByRole("button", {
        exact: true,
        name: "Open in editor",
      });
      // A phone is not the Node's machine: the header leaves the button out below 480 px.
      if (isMobile(page)) {
        await expect(open).toBeHidden();
        await expectNoHorizontalOverflow(page);
        expectQuiet(watched);
        return;
      }
      await expect(open).toBeVisible();
      await open.click();
      await expect.poll(() => fake.opens().length).toBe(1);
      expect(fake.opens()[0]).toMatchObject({ sessionId });
      expect(fake.opens()[0]).not.toHaveProperty("editorId");
      await page.getByRole("button", { name: "Choose an editor" }).click();
      await page.getByRole("menuitem", { name: "Example Editor" }).click();
      await expect.poll(() => fake.opens().length).toBe(2);
      expect(fake.opens()[1]).toMatchObject({
        editorId: "com.example.editor",
        sessionId,
      });
      // The shortcut presses the header's button: the editor picked last opens.
      await page.keyboard.press("ControlOrMeta+Shift+O");
      await expect.poll(() => fake.opens().length).toBe(3);
      expect(fake.opens()[2]).toMatchObject({
        editorId: "com.example.editor",
        sessionId,
      });
      await expectNoHorizontalOverflow(page);
      expectQuiet(watched);
    });
  },
);
