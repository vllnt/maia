import { expect, test } from "@playwright/test";

import { layNodeStatus } from "../../codex/faked/lay.ts";
import { collectErrors, shot } from "../../stack/page.ts";
import { openIn, urlOf } from "../layout/shell.ts";

/**
 * The dev build marker in the top bar: a Node on a worktree profile wears
 * the Dev badge and names the checkout it runs from; a Stable Node names
 * none, even when it sends one.
 */
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

/** Below `md` the strip folds and the badge and checkout read to assistive tech alone. */
const MD = 768;

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test(
  "a dev worktree's Node wears the Dev badge and names its branch and commit",
  { tag: "@flow:frame" },
  async ({ page }, testInfo) => {
    const errors = collectErrors(page);
    await layNodeStatus(page, {
      checkout: { branch: "wt/fix-login", commit: COMMIT },
      profile: "dev-fix-login-0a1b2c",
    });
    await openIn(page, await urlOf());
    const checkout = page.getByTestId("dev-checkout");
    await expect(page.getByTestId("channel-badge")).toHaveText("Dev");
    await expect(checkout).toHaveText("wt/fix-login@0123456");
    await expect(checkout).toHaveAttribute("title", "wt/fix-login@0123456");
    if ((page.viewportSize()?.width ?? 0) >= MD) {
      await expect(checkout.getByText("@0123456")).toBeVisible();
    }
    await shot(page, `development-badge-${testInfo.project.name}`);
    expect(errors, "console errors").toEqual([]);
  },
);

test(
  "a Stable Node wears no badge and names no checkout, even when it sends one",
  { tag: "@flow:frame" },
  async ({ page }) => {
    const errors = collectErrors(page);
    await layNodeStatus(page, { checkout: { branch: "main", commit: COMMIT } });
    const status = page.waitForResponse(
      (response) =>
        response.url().endsWith("/panel/api/operations") &&
        (response.request().postData() ?? "").includes('"node.status"'),
    );
    await openIn(page, await urlOf());
    await status;
    await expect(
      page.getByRole("banner").first().getByText("Maia", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("channel-badge")).toHaveCount(0);
    await expect(page.getByTestId("dev-checkout")).toHaveCount(0);
    expect(errors, "console errors").toEqual([]);
  },
);
