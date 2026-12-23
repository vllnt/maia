import { EXECUTOR_IDS, type LocalNodeClient } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_SOURCE } from "../../codex/codex-driver.ts";
import type { BareProject } from "../../seed/seed.ts";
import { runSession } from "../../seed/seed-sessions.ts";
import { options } from "../../seed/seed-steps.ts";
import { type Effort, type Steps, stepsOf } from "../../seed/steps.ts";
import { stopSession } from "../../stack/node.ts";
import {
  freshCode,
  signInUrl,
  type StackOf,
  startBareStack,
  workspaceUrl,
} from "../../stack/stack.ts";
import {
  expectQuiet,
  isMobile,
  rightPanel,
  showPanel,
  watchPage,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * The fewest steps to manage a Session from where it shows: rename, pin,
 * archive (with Undo) and restore from its row and rename from its header;
 * and the Node's own Inbox items, marked done or snoozed. Each describe runs
 * its own Node (`startBareStack`), so the changes never reach the shared
 * seed.
 * Every count is the exact path the test drives (`e2e/seed/steps.ts`) and goes
 * into the report as a `steps` annotation; a touch screen has no hover, so
 * the phone reaches each action through the row's "…" menu.
 */

type Bare = StackOf<Readonly<Record<"docs" | "web", BareProject>>>;

const TITLE = "Fix the login form";
const RENAMED = "Fix the login form on Safari";

/** The Sessions the describe makes: one record, and three that ran a turn and wait in the Inbox. */
type Made = {
  readonly finished: readonly [string, string, string];
  readonly plain: string;
};

const workspaceOf = async (client: LocalNodeClient, projectId: string) => {
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId },
    options("row_actions_workspaces"),
  );
  const [workspace] = items;
  if (workspace === undefined) throw new Error("The Project has no Workspace.");
  return workspace.id;
};

/** A Session to make: the Workspace it sits in, its seed key and its title. */
type MadeSession = {
  readonly key: string;
  readonly title: string;
  readonly workspaceId: string;
};

