import { EXECUTOR_IDS } from "@maiaos/sdk";
import { expect, type Locator, type Page, test } from "@playwright/test";

import { answer, operationOf } from "../../codex/faked.ts";
import {
  type CodeHostCall,
  fakePullRequests,
} from "../../codex/faked/code-host.ts";
import { layNodeStatus } from "../../codex/faked/lay.ts";
import { idOf } from "../../seed/seed.ts";
import { nodeClientOf } from "../../stack/node.ts";
import { expectLayoutHolds } from "../layout/layout.ts";
import {
  expectQuiet,
  openIn,
  openRail,
  projectUrl,
  rightPanel,
  seededOf,
  shotOf,
  showPanel,
  sidebar,
  stackOf,
  THEMES,
  urlOf,
  watchPage,
} from "../layout/shell.ts";

/**
 * The Session tab on a worktree Session of the seeded Node: the Node's own
 * Git status, line totals and placement, with its pull requests and
 * sub-sessions laid over the page (the test Node runs no `gh` and spawns no
 * children here), and a stand-in host name over `node.status`, as in
 * `session-card.spec.ts`. The launcher and Mod+Shift+S toggle the tab; on a
 * phone it opens as the panel's sheet.
 */
type Json = Record<string, unknown>;

const AT = "2026-12-01T10:00:00.000Z";
const HOST_NAME = "build-box";
const REPOSITORY = "example/app";
/** Control on Linux and in this run: the Mod key of the shortcuts. */
const CHORD = "Control+Shift+S";

const pullRequestOf = (sessionId: string): Json => ({
  link: {
    allowedAuthors: [],
    createdAt: AT,
    linkId: "prlink_tab21",
    number: 21,
    repository: REPOSITORY,
    revision: "1",
    sessionId,
    updatedAt: AT,
    watching: false,
  },
  summary: {
    checks: "passing",
    draft: false,
    observedAt: AT,
    state: "open",
    title: "Show the Session tab",
    updatedAt: AT,
    url: `https://github.com/${REPOSITORY}/pull/21`,
  },
  wakes: { delivered: 0, skipped: 0 },
});

const parentOf = (parameters: unknown): unknown =>
  typeof parameters === "object" && parameters !== null
    ? Reflect.get(parameters, "parentSessionId")
    : undefined;

const statesOf = (parameters: unknown): readonly unknown[] =>
  [
    typeof parameters === "object" && parameters !== null
      ? Reflect.get(parameters, "states")
      : undefined,
  ].flat();

/** A child of `parent` as `session.list` lists it, `minutes` old. */
const childOf = (
  parent: Json,
  minutes: number,
  fields: { readonly state: string; readonly title: string },
): Json => {
  const { executor: _executor, worktree: _worktree, ...record } = parent;
  return {
    ...record,
    createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    id: `session_tab_child_${String(minutes)}`,
    parentSessionId: parent.id,
    ...fields,
  };
};

/** One running child and eleven earlier ones, laid over `session.list` for the Session's children. */
const layChildren = (page: Page, parent: Json) =>
  page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    if (
      operation?.method !== "session.list" ||
      parentOf(operation.parameters) !== parent.id
    ) {
      await route.fallback();
      return;
    }
    // The tab asks for the running children and the earlier ones apart, by state.
    const running = statesOf(operation.parameters).includes("running");
    await answer(route, operation.messageId, {
      items: running
        ? [childOf(parent, 1, { state: "running", title: "Running child" })]
        : Array.from({ length: 11 }, (_, index) =>
            childOf(parent, 12 - index, {
              state: "stopped",
              title: `Earlier child ${String(index + 1)}`,
            }),
          ),
      method: "session.list",
    });
  });

/** A new worktree Session in Docs on the seeded Node, named `title`. */
const worktreeSession = async (key: string, title: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.createSession(
    {
      commandId: `command_web_tab_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      tools: ["inbox", "secrets"],
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_tab_create_${key}` },
  );
  return session;
};

/** A worktree Session on the Node, with its pull request, children and host name laid over the page. */
const tabSession = async (page: Page) => {
  const key = `${test.info().project.name}_${String(Date.now())}`;
  const session = await worktreeSession(key, `Session tab of ${key}`);
  await fakePullRequests(page, ({ parameters }: CodeHostCall) => ({
    sessionId: parameters.sessionId,
    statuses:
      parameters.sessionId === session.id ? [pullRequestOf(session.id)] : [],
  }));
  await layChildren(page, session);
  await layNodeStatus(page, { hostName: HOST_NAME });
  return session;
};

const sessionTab = (page: Page) =>
  rightPanel(page).getByRole("tab", { exact: true, name: "Session" });

const tabPanel = (page: Page) =>
  page.getByRole("tabpanel", { name: /^Session$/u });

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

const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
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

