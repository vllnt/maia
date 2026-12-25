import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Page, test } from "@playwright/test";

import { requestedOperation } from "../../codex/faked.ts";
import { calmHost, keepInboxOf, layNodeStatus } from "../../codex/faked/lay.ts";
import { PROJECTS } from "../../flows/fixture.ts";
import { nodeClientOf, stopSession } from "../../stack/node.ts";

import { openIn, projectUrl, stackOf, urlOf } from "./shell.ts";

/**
 * One notifier for what needs the person: a question a background Session
 * asks, while the page shows another place and stays in sight, notifies
 * once, the tab's title counts it, and the notice's click opens that
 * Session. The page sees this Session's Inbox items alone (`keepInboxOf`)
 * and a calm machine, so the count starts at zero on the shared Node
 * whatever its disk holds. A stand-in
 * `Notification` records each notice and grants permission when the person
 * turns notifications on in Settings. The stand-in Codex
 * (`codex-driver.ts`) asks a question for a turn that starts with `Ask:`.
 */

/** The Sessions this file's tests started, which each test stops when it ends. */
const started: string[] = [];

// A `node.status` read still in flight when the test ends: its handler finds its response disposed.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.afterEach(async () => {
  const stack = await stackOf();
  await Promise.all(
    started.splice(0).map((id) => stopSession(stack.node.root, id)),
  );
});

/** A notice as the stand-in records it. */
type Recorded = { readonly body: string; readonly title: string };

/**
 * A browser `Notification` that records each notice. Its permission stays
 * in the tab's storage, so it outlives a navigation, and the person's ask
 * alone grants it.
 */
const standInNotifications = (page: Page) =>
  page.addInitScript(() => {
    const key = "stand-in.notification-permission";
    const shown: (Recorded & { readonly target: EventTarget })[] = [];
    class StandIn extends EventTarget {
      static get permission() {
        return localStorage.getItem(key) ?? "default";
      }
      static requestPermission() {
        localStorage.setItem(key, "granted");
        return Promise.resolve("granted");
      }
      constructor(title: string, options?: NotificationOptions) {
        super();
        shown.push({ body: options?.body ?? "", target: this, title });
      }
      close() {
        return;
      }
    }
    Object.assign(globalThis, {
      ["Notification"]: StandIn,
      standInShown: shown,
    });
  });

/** The notices the page showed, in order. */
const noticesOf = (page: Page) =>
  page.evaluate(() =>
    (globalThis as unknown as { standInShown: Recorded[] }).standInShown.map(
      ({ body, title }) => ({ body, title }),
    ),
  );

/** Creates and starts a worktree Session on the stand-in Codex in the Docs Project; its id. */
const startSession = async (title: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const key = `${test.info().project.name}_${String(Date.now())}`;
  const { session } = await client.createSession(
    {
      commandId: `command_web_attention_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_attention_create_${key}` },
  );
  started.push(session.id);
  await client.startSession(
    {
      commandId: `command_web_attention_start_${key}`,
      expectedRevision: session.revision,
      sessionId: session.id,
    },
    { messageId: `request_web_attention_start_${key}` },
  );
  let attempt = 0;
  const ask = async () => {
    attempt += 1;
    const step = `${key}_${String(attempt)}`;
    const shown = await client.showSession(
      { sessionId: session.id },
      { messageId: `request_web_attention_show_${step}` },
    );
    await client.sendTurn(
      {
        commandId: `command_web_attention_turn_${key}`,
        expectedRevision: shown.session.revision,
        input: { text: "Ask: Ship the release notes?", type: "text" },
        sessionId: session.id,
      },
      { messageId: `request_web_attention_turn_${step}` },
    );
  };
  return { ask, id: session.id };
};

test.describe("one notifier for what needs you", { tag: "@flow:inbox" }, () => {
  test("a background Session's question notifies once, the title counts it and the click opens it", async ({
    page,
  }) => {
    // A worktree Session starts, then asks: slower than one page's test.
    test.slow();
    const title = "Draft the release notes";
    const session = await startSession(title);
    await keepInboxOf(page, session.id);
    await layNodeStatus(page, { hostHealth: calmHost() });
    await standInNotifications(page);
    await openIn(page, await urlOf("/settings/notifications"));
    const toggle = page.getByRole("switch", {
      name: "Notifications in this browser",
    });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    // The Docs page's own first Inbox read is its quiet baseline: ask after
    // it. A read the Settings page issued never counts, even one answered
    // after the Docs page commits: the frame showed Settings when it left.
    const documentationUrl = await projectUrl("docs");
    const firstRead = page.waitForRequest(
      (request) =>
        requestedOperation(request)?.method === "inbox.list" &&
        request.frame().url().startsWith(documentationUrl),
    );
    await page.goto(documentationUrl);
    const read = await firstRead;
    const response = await read.response();
    expect(response?.ok()).toBe(true);
    await expect(
      page.getByRole("heading", { level: 1, name: PROJECTS.docs.name }),
    ).toBeVisible();
    await expect(page).not.toHaveTitle(/^\(\d+\)/u);
    await expect(async () => {
      await session.ask();
    }).toPass({ timeout: 30_000 });
    await expect
      .poll(() => noticesOf(page), { timeout: 60_000 })
      .toEqual([{ body: "Asked you a question", title }]);
    await expect(page).toHaveTitle(/^\(1\) /u);
    await page.evaluate(() => {
      const [first] = (
        globalThis as unknown as {
          standInShown: { readonly target: EventTarget }[];
        }
      ).standInShown;
      first?.target.dispatchEvent(new Event("click"));
    });
    await expect(page).toHaveURL(new RegExp(`/s/${session.id}$`, "u"));
    await expect(page).toHaveTitle(/^\(1\) /u);
    expect(await noticesOf(page)).toHaveLength(1);
  });
});
