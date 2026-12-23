import { expect, type Page, test, type WebSocketRoute } from "@playwright/test";

import { idOf } from "../../seed/seed.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import { composer, openIn, projectUrl, seededOf } from "../layout/shell.ts";

/**
 * The banner over the composer while the page's link to its Node is down:
 * the spec cuts the page off its Node in the browser (every panel request
 * refused, observation tickets too, and every change socket closed), the
 * Node itself stays as seeded.
 * The banner names the machine, the reason, the failed attempt and the
 * next try, and Retry now reconnects before the next try is due: after the
 * fourth failed attempt the next try waits 8 s, so a banner gone within 3 s
 * of Retry now proves Retry now cut the wait.
 */
const PANEL_API = "**/panel/api/**";

/** The Node changes' socket of the panel, `/panel/api/observations?ticket=…`. */
const OBSERVATIONS = /\/panel\/api\/observations/u;

/**
 * Routes the page's change sockets through the test: while `cut.down`
 * holds, a new socket closes at once; else it reaches the Node, and the
 * test keeps it so it can close it later.
 */
const routeSockets = async (page: Page) => {
  const open: WebSocketRoute[] = [];
  const cut = { down: false, open };
  await page.routeWebSocket(OBSERVATIONS, async (socket) => {
    if (cut.down) {
      await socket.close();
      return;
    }
    socket.connectToServer();
    cut.open.push(socket);
  });
  return cut;
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "when the page loses its Node",
  { tag: "@flow:loading-and-errors" },
  () => {
    test("the banner over the composer says the machine is reconnecting, with the reason, the attempt and the next try, and Retry now reconnects at once", async ({
      page,
    }) => {
      test.setTimeout(90_000);
      const cut = await routeSockets(page);
      await openIn(
        page,
        await projectUrl("web", `/s/${idOf(await seededOf(), "main")}`),
      );
      await expect(composer(page)).toBeVisible();
      const banner = page.getByRole("group", {
        name: "Connection to the Node",
      });
      await expect(banner).toHaveCount(0);
      cut.down = true;
      await page.route(PANEL_API, (route) => route.abort("connectionrefused"));
      await Promise.all(cut.open.map((socket) => socket.close()));
      await expect(banner).toBeVisible({ timeout: 20_000 });
      const words = banner.getByRole("status");
      await expect(words).toContainText(/^.+ is reconnecting/u);
      await expect(words).toContainText("The connection to the Node dropped.");
      await expect(words).toContainText(
        /Attempt \d, next try at \d{2}:\d{2}:\d{2}/u,
      );
      await expect(composer(page)).toBeVisible();
      await expectLayoutHolds(page);
      await expect(words).toContainText("Attempt 4,", { timeout: 20_000 });
      cut.down = false;
      await page.unroute(PANEL_API);
      await banner.getByRole("button", { name: "Retry now" }).click();
      await expect(banner).toHaveCount(0, { timeout: 3000 });
      await expect(composer(page)).toBeVisible();
    });
  },
);
