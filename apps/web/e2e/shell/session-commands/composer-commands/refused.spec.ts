import { expect, test } from "@playwright/test";

import { expectLayoutHolds } from "../../layout/layout.ts";
import { expectQuiet, watchPage } from "../../layout/shell.ts";

import {
  commandBar,
  methodsOf,
  type Node,
  openSession,
  OPERATION_ID,
} from "./shared.ts";

test.describe(
  "a Session command the Node does not run",
  { tag: "@flow:session-commands" },
  () => {
    test("a refused preview says so in plain words", async ({ page }) => {
      const failed = watchPage(page);
      const node: Node = {
        offerFor: 30_000,
        refusePreview: {
          code: "session_command_refused",
          message:
            "The command /compact is refused: use connection.login.start.",
        },
      };
      await openSession(page, "main", node);
      await page.getByRole("button", { name: "Compact context" }).click();
      const alert = page
        .getByRole("alert")
        .filter({ hasText: "/compact did not run." });
      await expect(alert).toContainText(
        "This Session's executor does not take that command now.",
      );
      await expect(alert).not.toContainText(OPERATION_ID);
      await expectLayoutHolds(page);
      // The refusal is the Node's answer under test: the browser logs the
      // refused request, the page itself logs nothing and nothing else fails.
      expect(
        failed.errors.filter(
          (error) => !error.includes("Failed to load resource"),
        ),
      ).toEqual([]);
      expect(failed.failed).toEqual(["session.command.preview 409"]);
    });

    test("an offer that ran out sends nothing and asks again", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const node: Node = { offerFor: 1500 };
      const fake = await openSession(page, "main", node);
      await page.getByRole("button", { name: "Compact context" }).click();
      const bar = commandBar(page, "/compact");
      await expect(
        bar.getByRole("button", { exact: true, name: "Run" }),
      ).toBeVisible();
      // The offer holds 1.5 s: wait it out before Run.
      await page.waitForTimeout(2000);
      await bar.getByRole("button", { exact: true, name: "Run" }).click();
      await expect(bar).toContainText("ran out");
      expect(methodsOf(fake.calls())).toEqual(["session.command.preview"]);
      node.offerFor = 30_000;
      await bar.getByRole("button", { name: "Ask again" }).click();
      await commandBar(page, "/compact")
        .getByRole("button", { exact: true, name: "Run" })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "/compact sent." }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });
  },
);