const SHIP_AT = "2026-12-07T10:00:00.000Z";

/** The Node's ship preview and confirmation for `session`, laid over the page: the test Node has no code-host sign-in. */
const layShip = (
  page: Page,
  session: {
    readonly id: string;
    readonly worktree?: { readonly branch: string };
  },
  sent: string[],
) => {
  const branch = session.worktree?.branch ?? "";
  const preview = (commandId: string) => ({
    body: "",
    branch,
    commandId,
    commit: {
      author: { email: "1+octo@users.noreply.github.com", name: "Octo" },
      message: "Ship the Session tab",
    },
    deletions: 1,
    draft: false,
    files: [
      { deletions: 1, insertions: 3, path: "src/app.ts", status: "modified" },
    ],
    headRevision: "a".repeat(40),
    inputDigest: "d".repeat(64),
    insertions: 3,
    message: "Ship the Session tab",
    method: "session.git.ship.preview",
    proof: "p".repeat(43),
    pullRequest: { action: "create", base: "main" },
    push: { branch, commits: 1, repository: REPOSITORY },
    sessionId: session.id,
    title: "Ship the Session tab",
    totalFiles: 1,
    tree: "c".repeat(40),
    validUntil: new Date(Date.now() + 60 * 60_000).toISOString(),
  });
  return page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    const method = operation?.method ?? "";
    if (!method.startsWith("session.git.ship.")) {
      await route.fallback();
      return;
    }
    sent.push(method);
    /** A Node echoes the command ID each request sent. */
    const parameters = operation?.parameters;
    const commandId =
      typeof parameters === "object" && parameters !== null
        ? String(Reflect.get(parameters, "commandId"))
        : "";
    await answer(
      route,
      operation?.messageId,
      method === "session.git.ship.preview"
        ? preview(commandId)
        : {
            branch,
            commandId,
            committed: true,
            delivery: "new",
            method: "session.git.ship.confirm",
            pullRequest: {
              action: "created",
              number: 7,
              url: `https://github.com/${REPOSITORY}/pull/7`,
            },
            receipt: {
              actorId: "actor_local_user",
              aggregateRevision: "1",
              commandId,
              createdAt: SHIP_AT,
              eventCursor: "1",
              method: "session.git.ship.confirm",
              receiptId: "receipt_web_ship",
              schemaVersion: 1,
              state: "succeeded",
              target: { id: session.id, type: "session" },
              updatedAt: SHIP_AT,
            },
            repository: REPOSITORY,
            revision: "e".repeat(40),
            sessionId: session.id,
          },
    );
  });
};

/** The Session tab's Branch section: a phone opens the panel's sheet; a wider screen shows the pinned tab on load. */
const branchSection = async (page: Page) => {
  if (test.info().project.name === "mobile")
    await page.getByRole("button", { name: "Show Session details" }).click();
  await expect(sessionTab(page)).toHaveAttribute("aria-selected", "true");
  return tabPanel(page).getByRole("region", { name: "Branch" });
};

const meters = (parent: Locator) =>
  parent.getByRole("region", { name: "Resource meters" });
