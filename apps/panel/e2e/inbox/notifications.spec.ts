import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { type Harness, startHarness, watchPage } from "../test-node/harness.js";
import { overrideMethod } from "../test-node/relay.js";
import { SEEDED } from "../test-node/seed/seed.js";
import {
  ASKS,
  fakeInbox,
  OPTIONS,
  requestOf,
  REQUESTS,
  requestsOf,
} from "../test-node/seed/seed-inbox.js";
import {
  codingSession,
  sessionPlaceOf,
} from "../test-node/seed/seed-sessions.js";

const SHOTS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  ".artifacts",
  "app-2-4e",
);

/** The panel reads the Node again every 10 seconds; a request a worker raises must notify within 15. */
const ARRIVES_WITHIN = 15_000;

const run: { errors: string[]; harness?: Harness } = { errors: [] };

const harnessOf = (): Harness => {
  if (run.harness === undefined)
    throw new Error("The test Node did not start.");
  return run.harness;
};

/** What the page's stand-in `Notification` recorded of one notification the panel asked it to show. */
type Shown = {
  readonly options: Record<string, unknown>;
  readonly title: string;
};

/** What a browser says of notifications: its permission, or `none` for a browser with no Notification API. */
type Browser = "default" | "denied" | "granted" | "none";

/**
 * Replaces the page's `Notification` before the panel loads, with one that
 * records each notification the panel asks it to show, each permission
 * request, each close and each focus of the window. A click on the
 * notification at `index` is `window.clickNotification(index)`. The browser
 * behind a test shows no notification, so the record is what the panel asked
 * for.
 */
const stubNotifications = (page: Page, browser: Browser) =>
  page.addInitScript((permission) => {
    const record = {
      clicks: [] as (() => void)[],
      closed: 0,
      focus: 0,
      requests: 0,
    };
    const shown: Shown[] = [];
    if (permission === "none") Reflect.deleteProperty(window, "Notification");
    else {
      class Stub {
        static permission = permission;
        static requestPermission() {
          record.requests += 1;
          Stub.permission = "granted";
          return Promise.resolve("granted");
        }
        constructor(title: string, options: Record<string, unknown>) {
          shown.push({ options, title });
        }
        addEventListener(_type: string, listener: () => void) {
          record.clicks.push(listener);
        }
        close() {
          record.closed += 1;
        }
      }
      Reflect.set(window, "Notification", Stub);
    }
    window.focus = () => {
      record.focus += 1;
    };
    Object.assign(window, {
      clickNotification: (index: number) => record.clicks[index]?.(),
      closedCount: () => record.closed,
      focusCount: () => record.focus,
      requestCount: () => record.requests,
      shownNotifications: shown,
    });
  }, browser);

const shownIn = (page: Page) =>
  page.evaluate<readonly Shown[]>("window.shownNotifications");

const shownCount = async (page: Page) => {
  const shown = await shownIn(page);
  return shown.length;
};

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });

const openNavigation = async (page: Page) => {
  const menu = page.getByRole("button", { name: "Menu" });
  const collapsed =
    (await menu.isVisible()) &&
    (await menu.getAttribute("aria-expanded")) === "false";
  if (collapsed) await menu.click();
};

/** A faked Node that holds the first `count` of the four requests, served to the page. */
const serveInbox = async (page: Page, count: number) => {
  const place = await sessionPlaceOf(harnessOf().node.client, SEEDED.project);
  const session = codingSession(place);
  const node = fakeInbox(requestsOf(place).slice(0, count), session);
  await node.serveReads(page);
  return { node, place, session };
};

const openPanel = async (page: Page) => {
  await page.goto(harnessOf().site.origin);
  await expect(heading(page, "Agents")).toBeVisible();
};

const openInbox = async (page: Page) => {
  await openPanel(page);
  await openNavigation(page);
  await page.getByRole("link", { exact: true, name: "Inbox" }).click();
  await expect(heading(page, "Inbox")).toBeVisible();
};

