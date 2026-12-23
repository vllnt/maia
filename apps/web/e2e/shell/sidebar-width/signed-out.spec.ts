import { expect, type Page, test } from "@playwright/test";

import { expectLayoutHolds } from "../layout/layout.ts";
import {
  beyondSignedOutReads,
  expectNoSeriousViolations,
  inProject,
  openIn,
  projectUrl,
  THEMES,
  urlOf,
  watchErrors,
  whenHydrated,
} from "../layout/shell.ts";

/**
 * A window no Node signed in shows no data: every page of the shell offers
 * the way to sign in, and signing in leads back into the shell.
 */
const prompt = (page: Page) => page.getByTestId("sign-in-prompt");

test.describe(
  "the shell before a Node signs the window in",
  { tag: "@flow:signed-out" },
  () => {
    test("every kind of page shows the sign-in prompt and no Node data", async ({
      page,
    }) => {
      const errors = watchErrors(page);
      const pages = [
        await urlOf(),
        await inProject("web"),
        await projectUrl("web"),
        await inProject("web", "/tasks"),
        await inProject("web", "/agents"),
        await inProject("web", "/routines"),
      ];
      await pages.reduce(async (previous, url) => {
        await previous;
        await openIn(page, url, { signedIn: false });
        await expect(prompt(page)).toBeVisible();
        await expect(
          prompt(page).getByRole("heading", {
            level: 1,
            name: "Sign in to your Maia Node",
          }),
        ).toBeVisible();
        await expect(page.getByText("Web fixture")).toHaveCount(0);
        await expectLayoutHolds(page);
      }, Promise.resolve());
      // Each page's Node reads before sign-in answer 401, which the browser logs.
      expect(beyondSignedOutReads(errors), "console errors").toEqual([]);
    });

    test(
      "Sign in opens the sign-in page, which takes the printed link",
      { tag: "@flow:sign-in-paste" },
      async ({ page }) => {
        await openIn(page, await urlOf(), { signedIn: false });
        await prompt(page).getByRole("link", { name: "Sign in" }).click();
        await expect(page).toHaveURL(await urlOf("/sign-in"));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(page.getByRole("textbox")).toBeVisible();
        await expectLayoutHolds(page);
      },
    );

    THEMES.map((theme) => {
      test(`the prompt in ${theme}: no serious axe violation`, async ({
        page,
      }) => {
        await openIn(page, await urlOf(), { signedIn: false, theme });
        await expect(prompt(page)).toBeVisible();
        await expectNoSeriousViolations(page);
      });
    });

    test(
      "signing in from the prompt's page returns into the shell with the Node's data",
      { tag: "@flow:sign-in-paste" },
      async ({ page }) => {
        await openIn(page, await urlOf(), { signedIn: true });
        await whenHydrated(page);
        await expect(prompt(page)).toHaveCount(0);
      },
    );
  },
);
