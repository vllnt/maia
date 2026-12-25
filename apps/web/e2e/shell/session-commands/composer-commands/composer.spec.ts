import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../../codex/faked.ts";
import { expectLayoutHolds } from "../../layout/layout.ts";
import {
  composer,
  expectNoSeriousViolations,
  expectQuiet,
  expectTouchTargets,
  shotOf,
  watchPage,
} from "../../layout/shell.ts";

import {
  commandBar,
  methodsOf,
  type Node,
  openSession,
  OPERATION_ID,
} from "./shared.ts";

/** The `turn.send` texts the page sent. */
const sentTurns = (page: Page) => {
  const texts: string[] = [];
  page.on("request", (request) => {
    const operation = requestedOperation(request);
    if (operation?.method !== "turn.send") return;
    const input: unknown =
      typeof operation.parameters === "object" && operation.parameters !== null
        ? Reflect.get(operation.parameters, "input")
        : undefined;
    const text: unknown =
      typeof input === "object" && input !== null
        ? Reflect.get(input, "text")
        : undefined;
    if (typeof text === "string") texts.push(text);
  });
  return texts;
};

test.describe(
  "a Session's executor commands in the composer",
  { tag: "@flow:session-commands" },
  () => {
    test("on a touch screen, the header's controls and a message's More take a finger", async ({
      page,
    }, info) => {
      test.skip(
        info.project.name === "desktop",
        "A mouse keeps the compact sizes.",
      );
      const watched = watchPage(page);
      await openSession(page, "main", { offerFor: 30_000 });
      const more = page
        .getByRole("button", { name: "More message actions" })
        .first();
      await more.focus();
      await expect(more).toBeVisible();
      await expectTouchTargets(page, [
        page.getByRole("button", { name: "Snooze" }),
        page.getByRole("button", { exact: true, name: "Archive" }),
        page.getByRole("button", { name: "Find in Session" }),
        page.getByRole("heading", { level: 1 }).getByRole("button"),
        page.getByRole("button", { name: "Compact context" }),
        page.getByRole("link", { name: /^Back to /u }),
        page
          .getByRole("button", { name: "Show the panel" })
          .or(page.getByRole("button", { name: "Show Session details" }))
          .filter({ visible: true }),
        more,
      ]);
      await expectLayoutHolds(page);
      expectQuiet(watched);
    });

    test("the menu lists Maia's commands, then the executor's by class, with /goal once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/");
      const menu = page.getByRole("listbox", { name: "Commands" });
      await expect(menu).toBeVisible();
      const executor = menu.getByRole("group", { name: "Codex CLI" });
      await expect(executor.getByRole("option")).toHaveText([
        /^\/compact/u,
        /^\/review/u,
        /^\/cd/u,
        /^\/logout/u,
        /^\/mcp/u,
        /^\/permissions/u,
      ]);
      await expect(
        menu.getByRole("option").filter({ hasText: /^\/goal/u }),
      ).toHaveCount(1);
      await expect(
        executor.getByRole("option").filter({ hasText: "/goal" }),
      ).toHaveCount(0);
      const logout = executor
        .getByRole("option")
        .filter({ hasText: "/logout" });
      await expect(logout).toHaveAttribute("aria-disabled", "true");
      await expect(logout).toContainText(
        "Sign in from Settings › CLIs and accounts.",
      );
      await expect(menu).not.toContainText(OPERATION_ID);
      // The check covers the conversation, where the menu and the confirmation live.
      await expectNoSeriousViolations(page, "main");
      await expectLayoutHolds(page);
      await logout.scrollIntoViewIfNeeded();
      await shotOf(page, "session-commands-menu", "light");
      expectQuiet(watched);
    });

    test("a typed mutating command asks over the composer; Esc cancels, Run sends it once", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const turns = sentTurns(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/compact keep the tests");
      await expect(
        page.getByRole("status").filter({ hasText: "Send /compact alone" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      const line = "/compact";
      await composer(page).fill(line);
      await composer(page).press("Enter");
      const bar = commandBar(page, line);
      await expect(bar).toContainText("It runs as the next turn");
      const run = bar.getByRole("button", { exact: true, name: "Run" });
      await expect(run).toBeFocused();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expectNoSeriousViolations(page, "main");
      await expectLayoutHolds(page);
      await shotOf(page, "session-commands-confirm", "light");
      await run.press("Escape");
      await expect(bar).toHaveCount(0);
      await expect(composer(page)).toHaveValue(line);
      await expect(composer(page)).toBeFocused();

      await composer(page).press("Enter");
      await commandBar(page, line)
        .getByRole("button", { exact: true, name: "Run" })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "sent" }),
      ).toContainText(`${line} sent. It runs as the next turn.`);
      await expect(composer(page)).toHaveValue("");
      await expect(composer(page)).toBeFocused();
      const previews = fake
        .calls()
        .filter(({ method }) => method === "session.command.preview");
      const confirms = fake
        .calls()
        .filter(({ method }) => method === "session.command.confirm");
      expect(confirms).toHaveLength(1);
      expect(confirms[0]?.parameters.commandId).toBe(
        previews.at(-1)?.parameters.commandId,
      );
      expect(previews.at(-1)?.parameters).toMatchObject({
        command: "compact",
      });
      expect(previews.at(-1)?.parameters.arguments).toBeUndefined();
      expect(turns).toEqual([]);
      expectQuiet(watched);
    });

    test("a command that reads runs at once with a status line", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/review");
      await page.getByRole("button", { name: "Send message" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "/review sent." }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { exact: true, name: "Run" }),
      ).toHaveCount(0);
      await expect(composer(page)).toHaveValue("");
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });

    test("a second press while a command is on its way sends nothing", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const node: Node = { offerFor: 30_000, previewAfter: 800 };
      const fake = await openSession(page, "main", node);
      await composer(page).fill("/review the tests");
      await composer(page).press("Enter");
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await composer(page).press("Enter");
      await expect(
        page.getByRole("status").filter({ hasText: "/review the tests sent." }),
      ).toBeVisible();
      const compact = page.getByRole("button", { name: "Compact context" });
      await compact.dblclick();
      await expect(compact).toBeDisabled();
      await expect(
        commandBar(page, "/compact").getByRole("button", {
          exact: true,
          name: "Run",
        }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
        "session.command.preview",
      ]);
      expectQuiet(watched);
    });

    test("a refused command holds Send and says what to do instead", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      await composer(page).fill("/logout");
      await expect(
        page.getByRole("status").filter({ hasText: "Sign in from Settings" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Send message" }),
      ).toBeDisabled();
      await composer(page).press("Enter");
      await composer(page).press("Escape");
      await composer(page).press("Enter");
      expect(methodsOf(fake.calls())).toEqual([]);
      await expect(composer(page)).toHaveValue("/logout");
      expectQuiet(watched);
    });

    test("Compact context in the header asks the same way", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const fake = await openSession(page, "main", { offerFor: 30_000 });
      const button = page.getByRole("button", { name: "Compact context" });
      await expect(page.getByText("Loading the transcript…")).toHaveCount(0);
      await expectLayoutHolds(page);
      await shotOf(page, "session-commands-compact-button", "light");
      await button.click();
      const bar = commandBar(page, "/compact");
      await expect(bar).toBeVisible();
      await bar.getByRole("button", { exact: true, name: "Run" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "/compact sent." }),
      ).toBeVisible();
      expect(methodsOf(fake.calls())).toEqual([
        "session.command.preview",
        "session.command.confirm",
      ]);
      expectQuiet(watched);
    });
  },
);
