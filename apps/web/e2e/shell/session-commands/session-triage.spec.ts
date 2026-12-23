import { EXECUTOR_IDS, type LocalNodeClient } from "@maiaos/sdk";
import { type Browser, expect, type Page, test } from "@playwright/test";

import { CODEX_DRIVER_SOURCE } from "../../codex/codex-driver.ts";
import type { BareProject } from "../../seed/seed.ts";
import { runSession } from "../../seed/seed-sessions.ts";
import { options } from "../../seed/seed-steps.ts";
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
 * A person's triage of a Session across two clients of one Node: a Session
 * whose turn arrived reads bold until the person opens it, and Snooze hides
 * it until its time or until Unsnooze. The Node owns both marks, so the
 * second client follows the first without a reload. The describe runs its
 * own Node (`startBareStack`), so the marks never reach the shared seed.
 */

type Bare = StackOf<Readonly<Record<"web", BareProject>>>;

const READ = "Update the changelog";
const SNOOZED = "Bump the lockfile";

const workspaceOf = async (client: LocalNodeClient, projectId: string) => {
  const { items } = await client.listWorkspaces(
    { afterCursor: "0", limit: 20, projectId },
    options("triage_workspaces"),
  );
  const [workspace] = items;
  if (workspace === undefined) throw new Error("The Project has no Workspace.");
  return workspace.id;
};

