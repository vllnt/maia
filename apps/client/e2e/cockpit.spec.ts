import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";

const SCREENSHOTS = "../../.artifacts/cockpit-screenshots";

const run = (page: Page) =>
  Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));

/** Console errors and uncaught exceptions fail every journey. */
const watchErrors = (page: Page) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
};

const openCockpit = async (page: Page, path = "/") => {
  await run(page);
  const errors = watchErrors(page);
  await page.goto(path);
  await expect(
    page
      .getByRole("group", { exact: true, name: "Sessions: 18" })
      .or(page.getByRole("heading", { level: 2, name: "Sessions" }))
      .first(),
  ).toBeVisible();
  return errors;
};

const selected = (page: Page) => page.locator('[aria-label$=", selected"]');

const calls = (page: Page) => Effect.runPromise(recordedCalls(page));

const mutations = async (page: Page) => {
  const recorded = await calls(page);
  return recorded
    .map((call) => call.method)
    .filter((method) =>
      [
        "session.archive",
        "session.create",
        "session.resume",
        "session.start",
        "session.stop",
        "turn.interrupt",
        "turn.send",
      ].includes(method),
    );
};

test("@desktop keyboard triage walks attention by exact ID and confirms a stop", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("j");
  await expect(selected(page)).toHaveCount(1);
  const first = await selected(page).getAttribute("aria-label");
  await page.keyboard.press("j");
  await expect(selected(page)).not.toHaveAttribute("aria-label", first ?? "");
  await page.keyboard.press("k");
  await expect(selected(page)).toHaveAttribute("aria-label", first ?? "");
  expect(first).toMatch(
    /^Needs approval: Project \d+, session_\d+_\d+, selected$/u,
  );
  const sessionId = /(session_\d+_\d+)/u.exec(first ?? "")?.[1] ?? "";
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${sessionId}$`, "u"));
  await expect(
    page.getByRole("region", { name: `Session ${sessionId}` }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/$/u);
  await expect(selected(page)).toHaveAttribute("aria-label", first ?? "");
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Search", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await page.keyboard.press("a");
  const archive = page.getByRole("dialog", { name: "Archive Session?" });
  await expect(archive.getByText(/^Project \d+ · .+ stops;/u)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(archive).toHaveCount(0);
  await page.keyboard.press("x");
  const confirm = page.getByRole("dialog", { name: "Stop Session?" });
  await expect(
    confirm.getByText(
      /^Project \d+ · (?:Codex|Claude Code) stops\. Queued messages are dropped\. You can resume it later\.$/u,
    ),
  ).toBeVisible();
  expect(await mutations(page)).toEqual([]);
  await confirm.getByRole("button", { exact: true, name: "Stop" }).click();
  await expect(page.getByText("Stopped.", { exact: true })).toBeVisible();
  const stopsSeen = await calls(page);
  const stops = stopsSeen.filter((call) => call.method === "session.stop");
  expect(
    stops.map((call) => [
      call.parameters.sessionId,
      call.parameters.expectedRevision,
    ]),
  ).toEqual([[sessionId, "3"]]);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-attention.png` });
  expect(errors).toEqual([]);
});

