import { expect, type Page, test } from "@playwright/test";

import { expectQuiet, inProject, watchPage } from "../layout/shell.ts";
import {
  openAsShell,
  type ReadyUpdate,
  updatesOf,
} from "../layout/shell-host.ts";

/**
 * The update card of a shell's window (D-416 tier 3): the shell holds a
 * newer Maia ready and the card names it. The page runs as a shell's
 * window (`shell-host.ts`), whose stand-in bridge records each update
 * command the page sends. The run's Node holds a Session that waits for an
 * approval, so `node.update.status` reports it busy: the card says a
 * restart would interrupt it and offers Update when idle.
 */
const card = (page: Page) => page.getByRole("status", { name: "Update" });

const openWithUpdate = async (page: Page, update: ReadyUpdate) => {
  await openAsShell(page, await inProject("web"), { update });
  await expect(card(page)).toContainText(`Maia ${update.version} is ready`);
};

test.describe("the update card", { tag: "@flow:shell-update" }, () => {
  test("on a busy Node, says a Session would be interrupted, and Update when idle asks the shell to wait", async ({
    page,
  }) => {
    const watched = watchPage(page);
    await openWithUpdate(page, {
      applied: "waiting_for_idle",
      version: "2.0.0",
    });
    await expect(card(page)).toContainText(
      "A Session is working. Restarting now would interrupt it.",
    );
    await expect(
      card(page).getByRole("button", { name: "Restart to update" }),
    ).toHaveCount(0);
    await card(page).getByRole("button", { name: "Update when idle" }).click();
    await expect(card(page)).toContainText(
      "Maia restarts to update once no Session is working.",
    );
    expect(await updatesOf(page)).toEqual([
      ["page_busy_set", { busy: true }],
      ["shell_update_apply", { when: "idle" }],
    ]);
    await card(page).getByRole("button", { name: "Later" }).click();
    await expect(card(page)).toHaveCount(0);
    expectQuiet(watched);
  });

  test("a failed install says the app keeps its version, and Later hides the card", async ({
    page,
  }) => {
    const watched = watchPage(page);
    await openWithUpdate(page, { applied: "refused", version: "2.0.0" });
    await card(page).getByRole("button", { name: "Update when idle" }).click();
    await expect(card(page)).toContainText(
      "The update did not install. Maia keeps this version.",
    );
    await card(page).getByRole("button", { name: "Later" }).click();
    await expect(card(page)).toHaveCount(0);
    expectQuiet(watched);
  });
});