/** A Session that ran one turn on the stand-in Codex and stopped: its turn arrived after it started, so it reads unread. */
const finished = async (
  { node }: Bare,
  {
    key,
    title,
    workspaceId,
  }: Readonly<Record<"key" | "title" | "workspaceId", string>>,
) => {
  const { session } = await node.client.createSession(
    {
      commandId: `command_web_triage_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId,
    },
    options(`triage_${key}`),
  );
  await runSession(
    {
      client: node.client,
      id: session.id,
      key: `triage_${key}`,
      revision: session.revision,
    },
    [`${title}: ship it`],
  );
  await stopSession(node.root, session.id);
  return session.id;
};

/** The person's marks the Node holds for a Session now. */
const triageOf = async (stack: Bare, sessionId: string) => {
  const { session } = await stack.node.client.showSession(
    { sessionId },
    options(`triage_show_${sessionId}_${String(Date.now())}`),
  );
  return {
    snoozed: session.snoozedUntil !== undefined,
    unread: session.unread === true,
  };
};

/** One signed-in client of the Node in its own browser context, on the Project's page with the Sessions panel open. */
const openClient = async (
  browser: Browser,
  stack: Bare,
  viewport: null | { readonly height: number; readonly width: number },
) => {
  const context = await browser.newContext(
    viewport === null ? {} : { viewport },
  );
  const page = await context.newPage();
  const watched = watchPage(page);
  await page.goto(signInUrl(stack, await freshCode(stack)));
  await expect(page.getByTestId("sign-in-return")).toBeVisible();
  await page.goto(
    workspaceUrl(
      stack,
      stack.seeded.web.home,
      `/p/${stack.seeded.web.projectId}`,
    ),
  );
  await whenHydrated(page);
  await showPanel(page);
  return { context, page, watched };
};

const sessionsOf = (page: Page) =>
  rightPanel(page).getByRole("region", { name: "Sessions" });

const rowOf = (page: Page, title: string) =>
  sessionsOf(page).getByRole("link", { name: new RegExp(title, "u") });

test.describe("A person's Session triage on two clients of a fresh Node", () => {
  test.describe.configure({ mode: "serial" });
  test.skip(
    ({ viewport }) =>
      viewport !== null && viewport.width >= 768 && viewport.width < 1100,
    "Desktop and the phone width cover the two ways in: hover and the menu.",
  );
  const held: {
    ids?: Readonly<Record<"read" | "snoozed", string>>;
    stack?: Bare;
  } = {};
  test.beforeAll(async () => {
    test.setTimeout(240_000);
    const stack = await startBareStack({ codexDriver: CODEX_DRIVER_SOURCE }, [
      "web",
    ]);
    held.stack = stack;
    const workspaceId = await workspaceOf(
      stack.node.client,
      stack.seeded.web.projectId,
    );
    held.ids = {
      read: await finished(stack, { key: "read", title: READ, workspaceId }),
      snoozed: await finished(stack, {
        key: "snooze",
        title: SNOOZED,
        workspaceId,
      }),
    };
  });
  test.afterAll(async () => {
    await held.stack?.front.close();
    await held.stack?.node.stop();
  });
  const stackOf = () => {
    if (held.stack === undefined || held.ids === undefined)
      throw new Error("The Node did not start.");
    return { ids: held.ids, stack: held.stack };
  };

  test(
    "opening a Session in one client marks it read in the other",
    { tag: "@flow:session-triage" },
    async ({ browser, viewport }) => {
      test.setTimeout(120_000);
      const { ids, stack } = stackOf();
      expect(await triageOf(stack, ids.read)).toMatchObject({ unread: true });
      const first = await openClient(browser, stack, viewport);
      const second = await openClient(browser, stack, viewport);
      await expect(rowOf(first.page, READ)).toContainText(`Unread: ${READ}`);
      await expect(rowOf(second.page, READ)).toContainText(`Unread: ${READ}`);

      await rowOf(first.page, READ).click();
      await expect(
        first.page.getByRole("heading", {
          level: 1,
          name: new RegExp(READ, "u"),
        }),
      ).toBeVisible();
      await expect
        .poll(async () => triageOf(stack, ids.read), { timeout: 20_000 })
        .toMatchObject({ unread: false });
      // The second client never reloads: the Node's change reaches it.
      await expect(rowOf(second.page, READ)).not.toContainText("Unread:", {
        timeout: 20_000,
      });
      expectQuiet(first.watched);
      expectQuiet(second.watched);
      await first.context.close();
      await second.context.close();
    },
  );

  test(
    "Snooze from a row hides the Session on both clients until Unsnooze in its header",
    { tag: "@flow:session-triage" },
    async ({ browser, viewport }) => {
      test.setTimeout(120_000);
      const { ids, stack } = stackOf();
      const first = await openClient(browser, stack, viewport);
      const second = await openClient(browser, stack, viewport);
      await expect(rowOf(second.page, SNOOZED)).toBeVisible();

      if (!isMobile(first.page)) await rowOf(first.page, SNOOZED).hover();
      await first.page
        .getByRole("button", { name: `More for ${SNOOZED}` })
        .click();
      await first.page.getByRole("menuitem", { name: "Snooze" }).click();
      await first.page.getByRole("menuitem", { name: "1 hour" }).click();
      await expect(
        first.page.getByRole("status").filter({ hasText: "Snoozed" }),
      ).toContainText(SNOOZED);
      await expect
        .poll(async () => triageOf(stack, ids.snoozed), { timeout: 20_000 })
        .toMatchObject({ snoozed: true });

      // SNOOZED starts folded on the second client: the row leaves its list.
      const folded = sessionsOf(second.page).getByRole("button", {
        name: /SNOOZED/u,
      });
      await expect(folded).toHaveAttribute("aria-expanded", "false", {
        timeout: 20_000,
      });
      await expect(rowOf(second.page, SNOOZED)).toHaveCount(0);

      await folded.click();
      await rowOf(second.page, SNOOZED).click();
      await second.page.getByRole("button", { name: "Unsnooze" }).click();
      await expect
        .poll(async () => triageOf(stack, ids.snoozed), { timeout: 20_000 })
        .toMatchObject({ snoozed: false });
      await expect(
        sessionsOf(first.page).getByRole("button", { name: /SNOOZED/u }),
      ).toHaveCount(0, { timeout: 20_000 });
      await expect(rowOf(first.page, SNOOZED)).toBeVisible();
      expectQuiet(first.watched);
      expectQuiet(second.watched);
      await first.context.close();
      await second.context.close();
    },
  );
});
