import { expect, type Page, test } from "@playwright/test";

import { fakeReads } from "../codex/faked.ts";
import { PROJECTS } from "../flows/fixture.ts";
import { idOf } from "../seed/seed.ts";
import {
  chooseTheme,
  closeSidebar,
  collectErrors,
  crumbsOf,
  expectAccessibleInBothThemes,
  expectNoViolations,
  isNarrow,
  menuButton,
  openProject,
  openSidebar,
  paneOf,
  paneToggle,
  setPane,
  shot,
  showThreads,
  sidebarOf,
  signIn,
} from "../stack/page.ts";
import { type Stack, startStack, stopStack } from "../stack/stack.ts";

const run: { stack?: Stack } = {};

const stackOf = (): Stack => {
  if (run.stack === undefined) throw new Error("The test Node did not start.");
  return run.stack;
};

const transcript = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

const sectionOf = (page: Page, bucket: string) =>
  paneOf(page).locator(`section[aria-labelledby="threads-${bucket}"]`);

/** What each sub-session of the Web Project shows in the sidebar, newest first. */
const TREE = [
  { age: "4m", mark: undefined, title: "Refactor the parser" },
  {
    age: "19m",
    mark: { glyph: "?", name: "input" },
    title: "Approve the migration",
  },
  {
    age: "1h",
    mark: { glyph: "!", name: "blocked" },
    title: "Fix the flaky test",
  },
  { age: "3h", mark: undefined, title: "Index the changelog" },
  { age: "12h", mark: undefined, title: "Review the pull request" },
  { age: "3d", mark: undefined, title: "Update the docs" },
] as const;

/** Opens a Session from Threads, whichever the screen: a narrow screen shuts the pane after. */
const openThread = async (page: Page, title: string) => {
  await showThreads(page);
  await paneOf(page).getByRole("link", { name: title }).click();
  await expect(crumbsOf(page)).toContainText(title);
};

