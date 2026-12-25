import { join } from "node:path";

import {
  expect,
  type Page,
  type Response as PageResponse,
  test,
} from "@playwright/test";

import { fakeReads, refuseRead } from "../codex/faked.ts";
import { fakeUsage } from "../codex/faked/usage.ts";
import {
  chooseTheme,
  closeSidebar,
  collectErrors,
  expectNoViolations,
  openSidebar,
  shot,
  SHOTS,
  sidebarOf,
  signIn,
} from "../stack/page.ts";
import { type Stack, startStack, stopStack } from "../stack/stack.ts";

/**
 * The usage meters in the sidebar against a test Node. The page reads
 * `connection.list` and `connection.usage.show` from the Node, so the accounts,
 * their names and the Node's words for an account it has not read are the
 * Node's own. The test Node reads no vendor and so has no usage window to give;
 * the tests that need figures lay windows over `connection.usage.show` at the
 * page's request boundary (`fakeUsage`), and the tests of a refusal lay a
 * `role_denied` answer over the request (`refuseRead`), because the panel
 * session of the test Node may read both operations.
 */
const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

const HOUR = 3_600_000;

/** A session window and a weekly window, as the Node writes them. */
const windowsOf = (sessionPercent: number) => [
  {
    id: "five_hour",
    kind: "session",
    resetsAt: new Date(Date.now() + 3.5 * HOUR).toISOString(),
    usedPercent: sessionPercent,
    windowMinutes: 300,
  },
  {
    id: "seven_day",
    kind: "weekly",
    resetsAt: new Date(Date.now() + 49 * HOUR).toISOString(),
    usedPercent: 7,
    windowMinutes: 10_080,
  },
];

const NOT_READ = "Usage has not been read yet.";

/** Matches the answer to a request that calls `method`. */
const isRead = (method: string) => (response: PageResponse) =>
  response.request().postData()?.includes(`"method":"${method}"`) ?? false;

/** The browser logs a refused read as a console error; this is that line. */
const REFUSED = /status of 403.*\/panel\/api\/operations/u;

const usageOf = (page: Page) => sidebarOf(page).getByTestId("usage");

/** A screenshot of the page and of the sidebar, named for the project, the theme and the view. */
const capture = async (page: Page, theme: "dark" | "light", view: string) => {
  const name = `${test.info().project.name}-${theme}-usage-${view}`;
  await shot(page, name);
  await sidebarOf(page).screenshot({
    path: join(SHOTS, `${name}-sidebar.png`),
  });
};

/** Checks the open sidebar with axe and saves its screenshots, in the dark theme and then the light one. */
const inBothThemes = async (page: Page, view: string) => {
  await openSidebar(page);
  await expectNoViolations(page);
  await capture(page, "dark", view);
  await closeSidebar(page);
  await chooseTheme(page, "Light");
  await openSidebar(page);
  await expectNoViolations(page);
  await capture(page, "light", view);
};

test.describe(
  "the usage meters on a test Node with no account",
  { tag: "@flow:older-usage" },
  () => {
    test.beforeAll(async () => {
      test.setTimeout(180_000);
      run.stack = await startStack();
    });

    test.afterAll(async () => {
      await stopStack(run.stack);
    });

    test.beforeEach(async ({ page }) => {
      await fakeReads(page, stackOf().seeded);
    });

    test.afterEach(async ({ page }) => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });

    test("shows no usage block, heading or frame", async ({ page }) => {
      const errors = collectErrors(page);
      const listed = page.waitForResponse(isRead("connection.list"));
      await signIn(page, stackOf());
      const response = await listed;
      expect(response.status()).toBe(200);
      expect(await response.text()).toContain('"items":[]');
      await openSidebar(page);
      await expect(
        sidebarOf(page).getByRole("status", { name: "Node status: Connected" }),
      ).toBeVisible();
      await expect(usageOf(page)).toHaveCount(0);
      await expect(
        sidebarOf(page).getByRole("heading", { name: "Usage" }),
      ).toHaveCount(0);
      await expect(sidebarOf(page).getByRole("meter")).toHaveCount(0);
      await closeSidebar(page);
      await inBothThemes(page, "none");
      expect(errors, "console errors").toEqual([]);
    });
  },
);