test("@desktop the launcher opens Projects and Sessions by route and runs commands without mutating", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("ControlOrMeta+k");
  const launcher = page.getByRole("dialog", { name: "Launcher" });
  const search = launcher.getByRole("textbox");
  await expect(search).toBeFocused();
  await search.fill("Project 5");
  await expect(
    launcher.getByRole("button", {
      name: /^Project 5; Project · Workspace 2, active$/u,
    }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(launcher).toHaveCount(0);
  await expect(page).toHaveURL(/\/p\/project_5$/u);
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Project 5" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill("session_5_2");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/session_5_2$/u);
  await expect(
    page.getByRole("region", { name: "Session session_5_2" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/p\/project_5$/u);
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(">new");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await mutations(page)).toEqual([]);
  expect(errors).toEqual([]);
});

type Recorded = Awaited<ReturnType<typeof calls>>;

/** Waits until the batch settled: two items sent and one refused. */
const awaitSettled = async (results: Locator) => {
  await expect(results.getByRole("listitem")).toHaveCount(3);
  await expect(results.getByText("sent", { exact: true })).toHaveCount(2);
  await expect(results.getByText("session.start: saturated")).toBeVisible();
};

/** The text sits inside the sheet and shows in full, wrapping, never cut off. */
const expectWhole = async (sheet: Locator, text: Locator) => {
  const [outer, inner] = await Promise.all([
    sheet.boundingBox(),
    text.boundingBox(),
  ]);
  expect(outer).not.toBeNull();
  expect(inner).not.toBeNull();
  if (outer === null || inner === null) return;
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
  expect(
    await text.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
};

/**
 * Each sent item names the receipt of its first turn; the refused one names
 * its Session's creation receipt next to the Node's refusal. Every task and
 * receipt line shows whole inside the sheet.
 */
const expectReceipts = async (
  sheet: Locator,
  results: Locator,
  recorded: Recorded,
) => {
  const commandIds = (method: string) =>
    recorded
      .filter((call) => call.method === method)
      .map((call) => String(call.parameters.commandId));
  const sends = commandIds("turn.send");
  expect(sends).toHaveLength(2);
  const refused = results.getByText(/^session\.start: saturated · receipt /u);
  const lines = [
    ...["1. Fix login", "2. Update docs", "3. Add tests"].map((task) =>
      results.getByText(task, { exact: true }),
    ),
    ...sends.map((commandId) =>
      results.getByText(`3 receipts, last receipt_${commandId}`, {
        exact: true,
      }),
    ),
    refused,
  ];
  await Promise.all(
    lines.map(async (line) => {
      await expect(line).toBeVisible();
      await expectWhole(sheet, line);
    }),
  );
  const created = /receipt receipt_(\S+)$/u.exec(
    (await refused.textContent()) ?? "",
  )?.[1];
  expect(commandIds("session.create")).toContain(created);
};

test("@desktop bulk create previews the exact list, confirms once and reports each item", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("b");
  const sheet = page.getByRole("dialog", {
    name: "Create Sessions from task lines",
  });
  await sheet.getByRole("button", { exact: true, name: "Project 1" }).click();
  await sheet.getByRole("button", { exact: true, name: "account-0" }).click();
  await sheet
    .getByRole("textbox", { name: "Tasks, one per line" })
    .fill("Fix login\n\n  Update docs  \nAdd tests");
  await sheet.getByRole("button", { exact: true, name: "Preview" }).click();
  await expect(
    sheet.getByText("3 Sessions to create", { exact: true }),
  ).toBeVisible();
  await expect(
    sheet.getByText(/runs at most 2 Sessions at once/u),
  ).toBeVisible();
  await Promise.all(
    [
      "Project: Project 1",
      "Checkout: main",
      "Agent: Codex",
      "Account: account-0",
    ].map((line) =>
      expect(sheet.getByText(line, { exact: true })).toBeVisible(),
    ),
  );
  await expect(sheet.getByText(/^Confirm by .+\.$/u)).toBeVisible();
  await expect(sheet.getByText("2. Update docs")).toBeVisible();
  expect(await mutations(page)).toEqual([]);
  await sheet
    .getByRole("button", { exact: true, name: "Create 3 Sessions" })
    .click();
  const results = sheet.getByRole("list", { name: "Creation results" });
  await awaitSettled(results);
  const recorded = await calls(page);
  const creates = recorded.filter((call) => call.method === "session.create");
  expect(creates).toHaveLength(3);
  expect(new Set(creates.map((call) => call.parameters.commandId)).size).toBe(
    3,
  );
  expect(
    creates.every(
      (call) =>
        call.parameters.workspaceId === "workspace_1" &&
        call.parameters.connectionId === "connection_0",
    ),
  ).toBe(true);
  const sentTexts = recorded
    .filter((call) => call.method === "turn.send")
    .map((call) => (call.parameters.input as { text: string }).text);
  expect(sentTexts).toHaveLength(2);
  expect(
    sentTexts.every((text) =>
      ["Add tests", "Fix login", "Update docs"].includes(text),
    ),
  ).toBe(true);
  expect(JSON.stringify(recorded)).not.toMatch(/"all"/u);
  await expectReceipts(sheet, results, recorded);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-bulk-results.png` });
  await sheet
    .getByRole("button", { exact: true, name: "Retry the unfinished items" })
    .click();
  await expect(results.getByText("session.start: saturated")).toBeVisible();
  const retriedSeen = await calls(page);
  const retried = retriedSeen.filter(
    (call) => call.method === "session.create",
  );
  expect(new Set(retried.map((call) => call.parameters.commandId)).size).toBe(
    3,
  );
  await sheet.getByRole("button", { exact: true, name: "Done" }).click();
  expect(errors).toEqual([]);
});

test("@desktop the focused Session sends with the keyboard and waits for the final reply", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill("session_1_0");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/s\/session_1_0$/u);
  const detail = page.getByRole("region", { name: "Session session_1_0" });
  await expect(detail.getByText("Seed reply 2")).toBeVisible();
  await expect(
    detail.getByText(/^Project 1 · Codex · account-0$/u),
  ).toBeVisible();
  // The composer sits in the shell's command dock, under the quick navigation.
  const composer = page
    .getByRole("region", { name: "Message composer" })
    .getByRole("textbox", { name: "Message this Session" });
  await composer.fill("Ship the fix");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByText("Sent.", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue("");
  const sendsSeen = await calls(page);
  const sends = sendsSeen.filter((call) => call.method === "turn.send");
  expect(
    sends.map((call) => [
      call.parameters.sessionId,
      call.parameters.expectedRevision,
    ]),
  ).toEqual([["session_1_0", "3"]]);
  await detail
    .getByRole("button", { exact: true, name: "Wait for reply" })
    .click();
  await expect(page.getByText("Reply received.")).toBeVisible();
  await expect(detail.getByText("Reply to: Ship the fix")).toBeVisible();
  await expect(
    detail.getByRole("button", { exact: true, name: "Interrupt" }),
  ).toHaveCount(0);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-session-detail.png` });
  expect(errors).toEqual([]);
});