const create = async (
  client: LocalNodeClient,
  { key, title, workspaceId }: MadeSession,
) => {
  const { session } = await client.createSession(
    {
      commandId: `command_web_row_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId,
    },
    options(`row_${key}`),
  );
  return session;
};

/** A Session that ran one turn on the stand-in Codex and stopped: the Node opens a `finished_session` item for it. */
const finished = async ({ node }: Bare, made: MadeSession) => {
  const { client, root } = node;
  const session = await create(client, made);
  await runSession(
    {
      client,
      id: session.id,
      key: `row_${made.key}`,
      revision: session.revision,
    },
    [`${made.title}: ship it`],
  );
  await stopSession(root, session.id);
  return session.id;
};

const seedRows = async (stack: Bare): Promise<Made> => {
  const workspaceId = await workspaceOf(
    stack.node.client,
    stack.seeded.web.projectId,
  );
  const plain = await create(stack.node.client, {
    key: "plain",
    title: TITLE,
    workspaceId,
  });
  return {
    finished: [
      await finished(stack, {
        key: "done",
        title: "Update the changelog",
        workspaceId,
      }),
      await finished(stack, {
        key: "snooze",
        title: "Bump the lockfile",
        workspaceId,
      }),
      await finished(stack, {
        key: "archive",
        title: "Tidy the README",
        workspaceId,
      }),
    ],
    plain: plain.id,
  };
};

const openSignedIn = async (page: Page, stack: Bare, path: string) => {
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  await page.goto(workspaceUrl(stack, stack.seeded.web.home, path));
  await whenHydrated(page);
};

const sessionsOf = (page: Page) =>
  rightPanel(page).getByRole("region", { name: "Sessions" });

const rowOf = (page: Page, title: string) =>
  sessionsOf(page).getByRole("link", { name: new RegExp(title, "u") });

/**
 * One row action the way a person reaches it: the row's own button on a
 * screen with hover (hovering costs no step), the row's "…" menu on a touch
 * screen.
 */
const act = async (
  page: Page,
  steps: Steps,
  { action, title }: { readonly action: string; readonly title: string },
) => {
  const row = rowOf(page, title);
  if (isMobile(page)) {
    await steps.click(
      sessionsOf(page).getByRole("button", { name: `More for ${title}` }),
    );
    await steps.click(page.getByRole("menuitem", { name: action }));
    return;
  }
  await steps.hover(row);
  await steps.click(
    sessionsOf(page).getByRole("button", { name: `${action} ${title}` }),
  );
};

/** Writes what a goal cost into the report and checks it stays within `most` steps. */
const record = (goal: string, effort: Effort, most: number) => {
  test.info().annotations.push({
    description: JSON.stringify({ goal, ...effort }),
    type: "steps",
  });
  expect(effort.steps, `${goal}: steps`).toBeLessThanOrEqual(most);
};

/** What the Node holds for a Session now: its title and its pin and archive times. */
const marksOf = async (stack: Bare, sessionId: string) => {
  const { session } = await stack.node.client.showSession(
    { sessionId },
    options(`row_show_${sessionId}_${String(Date.now())}`),
  );
  return {
    archived: session.archivedAt !== undefined,
    pinned: session.pinnedAt !== undefined,
    title: session.title,
  };
};

/** Whether the Node lists an item of the Session in `state`. */
const holdsItem = async (
  stack: Bare,
  {
    sessionId,
    state,
  }: { readonly sessionId: string; readonly state: "settled" | "snoozed" },
) => {
  const { items } = await stack.node.client.listInbox(
    { limit: 50, state },
    options(`row_inbox_${state}_${String(Date.now())}`),
  );
  return items.some((item) => item.sessionId === sessionId);
};

const useStack = () => {
  const held: { made?: Made; stack?: Bare } = {};
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    held.stack = await startBareStack({ codexDriver: CODEX_DRIVER_SOURCE }, [
      "web",
    ]);
    held.made = await seedRows(held.stack);
  });
  test.afterAll(async () => {
    await held.stack?.front.close();
    await held.stack?.node.stop();
  });
  return () => {
    if (held.stack === undefined || held.made === undefined)
      throw new Error("The Node did not start.");
    return { made: held.made, stack: held.stack };
  };
};

test.describe("Session row actions on a fresh Node", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    ({ viewport }) =>
      viewport !== null && viewport.width >= 768 && viewport.width < 1100,
    "Desktop and the phone width cover the two ways in: hover and the menu.",
  );
  const stackOf = useStack();

  test(
    "rename, pin, archive and restore a Session from its row, with Undo",
    { tag: "@flow:session-row-actions" },
    async ({ page }) => {
      test.setTimeout(120_000);
      const { made, stack } = stackOf();
      const watched = watchPage(page);
      await openSignedIn(page, stack, `/p/${stack.seeded.web.projectId}`);
      await showPanel(page);
      await expect(rowOf(page, TITLE)).toBeVisible();

      const rename = stepsOf(page);
      await act(page, rename, { action: "Rename", title: TITLE });
      await rename.fill(RENAMED);
      await rename.press("Enter");
      await expect(rowOf(page, RENAMED)).toBeVisible();
      await expect
        .poll(async () => marksOf(stack, made.plain))
        .toMatchObject({ title: RENAMED });
      record("Rename a Session from its row", rename.effort(), 4);

      const pin = stepsOf(page);
      await act(page, pin, { action: "Pin", title: RENAMED });
      await expect(
        sessionsOf(page)
          .getByRole("region", { name: "PINNED" })
          .getByRole("link", { name: new RegExp(RENAMED, "u") }),
      ).toBeVisible();
      await expect
        .poll(async () => marksOf(stack, made.plain))
        .toMatchObject({ pinned: true });
      record("Pin a Session", pin.effort(), 2);

      const unpin = stepsOf(page);
      await act(page, unpin, { action: "Unpin", title: RENAMED });
      await expect(
        sessionsOf(page).getByRole("region", { name: "PINNED" }),
      ).toHaveCount(0);
      await expect
        .poll(async () => marksOf(stack, made.plain))
        .toMatchObject({ pinned: false });

      const undone = stepsOf(page);
      await act(page, undone, { action: "Archive", title: RENAMED });
      const toast = page.getByRole("status").filter({ hasText: "Archived" });
      await expect(toast).toContainText(RENAMED);
      await undone.click(toast.getByRole("button", { name: "Undo" }));
      await expect(rowOf(page, RENAMED)).toBeVisible();

      const archive = stepsOf(page);
      await act(page, archive, { action: "Archive", title: RENAMED });
      await expect(rowOf(page, RENAMED)).toHaveCount(0);
      await expect
        .poll(async () => marksOf(stack, made.plain), { timeout: 20_000 })
        .toMatchObject({ archived: true });
      record("Archive a Session from its row", archive.effort(), 2);

      // Once the Node archived it, the toast's Undo restores it there.
      const late = stepsOf(page);
      await late.click(toast.getByRole("button", { name: "Undo" }));
      await expect
        .poll(async () => marksOf(stack, made.plain))
        .toMatchObject({ archived: false });
      await expect(rowOf(page, RENAMED)).toBeVisible();
      record("Undo an archive the Node made", late.effort(), 1);

      // Archived again, past its toast: ARCHIVED starts folded, and its rows offer Restore alone.
      await act(page, stepsOf(page), { action: "Archive", title: RENAMED });
      await expect
        .poll(async () => marksOf(stack, made.plain), { timeout: 20_000 })
        .toMatchObject({ archived: true });
      await expect(toast).toHaveCount(0, { timeout: 15_000 });
      const restore = stepsOf(page);
      const archived = sessionsOf(page).getByRole("button", {
        name: /ARCHIVED/u,
      });
      await expect(archived).toHaveAttribute("aria-expanded", "false");
      await restore.click(archived);
      await expect(rowOf(page, RENAMED)).toBeVisible();
      await expect(
        sessionsOf(page).getByRole("button", { name: `Rename ${RENAMED}` }),
      ).toHaveCount(0);
      await act(page, restore, { action: "Restore", title: RENAMED });
      await expect
        .poll(async () => marksOf(stack, made.plain))
        .toMatchObject({ archived: false });
      await expect(archived).toHaveCount(0);
      await expect(rowOf(page, RENAMED)).toBeVisible();
      record(
        "Restore an archived Session",
        restore.effort(),
        isMobile(page) ? 3 : 2,
      );
      expectQuiet(watched);
    },
  );

  test(
    "a key on a focused row pins it, and Escape keeps the old title",
    { tag: "@flow:session-row-actions" },
    async ({ page }) => {
      test.skip(isMobile(page), "A phone has no keyboard.");
      const { made, stack } = stackOf();
      const watched = watchPage(page);
      await openSignedIn(page, stack, `/p/${stack.seeded.web.projectId}`);
      await showPanel(page);
      const row = rowOf(page, "Update the changelog");
      await row.focus();
      await row.press("p");
      await expect(
        sessionsOf(page)
          .getByRole("region", { name: "PINNED" })
          .getByRole("link", { name: /Update the changelog/u }),
      ).toBeVisible();
      await expect
        .poll(async () => marksOf(stack, made.finished[0]))
        .toMatchObject({ pinned: true });
      await rowOf(page, "Update the changelog").press("r");
      const field = page.getByRole("textbox", {
        name: "Rename Update the changelog",
      });
      await expect(field).toBeFocused();
      await page.keyboard.insertText("Something else");
      await page.keyboard.press("Escape");
      await expect(rowOf(page, "Update the changelog")).toBeFocused();
      expectQuiet(watched);
    },
  );

  test(
    "the Session header renames the open Session",
    { tag: "@flow:session-row-actions" },
    async ({ page }) => {
      const { made, stack } = stackOf();
      const watched = watchPage(page);
      await openSignedIn(
        page,
        stack,
        `/p/${stack.seeded.web.projectId}/s/${made.finished[1]}`,
      );
      const steps = stepsOf(page);
      // The header's name, not the row's own Rename in the panel.
      await steps.click(
        page
          .getByRole("button", { name: "Rename Bump the lockfile" })
          .and(page.locator('[aria-keyshortcuts="F2"]')),
      );
      await steps.fill("Bump the lockfile to the new resolver");
      await steps.press("Enter");
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: /Bump the lockfile to the new resolver/u,
        }),
      ).toBeVisible();
      await expect
        .poll(async () => marksOf(stack, made.finished[1]))
        .toMatchObject({ title: "Bump the lockfile to the new resolver" });
      record("Rename the open Session", steps.effort(), 3);
      expectQuiet(watched);
    },
  );

  test(
    "the Inbox lists the Node's own items, and Done and Snooze change them",
    { tag: "@flow:inbox" },
    async ({ page }) => {
      test.setTimeout(90_000);
      const { made, stack } = stackOf();
      const watched = watchPage(page);
      await openSignedIn(page, stack, "/inbox");
      const item = (title: string) =>
        page.getByRole("button", {
          name: new RegExp(`${title}.*finished`, "u"),
        });
      await expect(page.getByText("Nothing needs you.")).toHaveCount(0);
      await expect(item("Update the changelog")).toBeVisible();

      const done = stepsOf(page);
      await done.click(item("Update the changelog"));
      await done.click(page.getByRole("button", { name: "Done" }));
      await expect(item("Update the changelog")).toHaveCount(0);
      await expect
        .poll(
          async () =>
            holdsItem(stack, { sessionId: made.finished[0], state: "settled" }),
          { timeout: 20_000 },
        )
        .toBe(true);
      record("Mark an Inbox item done", done.effort(), 2);

      const snooze = stepsOf(page);
      if (isMobile(page))
        await snooze.click(
          page.getByRole("button", { exact: true, name: "Inbox" }),
        );
      await snooze.click(item("Bump the lockfile"));
      await snooze.click(page.getByRole("button", { name: "Snooze" }));
      await expect(item("Bump the lockfile")).toHaveCount(0);
      await expect
        .poll(
          async () =>
            holdsItem(stack, { sessionId: made.finished[1], state: "snoozed" }),
          { timeout: 20_000 },
        )
        .toBe(true);
      record("Snooze an Inbox item", snooze.effort(), 3);
      expectQuiet(watched);
    },
  );

  test(
    "an Inbox row archives its Session in one click",
    { tag: "@flow:inbox" },
    async ({ page }) => {
      const { made, stack } = stackOf();
      const watched = watchPage(page);
      await openSignedIn(page, stack, "/inbox");
      const title = "Tidy the README";
      const row = page.getByRole("button", {
        name: new RegExp(`${title}.*finished`, "u"),
      });
      await expect(row).toBeVisible();
      const archive = stepsOf(page);
      // A screen with hover shows the button on the row; a phone always shows it.
      if (!isMobile(page)) await archive.hover(row);
      await archive.click(
        page.getByRole("button", { name: `Archive ${title}` }),
      );
      await expect(row).toHaveCount(0);
      await expect(
        page.getByRole("status").filter({ hasText: "Archived" }),
      ).toContainText(title);
      await expect
        .poll(async () => marksOf(stack, made.finished[2]), {
          timeout: 20_000,
        })
        .toMatchObject({ archived: true });
      record("Archive a Session from the Inbox", archive.effort(), 1);
      expectQuiet(watched);
    },
  );
});