const expectNoViolations = async (page: Page) => {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes.map(({ target }) => String(target)).join(" | ")}`,
    ),
  ).toEqual([]);
};

/** The texts of the seeded requests and of the Session that asked them: nothing of these may reach a notification. */
const itemText = (
  place: Awaited<ReturnType<typeof serveInbox>>["place"],
  title: string,
) => [
  ...Object.values(ASKS),
  ...Object.values(OPTIONS),
  ...requestsOf(place).flatMap(({ executor, reason }) =>
    reason === undefined ? [executor] : [executor, reason],
  ),
  title,
  "maia/fix-flaky-test",
];

/** The texts of `texts` that appear anywhere in what the panel asked the page to show. */
const leaked = (shown: readonly Shown[], texts: readonly string[]) =>
  texts.filter((text) => JSON.stringify(shown).includes(text));

test.describe("browser notifications of new Inbox requests on a test Node", () => {
  test.beforeAll(async () => {
    run.harness = await startHarness();
  });

  test.afterAll(async () => {
    await run.harness?.stop();
  });

  test.beforeEach(async ({ page }) => {
    run.errors = await watchPage(page, harnessOf());
  });

  test.afterEach(() => {
    expect(run.errors, "console errors").toEqual([]);
  });

  test("notifies once for a request that arrives while another screen is open, with its id and none of its text, and a click opens it", async ({
    page,
  }) => {
    await stubNotifications(page, "granted");
    const { node, place, session } = await serveInbox(page, 2);
    let reads = 0;
    await overrideMethod(page, "approval.list", (_parameters, call) => {
      reads = call + 1;
    });
    await openPanel(page);

    await expect.poll(() => reads).toBeGreaterThan(0);
    expect(await shownIn(page), "requests waiting at the first read").toEqual(
      [],
    );

    node.arrive(requestOf(place, REQUESTS.push));
    await expect
      .poll(() => shownCount(page), {
        timeout: ARRIVES_WITHIN,
      })
      .toBe(1);
    const shown = await shownIn(page);
    expect(shown).toEqual([
      {
        options: {
          data: { approvalId: REQUESTS.push },
          tag: REQUESTS.push,
        },
        title: "A request waits in the Inbox",
      },
    ]);
    expect(leaked(shown, itemText(place, session.title ?? ""))).toEqual([]);

    const readsAtNotice = reads;
    await expect
      .poll(() => reads, { timeout: ARRIVES_WITHIN })
      .toBeGreaterThan(readsAtNotice);
    expect(await shownIn(page), "after a later read").toHaveLength(1);

    await page.evaluate("window.clickNotification(0)");
    await expect(heading(page, "Inbox")).toBeVisible();
    await expect(
      page
        .getByRole("region", { exact: true, name: "Request" })
        .getByText(ASKS.push, { exact: true }),
    ).toBeVisible();
    expect(await page.evaluate("window.focusCount()")).toBe(1);
    expect(await page.evaluate("window.closedCount()")).toBe(1);
  });

  test("offers Turn on notifications while the browser has not been asked, and asks from the click", async ({
    page,
  }, testInfo) => {
    await stubNotifications(page, "default");
    await serveInbox(page, 1);
    await openInbox(page);

    const turnOn = page.getByRole("button", { name: "Turn on notifications" });
    await expect(turnOn).toBeVisible();
    expect(await page.evaluate("window.requestCount()")).toBe(0);
    await expectNoViolations(page);
    await page.screenshot({
      fullPage: true,
      path: join(SHOTS, `notifications-default-${testInfo.project.name}.png`),
    });

    await turnOn.click();
    await expect(turnOn).toHaveCount(0);
    expect(await page.evaluate("window.requestCount()")).toBe(1);
  });

  test("says notifications are off in the browser's settings when the browser refused them", async ({
    page,
  }) => {
    await stubNotifications(page, "denied");
    await serveInbox(page, 1);
    await openInbox(page);
    await expect(
      page.getByText("Notifications are off in your browser's settings."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Turn on notifications" }),
    ).toHaveCount(0);
    await expectNoViolations(page);
  });

  (["granted", "none"] as const).forEach((browser) => {
    test(`shows no notification control when the browser is ${browser}`, async ({
      page,
    }) => {
      await stubNotifications(page, browser);
      await serveInbox(page, 1);
      await openInbox(page);
      await expect(
        page.getByRole("list", { name: "Requests waiting" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Turn on notifications" }),
      ).toHaveCount(0);
      await expect(page.getByText(/Notifications are off/u)).toHaveCount(0);
    });
  });
});