test.describe(
  "the three panes on a test Node",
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

    test("draws the tree: each Project with its Sessions, their marks and ages", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openSidebar(page);
      const sidebar = sidebarOf(page);
      await expect(
        sidebar.getByRole("heading", { name: "Projects" }),
      ).toBeVisible();
      const web = sidebar.getByRole("list", {
        name: "Sessions of web-fixture",
      });
      await expect(web.getByRole("link")).toHaveText(
        TREE.map(({ title }) => new RegExp(`^${title}`, "u")),
      );
      await Promise.all(
        TREE.map(async ({ age, mark, title }) => {
          const row = web.getByRole("link", { name: title });
          await expect(row.locator("span.tabular-nums")).toHaveText(age);
          const marker = row.locator("[data-mark]");
          if (mark === undefined) await expect(marker).toHaveCount(0);
          else {
            await expect(marker).toHaveAttribute("data-mark", mark.name);
            await expect(marker).toHaveText(mark.glyph);
          }
        }),
      );
      // The major Session is the Project's own row, not a line under it.
      await expect(
        sidebar.getByRole("link", { name: "Web app thread" }),
      ).toHaveCount(0);
      await expectNoViolations(page);
      await closeSidebar(page);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("shows a quiet needs-you count on a folded Project and filters the Projects in the page", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openSidebar(page);
      const sidebar = sidebarOf(page);
      const count = sidebar.locator('[data-count="needs-you"]');
      await expect(count).toHaveCount(0);
      await sidebar
        .getByRole("button", { name: "Sessions of docs-fixture" })
        .click();
      await expect(count).toHaveCount(1);
      await expect(count).toContainText("2");
      await expect(
        sidebar.getByRole("list", { name: "Sessions of docs-fixture" }),
      ).toBeHidden();
      await sidebar
        .getByRole("button", { name: "Sessions of docs-fixture" })
        .click();
      await expect(count).toHaveCount(0);

      const filter = sidebar.getByRole("button", { name: "Filter projects" });
      await expect(filter).toHaveAttribute("aria-pressed", "false");
      await filter.click();
      await expect(filter).toHaveAttribute("aria-pressed", "true");
      await sidebar
        .getByRole("searchbox", { name: "Filter projects" })
        .fill("docs");
      await expect(
        sidebar.getByRole("link", { exact: true, name: "web-fixture" }),
      ).toBeHidden();
      await expect(
        sidebar.getByRole("link", { exact: true, name: "docs-fixture" }),
      ).toBeVisible();
      await sidebar
        .getByRole("searchbox", { name: "Filter projects" })
        .fill("nothing");
      await expect(sidebar.getByText("No Project matches")).toBeVisible();
      await closeSidebar(page);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("opens a Project on its major Session", async ({ page }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openProject(page, "web");
      expect(new URL(page.url()).searchParams.get("session")).toBeNull();
      await expect(crumbsOf(page).getByRole("link")).toHaveCount(0);
      await expect(transcript(page)).toContainText(
        "Fixed in Web app thread. All 120 tests pass.",
      );
      await expect(transcript(page)).toContainText(
        "Run pnpm test and tell me what fails.",
      );
      await expect(
        page.getByRole("textbox", { name: "Message" }),
      ).toBeVisible();

      await openProject(page, "docs");
      await expect(transcript(page)).toContainText("Fixed in Docs thread.");
      await expect(transcript(page)).not.toContainText("Web app thread");
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("groups Threads in four sections with the right counts", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openProject(page, "web");
      await showThreads(page);
      const pane = paneOf(page);
      await expect(pane.getByRole("tab", { name: "Threads" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(pane.getByRole("heading", { level: 2 })).toHaveText([
        /^Needs you\s*2$/u,
        /^Working\s*2$/u,
        /^Idle\s*1$/u,
        /^Done\s*1$/u,
      ]);
      const needs = sectionOf(page, "needsYou");
      await expect(needs).toContainText("Approve the migration");
      await expect(needs).toContainText("Approval needed");
      await expect(needs).toContainText("Fix the flaky test");
      await expect(needs).toContainText("Failed");
      await expect(needs.locator('[data-marker="needsYou"]')).toHaveCount(2);
      await expect(needs.locator('[data-harness="claude-code"]')).toHaveCount(
        2,
      );
      await expect(sectionOf(page, "working")).toContainText(
        "Refactor the parser",
      );
      await expect(sectionOf(page, "working")).toContainText(
        "Index the changelog",
      );
      await expect(sectionOf(page, "idle")).toContainText(
        "Review the pull request",
      );
      await expect(sectionOf(page, "idle")).toContainText("Ready");
      await expect(sectionOf(page, "done")).toContainText("Update the docs");
      // The major Session is the centre, not a thread.
      await expect(
        pane.getByRole("link", { name: "Web app thread" }),
      ).toHaveCount(0);

      await openProject(page, "docs");
      await showThreads(page);
      await expect(pane.getByRole("heading", { level: 2 })).toHaveText([
        /^Needs you\s*2$/u,
        /^Working\s*0$/u,
        /^Idle\s*0$/u,
        /^Done\s*0$/u,
      ]);
      // One waits on a status, the other on the Node's attention flag.
      await expect(sectionOf(page, "needsYou")).toContainText(
        "Asked you a question",
      );
      await expect(sectionOf(page, "needsYou")).toContainText(
        "Approval needed",
      );
      await expect(
        sectionOf(page, "needsYou").locator('[data-harness="codex-cli"]'),
      ).toHaveCount(1);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("opens a thread in the centre as #project › title and goes back to the major Session", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openProject(page, "web");
      const narrow = await isNarrow(page);
      await openThread(page, "Approve the migration");
      const id = idOf(stackOf().seeded, "approve");
      expect(new URL(page.url()).searchParams.get("session")).toBe(id);
      await expect(
        crumbsOf(page).getByRole("link", { name: "#web-fixture" }),
      ).toBeVisible();
      await expect(transcript(page)).toContainText(
        "Work on: Approve the migration.",
      );
      // A narrow screen shuts the pane that covers the page; a wide one keeps it beside the centre.
      await expect(paneToggle(page)).toHaveAttribute(
        "aria-expanded",
        String(!narrow),
      );

      await setPane(page, true);
      await paneOf(page).getByRole("tab", { name: "Threads" }).click();
      await expect(
        paneOf(page).getByRole("link", { name: "Approve the migration" }),
      ).toHaveAttribute("aria-current", "page");
      await openSidebar(page);
      await expect(
        sidebarOf(page).getByRole("link", { name: "Approve the migration" }),
      ).toHaveAttribute("aria-current", "page");
      await closeSidebar(page);
      await expectAccessibleInBothThemes(page);

      await crumbsOf(page).getByRole("link", { name: "#web-fixture" }).click();
      await expect(crumbsOf(page)).toContainText(PROJECTS.web.name);
      await expect(transcript(page)).toContainText("Fixed in Web app thread.");
      expect(errors, "console errors").toEqual([]);
    });

    test("opens and shuts the right pane with the top bar's toggle", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      const narrow = await isNarrow(page);
      const toggle = paneToggle(page);
      await expect(toggle).toHaveAttribute("aria-controls", "right-pane");
      // It opens with a wide window and shuts with a narrow one.
      await expect(toggle).toHaveAttribute("aria-expanded", String(!narrow));
      await setPane(page, narrow);
      await setPane(page, !narrow);
      await setPane(page, narrow);
      if (narrow) {
        await setPane(page, true);
        // A tap on the page beside the open pane shuts it.
        await page
          .locator('[data-scrim="right-pane"]')
          .click({ position: { x: 40, y: 400 } });
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        await expect(paneOf(page)).toBeHidden();
        // The Menu button shuts an open pane, so the sidebar never opens under it.
        await setPane(page, true);
        await menuButton(page).click();
        await expect(paneOf(page)).toBeHidden();
        await expect(sidebarOf(page)).toBeVisible();
        await closeSidebar(page);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("switches to Details and shows what the record carries, with Rename, Stop and Archive", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openProject(page, "web");
      await showThreads(page);
      await paneOf(page).getByRole("tab", { name: "Details" }).click();
      const record = paneOf(page).getByTestId("session-record");
      await expect(record).toContainText("idle");
      await expect(record.locator("code").first()).toHaveText(
        "maia/web-app-thread",
      );
      await expect(record).toContainText("main");
      await expect(record).toContainText("0123456");
      await expect(record).toContainText("claude-code");
      await expect(record).toContainText("opus");
      await expect(record).toContainText("high");
      await Promise.all(
        ["Rename", "Stop", "Archive"].map((name) =>
          expect(
            paneOf(page).getByRole("button", { exact: true, name }),
          ).toBeEnabled(),
        ),
      );
      // The Session has no goal yet and the record carries no held tasks.
      await expect(
        paneOf(page).getByRole("region", { name: "Goal" }),
      ).toContainText("Goal: none yet.");
      await expect(paneOf(page)).not.toContainText(/held/iu);
      await paneOf(page).getByRole("tab", { name: "Threads" }).click();
      await expect(paneOf(page).getByRole("heading", { level: 2 })).toHaveCount(
        4,
      );
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test(
      "asks before it stops or archives a Session",
      { tag: "@flow:older-session-manage" },
      async ({ page }) => {
        const errors = collectErrors(page);
        await signIn(page, stackOf());
        await openProject(page, "web");
        await showThreads(page);
        await paneOf(page).getByRole("tab", { name: "Details" }).click();
        await paneOf(page)
          .getByRole("button", { exact: true, name: "Stop" })
          .click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toContainText("Stop this Session?");
        await expect(
          dialog.getByRole("button", { name: "Stop Session" }),
        ).toBeVisible();
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
        await paneOf(page)
          .getByRole("button", { exact: true, name: "Archive" })
          .click();
        await expect(dialog).toContainText("Archive this Session?");
        await expect(dialog).toContainText("remove its worktree");
        await expectNoViolations(page);
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
        await expectAccessibleInBothThemes(page);
        expect(errors, "console errors").toEqual([]);
      },
    );

    test(
      "offers the harness the Session runs on, and queues or steers a running turn",
      { tag: "@flow:older-steer-queue" },
      async ({ page }) => {
        const errors = collectErrors(page);
        await signIn(page, stackOf());
        await openProject(page, "web");
        const field = page.getByRole("textbox", { name: "Message" });
        await expect(field).toHaveAttribute(
          "placeholder",
          "Ask or start a task...",
        );
        await expect(
          page.getByRole("button", { name: "Attach" }),
        ).toHaveAttribute("aria-disabled", "true");
        const send = page.getByRole("button", { exact: true, name: "Send" });
        await expect(send).toBeDisabled();
        await field.fill("Run the tests again.");
        await expect(send).toBeEnabled();
        const selector = page.getByTestId("harness-selector");
        await expect(selector.getByLabel("Harness")).toBeDisabled();
        await expect(selector.getByLabel("Harness")).toHaveValue("claude-code");
        // The page lists no harnesses yet, so the one option is the Session's own.
        await expect(
          selector.getByLabel("Harness").locator("option"),
        ).toHaveText(["claude-code"]);
        await expect(selector.locator('[data-field="model"]')).toHaveText(
          "opus",
        );
        await expect(selector.locator('[data-field="effort"]')).toHaveText(
          "high",
        );

        await openThread(page, "Refactor the parser");
        await expect(field).toHaveAttribute(
          "placeholder",
          "A turn is running. Your message queues behind it.",
        );
        const how = page.getByRole("radiogroup", {
          name: "How a message reaches the running turn",
        });
        await how.getByRole("radio", { name: "Steer" }).click();
        await expect(field).toHaveAttribute(
          "placeholder",
          "A turn is running. Your message steers it live.",
        );
        await expect(
          page.getByRole("button", { exact: true, name: "Steer" }).last(),
        ).toBeVisible();
        await expectAccessibleInBothThemes(page);
        expect(errors, "console errors").toEqual([]);
      },
    );

    test("takes a tab stop once the turns overflow and scrolls from the keyboard", async ({
      page,
    }) => {
      const errors = collectErrors(page);
      await signIn(page, stackOf());
      await openProject(page, "web");
      // A window this short cannot hold the five messages of the major Session.
      const width = page.viewportSize()?.width ?? 1280;
      await page.setViewportSize({ height: 420, width });
      const region = transcript(page);
      await expect(region).toHaveAttribute("tabindex", "0");
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBe(0);
      await region.focus();
      await expect(region).toBeFocused();
      await page.keyboard.press("PageUp");
      // The turns lay out from the bottom, so a scroll toward older turns is negative.
      await expect
        .poll(() => region.evaluate((node) => node.scrollTop))
        .toBeLessThan(0);
      await expectAccessibleInBothThemes(page);
      expect(errors, "console errors").toEqual([]);
    });

    test("captures a major Session with Threads, a focused sub-session and Details, dark and light", async ({
      page,
    }, testInfo) => {
      const errors = collectErrors(page);
      const project = testInfo.project.name;
      await signIn(page, stackOf());
      await openProject(page, "web");
      const states = async (theme: "dark" | "light") => {
        const name = `${project}-${theme}`;
        await showThreads(page);
        await expectNoViolations(page);
        await shot(page, `${name}-major-threads`);
        // The Session shows in the centre: a narrow screen shuts the pane when it picks one.
        await openThread(page, "Fix the flaky test");
        await expectNoViolations(page);
        await shot(page, `${name}-sub-session`);
        await setPane(page, true);
        await paneOf(page).getByRole("tab", { name: "Details" }).click();
        await expectNoViolations(page);
        await shot(page, `${name}-details`);
        await crumbsOf(page)
          .getByRole("link", { name: "#web-fixture" })
          .click();
        await expect(crumbsOf(page)).toContainText(PROJECTS.web.name);
      };
      await states("dark");
      await chooseTheme(page, "Light");
      await states("light");
      expect(errors, "console errors").toEqual([]);
    });

    test(
      "renames a Session through the Node and keeps the name after a reload",
      { tag: "@flow:older-session-manage" },
      async ({ page }) => {
        const errors = collectErrors(page);
        await signIn(page, stackOf());
        await openProject(page, "web");
        await openThread(page, "Review the pull request");
        await setPane(page, true);
        const pane = paneOf(page);
        // A Session opened from Threads shows its Details first.
        await expect(
          pane.getByRole("tab", { name: "Details" }),
        ).toHaveAttribute("aria-selected", "true");
        await pane.getByRole("button", { exact: true, name: "Rename" }).click();
        await pane
          .getByRole("textbox", { name: "Session title" })
          .fill("Review the changes");
        await pane.getByRole("button", { name: "Save title" }).click();
        await expect(crumbsOf(page)).toContainText("Review the changes");
        await expect(
          pane.getByRole("textbox", { name: "Session title" }),
        ).toBeHidden();

        await page.reload();
        await expect(crumbsOf(page)).toContainText("Review the changes");
        await openSidebar(page);
        await expect(
          sidebarOf(page).getByRole("link", { name: "Review the changes" }),
        ).toBeVisible();
        await expect(
          sidebarOf(page).getByRole("link", {
            name: "Review the pull request",
          }),
        ).toHaveCount(0);
        await closeSidebar(page);
        await expectAccessibleInBothThemes(page);
        expect(errors, "console errors").toEqual([]);
      },
    );
  },
);
