import { expect, type Page, test } from "@playwright/test";

import { answer, operationOf } from "../../../codex/faked.ts";
import { expectLayoutHolds } from "../../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  watchPage,
} from "../../layout/shell.ts";

import {
  REPOSITORY,
  sessionTab,
  shoot,
  tabPanel,
  tabSession,
} from "./tab-steps.ts";

/**
 * The Session tab's Ship action on a worktree Session of the seeded Node. The
 * test Node has no code-host sign-in, so the spec fakes the Node's ship
 * preview and confirmation over the page, and a Session the Node cannot ship
 * says why.
 */

const SHIP_AT = "2026-12-07T10:00:00.000Z";

/** The Node's ship preview and confirmation for `session`, laid over the page: the test Node has no code-host sign-in. */
const layShip = (
  page: Page,
  session: {
    readonly id: string;
    readonly worktree?: { readonly branch: string };
  },
  sent: string[],
) => {
  const branch = session.worktree?.branch ?? "";
  const preview = (commandId: string) => ({
    body: "",
    branch,
    commandId,
    commit: {
      author: { email: "1+octo@users.noreply.github.com", name: "Octo" },
      message: "Ship the Session tab",
    },
    deletions: 1,
    draft: false,
    files: [
      { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
    ],
    headRevision: "a".repeat(40),
    inputDigest: "d".repeat(64),
    insertions: 3,
    message: "Ship the Session tab",
    method: "session.git.ship.preview",
    proof: "p".repeat(43),
    pullRequest: { action: "create", base: "main" },
    push: { branch, commits: 1, repository: REPOSITORY },
    sessionId: session.id,
    title: "Ship the Session tab",
    totalFiles: 1,
    tree: "c".repeat(40),
    validUntil: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  return page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    const method = operation?.method ?? "";
    if (!method.startsWith("session.git.ship.")) {
      await route.fallback();
      return;
    }
    sent.push(method);
    /** A Node echoes the command ID each request sent. */
    const parameters = operation?.parameters;
    const commandId =
      typeof parameters === "object" && parameters !== null
        ? String(Reflect.get(parameters, "commandId"))
        : "";
    await answer(
      route,
      operation?.messageId,
      method === "session.git.ship.preview"
        ? preview(commandId)
        : {
            branch,
            commandId,
            committed: true,
            delivery: "new",
            method: "session.git.ship.confirm",
            pullRequest: {
              action: "created",
              number: 7,
              url: `https://github.com/${REPOSITORY}/pull/7`,
            },
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "1",
              commandId,
              createdAt: SHIP_AT,
              eventCursor: "1",
              method: "session.git.ship.confirm",
              receiptId: "receipt_web_ship",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: session.id, type: "session" },
              updatedAt: SHIP_AT,
            },
            repository: REPOSITORY,
            revision: "e".repeat(40),
            sessionId: session.id,
          },
    );
  });
};

/** The Session tab's Branch section: a phone opens the panel's sheet; a wider screen shows the pinned tab on load. */
const branchSection = async (page: Page) => {
  if (test.info().project.name === "mobile")
    await page.getByRole("button", { name: "Show Session details" }).click();
  await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
  return tabPanel(page).getByRole("region", { name: "Branch" });
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "the Session tab's Branch section",
  { tag: "@flow:session-tab" },
  () => {
    test("Ship shows the Node's preview, ships once on Confirm and shows the pull request", async ({
      page,
    }) => {
      test.skip(
        !["desktop", "mobile"].includes(test.info().project.name),
        "Desktop and the phone width cover the dock and the sheet.",
      );
      const guards = watchPage(page);
      const session = await tabSession(page);
      const sent: string[] = [];
      await layShip(page, session, sent);
      await openIn(page, await projectUrl("docs", `/s/${session.id}`));
      const branch = await branchSection(page);

      await branch.getByRole("button", { name: "Ship" }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText(
        `Ship ${session.worktree?.branch ?? ""}?`,
      );
      await expect(dialog).toContainText(
        "It commits 1 file (+3 −1) as “Ship the Session tab” by Octo",
      );
      await expect(dialog).toContainText(
        "opens a pull request into main titled “Ship the Session tab”",
      );
      expect(sent).toEqual(["session.git.ship.preview"]);
      await expectLayoutHolds(page);
      await shoot(page, `session-ship-preview-${test.info().project.name}`);

      await dialog.getByRole("button", { name: "Ship" }).click();
      await expect(dialog).toBeHidden();
      await expect(branch.getByRole("status")).toHaveText(
        `Shipped: pull request #7 created, https://github.com/${REPOSITORY}/pull/7. Receipt receipt_web_ship.`,
      );
      expect(sent).toEqual([
        "session.git.ship.preview",
        "session.git.ship.confirm",
      ]);
      await shoot(page, `session-ship-done-${test.info().project.name}`);
      expectQuiet(guards);
    });

    test("Ship on a Session the Node cannot ship says why and ships nothing", async ({
      page,
    }) => {
      test.skip(
        !["desktop", "mobile"].includes(test.info().project.name),
        "Desktop and the phone width cover the dock and the sheet.",
      );
      const session = await tabSession(page);
      await openIn(page, await projectUrl("docs", `/s/${session.id}`));
      const branch = await branchSection(page);
      // The test Node's worktree has no github.com remote and no code-host sign-in: it refuses.
      await branch.getByRole("button", { name: "Ship" }).click();
      await expect(branch.getByRole("alert")).toBeVisible();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(branch.getByRole("button", { name: "Ship" })).toBeEnabled();
      await shoot(page, `session-ship-refused-${test.info().project.name}`);
    });
  },
);
