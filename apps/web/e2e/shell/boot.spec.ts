import { expect, type Page, test } from "@playwright/test";

import { inProject, watchErrors } from "./shell.ts";

/**
 * A shell's window whose Node could not start (D-381: the shared UI draws
 * it). The page runs as a shell's window: the mark a shell sets, and a
 * bridge whose Node lifecycle answers `failed` with `install_failed`. The
 * screen says one plain sentence, offers Try again and Copy details, keeps
 * the commands folded in the details, and Try again asks the shell to
 * start the Node again.
 */
const installFailingShell = () => {
  const calls: string[] = [];
  Reflect.set(globalThis, "__shellCalls", calls);
  const failed = {
    profile: "work",
    reason: "install_failed",
    state: "failed",
  };
  const invoke = (command: string) => {
    calls.push(command);
    if (
      command === "node_lifecycle_status" ||
      command === "node_lifecycle_start"
    )
      return Promise.resolve(failed);
    if (command === "shell_capabilities")
      return Promise.resolve({
        nodeService: true,
        nodeServiceInstalled: false,
        schemaVersion: "maia.desktop-shell/capabilities/v1",
      });
    return Promise.reject(new Error(`command ${command} not found`));
  };
  const callbacks = { next: 0 };
  Reflect.set(globalThis, "__TAURI_INTERNALS__", {
    invoke,
    transformCallback: () => {
      callbacks.next += 1;
      return callbacks.next;
    },
  });
};

const startsOf = (page: Page) =>
  page.evaluate(() => {
    const calls: unknown = Reflect.get(globalThis, "__shellCalls");
    return Array.isArray(calls)
      ? calls.filter((call) => call === "node_lifecycle_start").length
      : 0;
  });

test.describe(
  "a shell whose Node could not start",
  { tag: "@flow:host-node-failed" },
  () => {
    test("says why in one sentence, offers Try again and Copy details, and shows no command", async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.addInitScript(installFailingShell);
      await page.clock.install();
      await page.goto(await inProject("web"));
      const panel = page.getByTestId("boot-panel");
      await expect(
        panel.getByRole("status").filter({
          hasText: "Maia could not finish setting up on this computer.",
        }),
      ).toBeVisible();
      const again = panel.getByRole("button", { name: "Try again" });
      await expect(again).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "Copy details" }),
      ).toBeVisible();
      // The commands for technical people stay folded in the details.
      await expect(panel.getByText(/maia-node/u)).toBeHidden();
      await panel.getByText("Details", { exact: true }).click();
      await expect(
        panel.getByText(/maia-node --desktop --profile work/u),
      ).toBeVisible();
      const before = await startsOf(page);
      // The page asks for a start at most once per 5 s, and it asked once at boot.
      await page.clock.runFor(5100);
      await again.click();
      await expect.poll(() => startsOf(page)).toBeGreaterThan(before);
      const box = await again.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      const width = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(width, "no sideways scroll").toBeLessThanOrEqual(0);
      expect(errors, "console errors").toEqual([]);
    });
  },
);