test("@mobile touch opens all Sessions, searches and opens a Session", async ({
  page,
}) => {
  await run(page);
  const errors = watchErrors(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Sessions" }).tap();
  await expect(page).toHaveURL(/\/sessions$/u);
  await page
    .getByRole("textbox", { name: "Search Sessions" })
    .fill("session_1_0");
  await expect(page).toHaveURL(/q=session_1_0/u);
  await page
    .getByRole("button", { name: /^Running: Project 1, session_1_0$/u })
    .tap();
  await expect(page.getByText("Seed reply 2")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-session-detail.png` });
  await page.getByRole("button", { exact: true, name: "Back" }).tap();
  await expect(page).toHaveURL(/\/sessions\?q=session_1_0$/u);
  await expect(
    page.getByRole("textbox", { name: "Search Sessions" }),
  ).toHaveValue("session_1_0");
  expect(errors).toEqual([]);
});

test("@mobile bulk create reports each item's receipt or refusal at a phone width", async ({
  page,
}) => {
  await run(page);
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    page.getByRole("button", { exact: true, name: "Sessions" }),
  ).toBeVisible();
  await page.keyboard.press("b");
  const sheet = page.getByRole("dialog", {
    name: "Create Sessions from task lines",
  });
  await sheet.getByRole("button", { exact: true, name: "Project 1" }).tap();
  await sheet.getByRole("button", { exact: true, name: "account-0" }).tap();
  await sheet
    .getByRole("textbox", { name: "Tasks, one per line" })
    .fill("Fix login\nUpdate docs\nAdd tests");
  await sheet.getByRole("button", { exact: true, name: "Preview" }).tap();
  await sheet
    .getByRole("button", { exact: true, name: "Create 3 Sessions" })
    .tap();
  const results = sheet.getByRole("list", { name: "Creation results" });
  await awaitSettled(results);
  await expectReceipts(sheet, results, await calls(page));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-bulk-results.png` });
  expect(errors).toEqual([]);
});

