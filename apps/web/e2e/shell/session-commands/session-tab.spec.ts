import { expect, type Locator, type Page, test } from "@playwright/test";

import { nodeClientOf } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  projectUrl,
  rightPanel,
  stackOf,
  watchPage,
} from "../layout/shell.ts";

import {
  HOST_NAME,
  sessionTab,
  shoot,
  tabPanel,
  tabSession,
  worktreeSession,
} from "./session-tab/tab-steps.ts";

/**
 * The Session tab on a worktree Session of the seeded Node: the Node's own
 * Git status, line totals and placement, with its pull requests and
 * sub-sessions laid over the page (the test Node runs no `gh` and spawns no
 * children here), and a stand-in host name over `node.status`, as in
 * `session-card.spec.ts`. The launcher and Mod+Shift+S toggle the tab; on a
 * phone it opens as the panel's sheet.
 */

/** Control on Linux and in this run: the Mod key of the shortcuts. */
const CHORD = "Control+Shift+S";

const expectCopyPath = async (page: Page, sessionId: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.showSession(
    { includeWorktreePath: true, sessionId },
    { messageId: "request_web_tab_worktree_path" },
  );
  const path = session.worktree?.path;
  if (path === undefined) throw new Error("The fixture has no worktree path.");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const worktree = tabPanel(page).getByRole("region", { name: "Worktree" });
  await expect(worktree.getByText(path, { exact: true })).toBeVisible();
  await worktree.getByRole("button", { name: "Copy path" }).click();
  await expect(worktree.getByText("Path copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(path);
};

/** Runs the launcher row that `query` finds first, by its name. */
const launch = async (
  page: Page,
  query = "Toggle Session",
  row = /^Toggle Session tab/u,
) => {
  await page.keyboard.press("Control+k");
  const launcher = page.getByRole("dialog", { name: "Launcher" });
  await launcher.getByRole("combobox").fill(query);
  await launcher.getByRole("option", { name: row }).first().click();
  await expect(launcher).toBeHidden();
};

/** The tab's sections from the Node and the laid-over reads, and no line the Node did not give. */
const expectSections = async (panel: Locator, branch: string) => {
  const section = (name: string) => panel.getByRole("region", { name });
  const line = (name: string, label: string) =>
    section(name).locator(`dt:text-is("${label}") + dd`);
  await expect(section("Node").getByText(HOST_NAME)).toBeVisible();
  const worktree = section("Worktree");
  await expect(worktree.getByText(HOST_NAME)).toBeVisible();
  await expect(
    worktree.getByRole("button", { name: "Open in editor" }),
  ).toHaveCount(0);
  await expect(
    worktree.getByRole("button", { name: "Copy path" }),
  ).toBeVisible();
  await expect(line("Node", "Sessions")).toHaveText(/^\d+ of \d+ active$/u);
  await expect(line("Details", "Tool set")).toHaveText("inbox, secrets");
  await expect(line("Branch", "Branch")).toHaveText(branch);
  await expect(line("Branch", "Head")).toHaveText(/^[0-9a-f]{7}$/u);
  // A new worktree tracks no upstream: that line stays out.
  await expect(section("Branch").locator('dt:text-is("Upstream")')).toHaveCount(
    0,
  );
  await expect(line("Changes", "Lines")).toHaveText(/^\+\d+ −\d+$/u);
  await expect(line("Changes", "Files")).toHaveText(/^\d+$/u);
  const pr = section("Pull requests").getByRole("link", { name: /#21/u });
  await expect(pr).toBeVisible();
  // The state glyph and the checks' word are the link's own: Open, then Passed.
  await expect(pr.getByRole("img", { name: "Open" })).toBeVisible();
  await expect(pr.getByText("Passed", { exact: true })).toHaveCount(1);
  const lineage = section("Sub-sessions");
  await expect(lineage.getByText("Running child")).toBeVisible();
  await expect(lineage.getByText("1 min ago", { exact: true })).toBeVisible();
  await expect(
    lineage.getByText("Earlier child 1", { exact: true }),
  ).toBeHidden();
  return lineage;
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("the Session tab", { tag: "@flow:session-tab" }, () => {
  test("Mod+Shift+S and the launcher toggle it on the desktop, and its links open Changes and Pull request", async ({
    page,
  }) => {
    test.skip(
      test.info().project.name !== "desktop",
      "The phone has its own test; the tablets take the drawer path the phone checks.",
    );
    await page.setViewportSize({ height: 900, width: 1440 });
    const guards = watchPage(page);
    const session = await tabSession(page);
    await openIn(page, await projectUrl("docs", `/s/${session.id}`));
    // A Session's page opens on its pinned Session tab; the chord folds the panel and brings it back.
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveCount(0);
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    const lineage = await expectSections(
      tabPanel(page),
      session.worktree?.branch ?? "",
    );
    await expectCopyPath(page, session.id);
    const toggle = lineage.getByRole("button", { name: "11 earlier" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.locator(`#${String(await toggle.getAttribute("aria-controls"))}`),
    ).toBeVisible();
    await expect(lineage.getByText("Page 1 of 2")).toBeVisible();
    await expect(lineage.getByText("Earlier child 11")).toBeVisible();
    await lineage.getByRole("button", { name: "Older" }).click();
    await expect(lineage.getByText("Page 2 of 2")).toBeVisible();
    await expect(
      lineage.getByText("Earlier child 1", { exact: true }),
    ).toBeVisible();
    await expectLayoutHolds(page);
    await shoot(page, "session-tab-1440");

    await tabPanel(page).getByRole("button", { name: "Open Changes" }).click();
    await expect(
      rightPanel(page).getByRole("tab", { name: /^Changes( |$)/u }),
    ).toHaveAttribute("aria-selected", "true");
    // The tab shows no longer: the chord brings it back, and folds the panel while it shows.
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveCount(0);

    await launch(page);
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await tabPanel(page)
      .getByRole("button", { name: "Open Pull request" })
      .click();
    await expect(
      rightPanel(page).getByRole("tab", { name: /^Pull request( |$)/u }),
    ).toHaveAttribute("aria-selected", "true");

    // The chord brings the tab to the front, and the dock keeps it there across a reload.
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await page.reload();
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await expect(
      tabPanel(page).getByRole("region", { name: "Branch" }),
    ).toBeVisible();

    // The tab follows focus: a jump to another Session shows that Session's branch, never the last one's.
    const key = `focus_${String(Date.now())}`;
    const other = await worktreeSession(key, `Other tab Session ${key}`);
    await launch(page, `Other tab Session ${key}`, /Other tab Session/u);
    await expect(page).toHaveURL(new RegExp(`/s/${other.id}$`, "u"));
    const branchLine = tabPanel(page).locator('dt:text-is("Branch") + dd');
    await expect(branchLine).toHaveText(other.worktree?.branch ?? "");
    await expect(tabPanel(page)).not.toContainText(
      session.worktree?.branch ?? "",
    );
    expectQuiet(guards);
  });

  test("on a phone the Session header, launcher and chord open the panel's sheet", async ({
    page,
  }) => {
    test.skip(
      test.info().project.name !== "mobile",
      "The desktop has its own test.",
    );
    const guards = watchPage(page);
    const session = await tabSession(page);
    await openIn(page, await projectUrl("docs", `/s/${session.id}`));
    await expect(rightPanel(page)).toBeHidden();

    await page.getByRole("button", { name: "Show Session details" }).click();
    await expect(page.getByRole("dialog", { name: "Panel" })).toBeVisible();
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(rightPanel(page)).toBeHidden();

    await launch(page);
    await expect(page.getByRole("dialog", { name: "Panel" })).toBeVisible();
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await expectSections(tabPanel(page), session.worktree?.branch ?? "");
    await expectCopyPath(page, session.id);
    await expectLayoutHolds(page);
    await shoot(page, "session-tab-390");

    // The chord closes the tab and opens it again in the sheet.
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveCount(0);
    await page.keyboard.press(CHORD);
    await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("dialog", { name: "Panel" })).toBeVisible();
    expectQuiet(guards);
  });
});