test.describe(
  "the usage meters on a test Node with two accounts",
  { tag: "@flow:older-usage" },
  () => {
    test.beforeAll(async () => {
      test.setTimeout(180_000);
      run.stack = await startStack();
      const { client } = stackOf().node;
      await client.createConnection(
        {
          commandId: "command_web_usage_a",
          configRootKind: "maia-managed",
          executor: "codex-cli",
          maxConcurrentSessions: 2,
          name: "connection-a",
        },
        { messageId: "request_web_usage_a" },
      );
      await client.createConnection(
        {
          commandId: "command_web_usage_b",
          configRootKind: "maia-managed",
          executor: "claude-code",
          maxConcurrentSessions: 2,
          name: "connection-b",
        },
        { messageId: "request_web_usage_b" },
      );
    });

    test.afterAll(async () => {
      await stopStack(run.stack);
    });

    test.beforeEach(async ({ page }) => {
      await fakeReads(page, stackOf().seeded);
    });

    // A read can be in flight when a test ends; this waits for it and drops its error.
    test.afterEach(async ({ page }) => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });

    test("shows the Node's own words for accounts it has not read, and no meter", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openSidebar(page);
      const accounts = usageOf(page).getByTestId("usage-account");
      await expect(accounts).toHaveCount(2);
      await expect(accounts.first()).toContainText("connection-a");
      await expect(accounts.last()).toContainText("connection-b");
      await expect(usageOf(page).getByText(NOT_READ)).toHaveCount(2);
      await expect(usageOf(page).getByRole("meter")).toHaveCount(0);
      await closeSidebar(page);
      await inBothThemes(page, "unread");
      expect(errors, "console errors").toEqual([]);
    });

    test("shows the figures and reset times the Node returns, in one meter per window", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await fakeUsage(page, "connection-a", () => windowsOf(42));
      await signIn(page, stackOf());
      await openSidebar(page);
      const session = usageOf(page).getByRole("meter", {
        name: "connection-a 5h",
      });
      const weekly = usageOf(page).getByRole("meter", {
        name: "connection-a 7d",
      });
      await expect(session).toHaveAttribute("aria-valuenow", "42");
      await expect(session).toHaveAttribute(
        "aria-valuetext",
        "42% used, resets in 3h",
      );
      await expect(weekly).toHaveAttribute("aria-valuenow", "7");
      await expect(weekly).toHaveAttribute(
        "aria-valuetext",
        "7% used, resets in 2d",
      );
      const first = usageOf(page).getByTestId("usage-account").first();
      await expect(first.getByTestId("usage-figure")).toHaveText(["42%", "7%"]);
      await expect(first.getByTestId("usage-reset")).toHaveText([
        "in 3h",
        "in 2d",
      ]);
      // The account the fake leaves alone still shows the Node's own words.
      await expect(
        usageOf(page).getByTestId("usage-account").last(),
      ).toContainText(NOT_READ);
      await expect(usageOf(page).getByRole("meter")).toHaveCount(2);
      await closeSidebar(page);
      await inBothThemes(page, "figures");
      expect(errors, "console errors").toEqual([]);
    });

    test("reads again when the page regains focus", async ({ page }) => {
      const errors = collectErrors(page);
      let percent = 42;
      const fake = await fakeUsage(page, "connection-a", () =>
        windowsOf(percent),
      );
      await signIn(page, stackOf());
      await openSidebar(page);
      const session = usageOf(page).getByRole("meter", {
        name: "connection-a 5h",
      });
      await expect(session).toHaveAttribute("aria-valuenow", "42");
      expect(fake.answers()).toBe(1);
      percent = 55;
      // One answer serves every same read for `ANSWER_LIFE` (2 s,
      // src/connection/service/gate.ts), so the page regains focus until a
      // focus comes after that answer aged and the Node answers again.
      await expect
        .poll(
          async () => {
            await page.evaluate(() => {
              window.dispatchEvent(new Event("focus"));
            });
            return fake.answers();
          },
          { intervals: [500], timeout: 10_000 },
        )
        .toBe(2);
      await expect(session).toHaveAttribute("aria-valuenow", "55");
      expect(fake.answers()).toBe(2);
      expect(errors, "console errors").toEqual([]);
    });

    test("reads again a minute after the last answer", async ({ page }) => {
      const errors = collectErrors(page);
      let percent = 42;
      const fake = await fakeUsage(page, "connection-a", () =>
        windowsOf(percent),
      );
      await page.clock.install();
      await signIn(page, stackOf());
      await openSidebar(page);
      const session = usageOf(page).getByRole("meter", {
        name: "connection-a 5h",
      });
      await expect(session).toHaveAttribute("aria-valuenow", "42");
      const before = fake.answers();
      percent = 61;
      await page.clock.fastForward("00:59");
      await expect(session).toHaveAttribute("aria-valuenow", "42");
      expect(fake.answers()).toBe(before);
      await page.clock.fastForward("00:02");
      await expect(session).toHaveAttribute("aria-valuenow", "61");
      expect(errors, "console errors").toEqual([]);
    });

    ["connection.list", "connection.usage.show"].forEach((method) => {
      test(`shows nothing when the Node refuses ${method}`, async ({
        page,
      }) => {
        const errors = collectErrors(page);
        await refuseRead(page, method);
        const refused = page.waitForResponse(isRead(method));
        await signIn(page, stackOf());
        const response = await refused;
        expect(response.status()).toBe(403);
        await openSidebar(page);
        await expect(
          sidebarOf(page).getByRole("status", {
            name: "Node status: Connected",
          }),
        ).toBeVisible();
        await expect(usageOf(page)).toHaveCount(0);
        await expect(sidebarOf(page).getByRole("meter")).toHaveCount(0);
        await closeSidebar(page);
        await expectNoViolations(page);
        expect(
          errors.filter((error) => !REFUSED.test(error)),
          "console errors",
        ).toEqual([]);
        expect(errors.some((error) => REFUSED.test(error))).toBe(true);
      });
    });
  },
);
