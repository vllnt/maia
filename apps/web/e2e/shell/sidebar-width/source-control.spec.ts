import { expect, test } from "@playwright/test";

import {
  fakeCodeHost,
  fakeSourceControl,
} from "../../codex/faked/code-host.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectNoHorizontalOverflow,
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  shotOf,
  showPanel,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * Source control in its two places over a faked Node: the test Node runs no
 * `gh`, so a spec lays `source-control.status` and the Project's code host
 * access. Every other request reaches the Node untouched.
 */
const GITHUB = {
  id: "github",
  label: "GitHub",
  support: "supported",
  tool: { command: "gh", version: "2.102.0" },
} as const;

const READY = {
  providers: [
    {
      ...GITHUB,
      accounts: [
        {
          active: true,
          host: "github.com",
          login: "octo-cat",
          scopes: ["read:org", "repo", "workflow"],
        },
      ],
      state: "ready",
    },
  ],
};

const SIGNED_OUT = {
  providers: [
    {
      ...GITHUB,
      accounts: [],
      command: "gh auth login",
      reason:
        "The gh CLI on this Node has no sign-in to github.com. Sign in as the user the Node runs as.",
      state: "signed_out",
    },
  ],
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "source control in Settings and in a Project",
  { tag: "@flow:source-control" },
  () => {
    test("Settings › Code › Source control & issues shows gh signed in, then signed out with its fix after Check again", async ({
      page,
    }) => {
      const watched = watchPage(page);
      let answer: Record<string, unknown> = READY;
      const fake = await fakeSourceControl(page, () => answer);
      await openIn(page, await urlOf("/settings/source-control"));
      await expect(
        page.getByRole("heading", {
          exact: true,
          level: 1,
          name: "Source control & issues",
        }),
      ).toBeVisible();
      await expect(page.getByText("Signed in", { exact: true })).toBeVisible();
      await expect(page.getByText("gh 2.102.0")).toBeVisible();
      await expect(page.getByText("octo-cat")).toBeVisible();
      await expect(
        page.getByText(/scopes read:org, repo, workflow/u),
      ).toBeVisible();
      await expect(
        page.getByText("More providers later.", { exact: false }),
      ).toBeVisible();
      await expectLayoutHolds(page);
      await expectNoHorizontalOverflow(page);
      await shotOf(page, "source-control-ready", "light");
      answer = SIGNED_OUT;
      const before = fake.reads();
      // The page shares one answer per read for two seconds (`ANSWER_LIFE`), so a press that soon after the first answer shows it again: press until the page asks the Node again.
      await expect(async () => {
        await page.getByRole("button", { name: "Check again" }).click();
        await expect(page.getByText("Signed out", { exact: true })).toBeVisible(
          { timeout: 1000 },
        );
      }).toPass({ intervals: [1000, 2000], timeout: 15_000 });
      await expect(page.getByText("gh auth login")).toBeVisible();
      expect(fake.reads()).toBeGreaterThan(before);
      await shotOf(page, "source-control-signed-out", "light");
      expectQuiet(watched);
    });

    test("the old Integrations address leads to Source control & issues", async ({
      page,
    }) => {
      await fakeSourceControl(page, () => READY);
      await openIn(page, await urlOf("/settings/integrations"));
      await expect(page).toHaveURL(await urlOf("/settings/source-control"));
    });

    test("a Project's right-panel settings show its repository, and a signed-out gh leads to the Settings section", async ({
      page,
    }) => {
      const watched = watchPage(page);
      await fakeSourceControl(page, () => SIGNED_OUT);
      await fakeCodeHost(page, () => ({
        access: {
          command: "gh auth login",
          host: "github.com",
          reason: "gh has no sign-in to github.com.",
          repository: "example/app",
          state: "gh_signed_out",
        },
        observedAt: new Date().toISOString(),
        refreshing: false,
      }));
      await openIn(page, await projectUrl("web"));
      await showPanel(page);
      await rightPanel(page)
        .getByRole("tab", { name: /Settings/u })
        .click();
      const binding = rightPanel(page).getByRole("region", {
        name: "Source control",
      });
      await expect(
        binding.getByText("example/app on github.com"),
      ).toBeVisible();
      await expect(binding.getByText(/GitHub CLI signed out/u)).toBeVisible();
      await expectLayoutHolds(page);
      await shotOf(page, "project-source-control", "light");
      await binding
        .getByRole("link", { name: "Fix in Settings › Source control" })
        .click();
      await expect(page).toHaveURL(await urlOf("/settings/source-control"));
      await expect(page.getByText("Signed out", { exact: true })).toBeVisible();
      expectQuiet(watched);
    });
  },
);