test("@desktop keyboard triage returns focus to the row after a Session", async ({
  page,
}) => {
  await run(page);
  const errors = watchErrors(page);
  await page.setViewportSize({ height: 900, width: 900 });
  await page.goto("/attention");
  await expect(
    page.getByRole("button", { name: /^Needs approval: /u }).first(),
  ).toBeVisible();
  await page.keyboard.press("j");
  const row = selected(page);
  await expect(row).toBeFocused();
  const label = (await row.getAttribute("aria-label")) ?? "";
  const sessionId = /(session_\d+_\d+)/u.exec(label)?.[1] ?? "";
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${sessionId}$`, "u"));
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/attention$/u);
  await expect(page.locator(`[aria-label="${label}"]`)).toBeFocused();
  expect(errors).toEqual([]);
});

test("@desktop @mobile 150 Workspaces read in full from one index page, with no partial notice", async ({
  page,
}, testInfo) => {
  await Effect.runPromise(
    installCockpitFixture(page, {
      ...SMALL_FIXTURE,
      projectsPerWorkspace: 1,
      // No running Session, so the separate 64-runtime observation cap
      // cannot raise its own notice.
      sessionsPerProject: 0,
      workspaces: 150,
    }),
  );
  const errors = watchErrors(page);
  await page.goto("/w/container_149");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Workspace 149" }),
  ).toHaveCount(1);
  await expect(page.getByText("Project 149").first()).toBeVisible();
  await expect(page.getByText(/^Showing part of this Node/u)).toHaveCount(0);
  const recorded = await calls(page);
  const methods = recorded.map((call) => call.method);
  expect(methods.filter((method) => method.startsWith("container."))).toEqual([
    "container.index.list",
  ]);
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: `${SCREENSHOTS}/${testInfo.project.name}-workspace-index.png`,
  });
  expect(errors).toEqual([]);
});

test("@desktop @mobile a Node with more Workspaces than the index holds names that limit", async ({
  page,
}, testInfo) => {
  await Effect.runPromise(
    installCockpitFixture(page, {
      ...SMALL_FIXTURE,
      projectsPerWorkspace: 1,
      sessionsPerProject: 1,
      workspaces: 1001,
    }),
  );
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    page.getByText(
      "Showing part of this Node: it has more than 1,000 Workspaces. Some Sessions or states may be missing.",
      { exact: true },
    ),
  ).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: `${SCREENSHOTS}/${testInfo.project.name}-workspace-limit.png`,
  });
  expect(errors).toEqual([]);
});

test("@desktop @mobile a Node with more running Sessions than one observation holds names that limit", async ({
  page,
}, testInfo) => {
  await Effect.runPromise(
    installCockpitFixture(page, {
      ...SMALL_FIXTURE,
      // Two of every three Projects keep a running Session: 100, above the
      // 64 a `session.observe` without IDs returns.
      projectsPerWorkspace: 1,
      sessionsPerProject: 1,
      workspaces: 150,
    }),
  );
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    page.getByText(
      "Showing part of this Node: it has more than 64 running Sessions. Some Sessions or states may be missing.",
      { exact: true },
    ),
  ).toBeVisible();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: `${SCREENSHOTS}/${testInfo.project.name}-runtime-limit.png`,
  });
  expect(errors).toEqual([]);
});