const expectFigures = async (parent: Locator) => {
  await Promise.all(
    (
      [
        ["CPU", "5%"],
        ["Memory", "24.7 GiB / 62.4 GiB"],
        ["Disk", "839 GiB / 1.50 TiB"],
      ] as const
    ).map(async ([label, value]) => {
      await expect(
        meters(parent).getByRole("meter", { name: label }),
      ).toHaveAttribute("aria-valuetext", value);
      await expect(
        meters(parent).getByText(value, { exact: true }),
      ).toBeVisible();
    }),
  );
};

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("the Session tab", { tag: "@flow:session-tab" }, () => {
  THEMES.map((theme) => {
    test(`context breakdown meter expands, shares visibility and holds layout in ${theme}`, async ({
      page,
    }, { project }) => {
      test.skip(
        !["desktop", "mobile"].includes(project.name),
        "Desktop and phone widths cover the dock and sheet.",
      );
      const mobile = project.name === "mobile";
      if (!mobile) await page.setViewportSize({ height: 900, width: 1440 });
      const watched = watchPage(page);
      await layNodeStatus(page, {
        hostHealth: {
          cpuUsedPercent: 12,
          diskFreeGib: 700,
          diskTotalGib: 1500,
          loadPerCpu: 0.25,
          memoryAvailableGib: 40,
          memoryTotalGib: 64,
          observedAt: AT,
          pressure: { level: "ok", resources: [] },
        },
        hostName: "Build machine",
      });
      let sawOptIn = false;
      await page.route("**/panel/api/operations", async (route) => {
        const operation = operationOf(route);
        if (operation?.method !== "session.show") {
          await route.fallback();
          return;
        }
        const parameters = operation.parameters;
        if (
          typeof parameters === "object" &&
          parameters !== null &&
          Reflect.get(parameters, "includeContextBreakdown") === true
        )
          sawOptIn = true;
        const upstream = await route.fetch();
        const body = (await upstream.json()) as {
          payload?: { ok?: boolean; result?: Record<string, unknown> };
        };
        if (body.payload?.ok === true && body.payload.result !== undefined) {
          body.payload.result.contextBreakdown = {
            basis: "reported",
            segments: [
              {
                basis: "estimated",
                kind: "system",
                percent: 6,
                tokens: 60_000,
              },
              {
                basis: "estimated",
                kind: "tools",
                percent: 11,
                tokens: 110_000,
              },
              {
                basis: "estimated",
                kind: "messages",
                percent: 18,
                tokens: 180_000,
              },
              {
                basis: "estimated",
                kind: "tool_outputs",
                percent: 6,
                tokens: 60_000,
              },
              { basis: "estimated", kind: "other", percent: 9, tokens: 90_000 },
            ],
            totalTokens: 500_000,
            windowTokens: 1_000_000,
          };
        }
        await route.fulfill({ json: body, status: upstream.status() });
      });

      const sessionId = idOf(await seededOf(), "work");
      await openIn(page, await projectUrl("web", `/s/${sessionId}`), { theme });
      await showPanel(page);
      const inspector = tabPanel(page);
      const nodeSection = inspector.getByRole("region", { name: "Node" });
      const detailsSection = inspector.getByRole("region", { name: "Details" });
      await expect(nodeSection.getByText("Build machine")).toBeVisible();
      await expect(meters(nodeSection)).toBeVisible();
      await expect(page.getByText(/resources$/iu)).toHaveCount(0);
      const ctx = detailsSection.getByRole("region", {
        name: "Session context",
      });
      await expect(ctx).toBeVisible();
      expect(sawOptIn).toBe(true);
      await expect(ctx.getByText("Last reported context")).toBeVisible();
      await expect(ctx.getByText("Est.", { exact: true })).toBeVisible();
      await expect(ctx.getByText("500k / 1m (50%)")).toBeVisible();
      const bar = ctx.getByRole("meter", { name: "Session context" });
      await expect(bar).toHaveAttribute("aria-valuenow", "50");
      await expect(bar.locator("span > span")).toHaveCount(5);
      await expect(ctx.getByText("System 6%")).toBeVisible();
      await expect(ctx.getByText("Unattributed 9%")).toBeVisible();

      const toggle = ctx.getByRole("button", {
        name: /Last reported context/u,
      });
      await toggle.scrollIntoViewIfNeeded();
      if (mobile) {
        const box = await toggle.boundingBox();
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await expect(ctx.getByText("180k · 18% win · 36% used")).toBeVisible();
      const openUsage = ctx.getByRole("button", { name: "Open Usage" });
      await expect(openUsage).toBeVisible();
      await openUsage.scrollIntoViewIfNeeded();
      await expectLayoutHolds(page);
      if (process.env.WEB_SHOTS_DIR) {
        await page.screenshot({
          path: `${process.env.WEB_SHOTS_DIR}/${project.name}-${theme}.png`,
        });
      }

      // Hiding meters hides Context + CPU/RAM/Disk together; re-enabling restores both.
      await meters(inspector)
        .getByRole("button", { name: "Hide resource meters" })
        .click();
      await expect(ctx).toHaveCount(0);
      await expect(meters(inspector)).toHaveCount(0);
      await page.evaluate(() => {
        window.localStorage.setItem("maia.shell.meters.visible", "on");
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: "maia.shell.meters.visible",
            newValue: "on",
          }),
        );
      });
      await expect(ctx).toBeVisible();
      await expect(meters(inspector)).toBeVisible();
      expectQuiet(watched);
    });
    test(`resource meters share readings and visibility in ${theme}`, async ({
      context,
      page,
    }, { project }) => {
      test.skip(
        !["desktop", "mobile"].includes(project.name),
        "The rail and phone sheet cover both layouts.",
      );
      const mobile = project.name === "mobile";
      const capture = async (target: Page, state: string) => {
        if (process.env.WEB_SHOTS_DIR)
          await shotOf(target, `resource-meters-${state}`, theme);
      };
      const watched = watchPage(page);
      // Share one sign-in across both tabs so opening Settings never rotates the first tab's cookie.
      await context.addInitScript(() => {
        if (window.location.origin !== "null")
          window.localStorage.setItem("maia.panel.remember", "true");
      });
      await layNodeStatus(page, {
        hostHealth: {
          cpuUsedPercent: 5,
          diskFreeGib: 697,
          diskTotalGib: 1536,
          loadPerCpu: 0.12,
          memoryAvailableGib: 37.7,
          memoryTotalGib: 62.4,
          observedAt: AT,
          pressure: { level: "warn", resources: ["memory"] },
        },
        hostName: "Build machine",
      });
      const sessionId = idOf(await seededOf(), "work");
      await openIn(page, await projectUrl("web", `/s/${sessionId}`), { theme });
      const rail = sidebar(page).getByRole("region", {
        name: "Machine health",
      });
      const inspector = tabPanel(page);
      await openRail(page);
      await expectFigures(rail);
      if (mobile) {
        await capture(page, "sidebar");
        await page.keyboard.press("Escape");
      }
      await showPanel(page);
      await expectFigures(inspector);
      const hide = meters(inspector).getByRole("button", {
        name: "Hide resource meters",
      });
      await hide.scrollIntoViewIfNeeded();
      if (mobile) {
        const box = await hide.boundingBox();
        expect(
          Math.min(box?.width ?? 0, box?.height ?? 0),
        ).toBeGreaterThanOrEqual(44);
      }
      await expectLayoutHolds(page);
      await capture(page, "inspector");
      await hide.click();
      await expect(meters(inspector)).toHaveCount(0);
      if (mobile) await page.keyboard.press("Escape");
      await openRail(page);
      await expect(rail.getByText("Under pressure")).toBeVisible();
      await expect(meters(rail)).toHaveCount(0);
      await capture(page, "hidden");
      await page.reload();
      await openRail(page);
      await expect(rail.getByText("Under pressure")).toBeVisible();
      await expect(meters(rail)).toHaveCount(0);

      const settings = await context.newPage();
      let unavailable = 0;
      await settings.route("**/panel/api/operations", (route) => {
        unavailable += 1;
        return route.fulfill({
          json: { error: { code: "unavailable" } },
          status: 503,
        });
      });
      await openIn(settings, await urlOf("/settings/appearance"), {
        signedIn: false,
        theme,
      });
      await expect.poll(() => unavailable).toBeGreaterThan(0);
      const toggle = settings.getByRole("checkbox", {
        name: "Show CPU, memory and disk meters",
      });
      await expect(toggle).toBeEnabled();
      await expect(toggle).not.toBeChecked();
      await toggle.focus();
      await toggle.press("Space");
      await expect(toggle).toBeChecked();
      await capture(settings, "appearance");
      await expectFigures(rail);
      await rail.getByRole("button", { name: "Hide resource meters" }).click();
      await expect(toggle).not.toBeChecked();
      await settings.close();
      expectQuiet(watched);
    });
  });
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

  test("Ship shows the Node's preview, ships once on Confirm and shows the pull request", async ({
    page,
  }) => {
    test.skip(
      !["desktop", "mobile"].includes(test.info().project.name),
      "Desktop and the phone width cover the dock and the sheet.",
    );
    const guards = watchPage(page);
    const session = await tabSession(page);
    const sent: string[] = [];
    await layShip(page, session, sent);
    await openIn(page, await projectUrl("docs", `/s/${session.id}`));
    const branch = await branchSection(page);

    await branch.getByRole("button", { name: "Ship" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      `Ship ${session.worktree?.branch ?? ""}?`,
    );
    await expect(dialog).toContainText(
      "It commits 1 file (+3 −1) as “Ship the Session tab” by Octo",
    );
    await expect(dialog).toContainText(
      "opens a pull request into main titled “Ship the Session tab”",
    );
    expect(sent).toEqual(["session.git.ship.preview"]);
    await expectLayoutHolds(page);
    await shoot(page, `session-ship-preview-${test.info().project.name}`);

    await dialog.getByRole("button", { name: "Ship" }).click();
    await expect(dialog).toBeHidden();
    await expect(branch.getByRole("status")).toHaveText(
      `Shipped: pull request #7 created, https://github.com/${REPOSITORY}/pull/7. Receipt receipt_web_ship.`,
    );
    expect(sent).toEqual([
      "session.git.ship.preview",
      "session.git.ship.confirm",
    ]);
    await shoot(page, `session-ship-done-${test.info().project.name}`);
    expectQuiet(guards);
  });

  test("Ship on a Session the Node cannot ship says why and ships nothing", async ({
    page,
  }) => {
    test.skip(
      !["desktop", "mobile"].includes(test.info().project.name),
      "Desktop and the phone width cover the dock and the sheet.",
    );
    const session = await tabSession(page);
    await openIn(page, await projectUrl("docs", `/s/${session.id}`));
    const branch = await branchSection(page);
    // The test Node's worktree has no github.com remote and no code-host sign-in: it refuses.
    await branch.getByRole("button", { name: "Ship" }).click();
    await expect(branch.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(branch.getByRole("button", { name: "Ship" })).toBeEnabled();
    await shoot(page, `session-ship-refused-${test.info().project.name}`);
  });
});
