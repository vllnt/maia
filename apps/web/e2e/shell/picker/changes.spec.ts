import { expect, type Page, test, type WebSocket } from "@playwright/test";

import { nodeClientOf } from "../../stack/node.ts";
import {
  expectQuiet,
  inProject,
  openIn,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * Live screens follow the Node's change stream: a Session another client
 * creates shows on an open Workspace Home without a reload, well inside the
 * 10 seconds the page polled at before the stream.
 */

/** Before the change stream, the Home's lists read again every 10 seconds. */
const OLD_POLL_MS = 10_000;

/** A change shows within the stream's settle (0.5 s) and one read. */
const SHOWS_WITHIN_MS = 4000;

/** Resolves once the page's change socket delivered its first frame: the stream is up. */
const changeSocketUp = (page: Page) =>
  new Promise<WebSocket>((resolve) => {
    page.on("websocket", (socket) => {
      socket.on("framereceived", () => {
        resolve(socket);
      });
    });
  });

test.describe(
  "Workspace Home lists every Session across the Projects",
  { tag: "@flow:workspace-home" },
  () => {
    test("shows a Session another client creates, without a reload, faster than the old poll", async ({
      page,
    }) => {
      const watched = watchPage(page);
      const up = changeSocketUp(page);
      await openIn(page, await inProject("web"));
      await expect(page.locator("[data-home-row]").first()).toBeVisible();
      await up;
      const stack = await stackOf();
      const client = await nodeClientOf(stack.node.root);
      const stamp = `${test.info().project.name}_${String(Date.now())}`;
      const title = `Pushed from the Node ${stamp}`;
      const started = Date.now();
      await client.createSession(
        {
          commandId: `command_web_pushed_${stamp}`,
          expectedRevision: "0",
          title,
          workspaceId: stack.seeded.workspaces.web,
        },
        { messageId: `request_web_pushed_${stamp}` },
      );
      await expect(
        page.locator("[data-home-row]").filter({ hasText: title }),
      ).toBeVisible({ timeout: SHOWS_WITHIN_MS });
      expect(Date.now() - started).toBeLessThan(OLD_POLL_MS);
      expectQuiet(watched);
    });
  },
);
