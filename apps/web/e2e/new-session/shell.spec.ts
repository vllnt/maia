import { expect, test } from "@playwright/test";

import { fakeReads } from "../codex/faked.ts";
import {
  closeSidebar,
  collectErrors,
  crumbsOf,
  expectAccessibleInBothThemes,
  expectNoViolations,
  isNarrow,
  menuButton,
  openSidebar,
  paneOf,
  setPane,
  shot,
  sidebarOf,
  signIn,
  sizeOf,
} from "../stack/page.ts";
import {
  freshLink,
  type Stack,
  startStack,
  stopStack,
} from "../stack/stack.ts";

const LATER = "Arrives in a later version.";

const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

test.describe(
  "the web app shell on a test Node",
  { tag: "@flow:older-sessions" },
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

    // A poll can be in flight when a test ends; this waits for it and drops its error.
    test.afterEach(async ({ page }) => {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });

    test(
      "signs in with the printed code, reads the Node and starts dark",
      { tag: "@flow:sign-in-paste" },
      async ({ page }) => {
        const errors = collectErrors(page);
        await signIn(page, stackOf());
        expect(new URL(page.url()).hash).toBe("");
        await expect(page.locator("html")).toHaveClass(/dark/u);
        await openSidebar(page);
        await expect(
          page.getByRole("status", { name: "Node status: Connected" }),
        ).toBeVisible();
        await closeSidebar(page);
        await expectAccessibleInBothThemes(page);
        expect(errors, "console errors").toEqual([]);
      },
    );

    test("keeps the rows and icons that wait for a later version off, each saying why", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openSidebar(page);
      // The Projects list grows above these rows, first with the Projects and then with their Sessions; a press that lands while it grows misses.
      await expect(
        sidebarOf(page).getByText("Reading the Projects…"),
      ).toHaveCount(0);
      await expect(
        sidebarOf(page)
          .getByRole("list", { name: /^Sessions of /u })
          .first(),
      ).toBeVisible();
      const before = page.url();
      const rows = [
        "routines",
        "inbox",
        "skills",
        "Your agents",
        "Settings",
      ].map((name) =>
        sidebarOf(page).getByRole("button", { exact: true, name }),
      );
      await Promise.all(
        rows.map(async (row) => {
          await expect(row).toHaveAttribute("aria-disabled", "true");
          await expect(row).toHaveAccessibleDescription(LATER);
        }),
      );
      // Playwright waits for an enabled element; the press is the point here.
      await rows[0]?.scrollIntoViewIfNeeded();
      await rows[0]?.click({ force: true });
      expect(page.url()).toBe(before);
      await closeSidebar(page);
      await Promise.all(
        ["Search", "Project settings"].map((name) =>
          expect(page.getByRole("button", { name })).toHaveAttribute(
            "aria-disabled",
            "true",
          ),
        ),
      );
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("lays the shell out for the screen: a 240 px sidebar on desktop, a Menu button below", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      const { height } = await sizeOf(page.getByRole("banner"));
      expect(height).toBe(40);
      if (await isNarrow(page)) {
        await expect(sidebarOf(page)).toBeHidden();
        await expect(menuButton(page)).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        await menuButton(page).click();
        await expect(menuButton(page)).toHaveAttribute("aria-expanded", "true");
        await expect(sidebarOf(page)).toBeVisible();
        await shot(page, "mobile-dark-sidebar-open");
        // A tap on the page beside the open sidebar shuts it.
        await page
          .locator('[data-scrim="sidebar"]')
          .click({ position: { x: 370, y: 400 } });
        await expect(sidebarOf(page)).toBeHidden();
        await setPane(page, true);
        await expect(paneOf(page)).toBeVisible();
      } else {
        await expect(menuButton(page)).toBeHidden();
        await expect(sidebarOf(page)).toBeVisible();
        const sidebar = await sizeOf(sidebarOf(page));
        expect(sidebar.width).toBe(240);
        await expect(paneOf(page)).toBeVisible();
        const pane = await sizeOf(paneOf(page));
        expect(pane.width).toBe(288);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test(
      "signs in with the pasted link and signs out",
      { tag: "@flow:sign-in-paste" },
      async ({ page }) => {
        const errors = collectErrors(page);
        const { front } = stackOf();
        await page.goto(`${front.origin}/sessions`);
        await expect(
          page.getByRole("heading", { name: "Sign in again" }),
        ).toBeVisible();
        await expectNoViolations(page);
        await page
          .getByLabel("Sign-in link or code")
          .fill(await freshLink(stackOf()));
        await page
          .getByRole("button", { exact: true, name: "Sign in" })
          .click();
        await expect(crumbsOf(page)).toBeVisible();
        await expectAccessibleInBothThemes(page);
        await openSidebar(page);
        await page.getByRole("button", { name: "Sign out" }).click();
        await expect(
          page.getByRole("heading", { name: "Sign in again" }),
        ).toBeVisible();
        // The theme the person chose stays, so the sign-in screen gets its light check too.
        await expect(page.locator("html")).toHaveClass(/light/u);
        await expectNoViolations(page);
        expect(errors, "console errors").toEqual([]);
      },
    );
  },
);
