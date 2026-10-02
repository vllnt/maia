import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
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

const work = (page: Page) =>
  page.getByRole("region", { exact: true, name: "Work" });

const openCockpit = async (page: Page) => {
  await run(page);
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    work(page).getByRole("button", { name: /^Needs attention \d+$/u }),
  ).toBeVisible();
  return errors;
};

const selected = (page: Page) =>
  work(page).locator('[aria-label$=", selected"]');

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
  await expect(
    page.getByRole("region", { name: `Session ${sessionId}` }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(selected(page)).toHaveAttribute("aria-label", first ?? "");
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText("Open the launcher")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  await page.keyboard.press("a");
  const archive = page.getByRole("dialog", { name: "Archive Session" });
  await expect(
    archive.getByText(new RegExp(`^Archive ${sessionId} in Project \\d+`, "u")),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(archive).toHaveCount(0);
  await page.keyboard.press("x");
  const confirm = page.getByRole("dialog", { name: "Stop Session" });
  await expect(
    confirm.getByText(
      new RegExp(
        `Stop ${sessionId} in Project \\d+ at revision 3 \\(command command_[0-9a-f]+\\)\\.`,
        "u",
      ),
    ),
  ).toBeVisible();
  expect(await mutations(page)).toEqual([]);
  await confirm
    .getByRole("button", { exact: true, name: "Stop Session" })
    .click();
  await expect(
    work(page).getByText(
      new RegExp(`^Stopped ${sessionId} \\(receipt receipt_command_`, "u"),
    ),
  ).toBeVisible();
  const stopsSeen = await calls(page);
  const stops = stopsSeen.filter((call) => call.method === "session.stop");
  expect(
    stops.map((call) => [
      call.parameters.sessionId,
      call.parameters.expectedRevision,
    ]),
  ).toEqual([[sessionId, "3"]]);
  const axe = await new AxeBuilder({ page })
    .include('[aria-label="Work"]')
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-attention.png` });
  expect(errors).toEqual([]);
});

test("@desktop the launcher narrows scope, opens Sessions and runs commands without mutating", async ({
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
  await expect(
    work(page).getByRole("button", { name: "Scope: Project 5 (clear)" }),
  ).toBeVisible();
  await expect(work(page).getByText("3 Sessions · page 1 of 1")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill("session_5_2");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("region", { name: "Session session_5_2" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await search.fill(">new");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("Model: account default")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await mutations(page)).toEqual([]);
  expect(errors).toEqual([]);
});

test("@desktop bulk create previews the exact list, confirms once and reports each item", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("b");
  const sheet = page.getByRole("dialog", {
    name: "Create Sessions from task lines",
  });
  await sheet.getByRole("button", { exact: true, name: "Project 1" }).click();
  await sheet
    .getByRole("button", { name: /^account-0 \(enabled, max 2\)$/u })
    .click();
  await sheet
    .getByRole("textbox", { name: "Tasks, one per line" })
    .fill("Fix login\n\n  Update docs  \nAdd tests");
  await sheet.getByRole("button", { exact: true, name: "Preview" }).click();
  await expect(
    sheet.getByText(/^3 Sessions will be created \(preview [0-9a-f]{16}\)$/u),
  ).toBeVisible();
  await expect(
    sheet.getByText(/runs at most 2 Sessions at once/u),
  ).toBeVisible();
  await Promise.all(
    [
      "Project: Project 1 (project_1)",
      "Execution Workspace: main (workspace_1)",
      "Executor: Codex",
      "Account: account-0 (connection_0)",
    ].map((line) =>
      expect(sheet.getByText(line, { exact: true })).toBeVisible(),
    ),
  );
  await expect(
    sheet.getByText(/^Confirm before .+; the preview expires then\.$/u),
  ).toBeVisible();
  await expect(sheet.getByText("2. Update docs")).toBeVisible();
  expect(await mutations(page)).toEqual([]);
  await sheet
    .getByRole("button", { exact: true, name: "Create 3 Sessions" })
    .click();
  const results = sheet.getByRole("list", { name: "Creation results" });
  await expect(results.getByRole("listitem")).toHaveCount(3);
  await expect(results.getByText("session.start: saturated")).toBeVisible();
  await expect(results.getByText("sent", { exact: true })).toHaveCount(2);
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
  const detail = page.getByRole("region", { name: "Session session_1_0" });
  await expect(detail.getByText("Seed reply 2")).toBeVisible();
  await expect(detail.getByText("session_1_0 · revision 3")).toBeVisible();
  const composer = detail.getByRole("textbox", {
    name: "Message this Session",
  });
  await composer.fill("Ship the fix");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(
    detail.getByText("Sent. The Node queued the turn."),
  ).toBeVisible();
  await expect(composer).toHaveValue("");
  const sendsSeen = await calls(page);
  const sends = sendsSeen.filter((call) => call.method === "turn.send");
  expect(
    sends.map((call) => [
      call.parameters.sessionId,
      call.parameters.expectedRevision,
    ]),
  ).toEqual([["session_1_0", "3"]]);
  await detail.getByRole("button", { exact: true, name: "Wait" }).click();
  await expect(detail.getByText("A turn settled.")).toBeVisible();
  await expect(detail.getByText("Reply to: Ship the fix")).toBeVisible();
  await expect(
    detail.getByRole("button", { exact: true, name: "Interrupt" }),
  ).toBeDisabled();
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-session-detail.png` });
  expect(errors).toEqual([]);
});

test("@mobile the work sheet triages by touch and opens a Session", async ({
  page,
}) => {
  await run(page);
  const errors = watchErrors(page);
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Work" }).click();
  const sheet = page.getByRole("dialog", { name: "Work" });
  await expect(
    sheet.getByRole("button", { name: /^Needs attention \d+$/u }),
  ).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-attention.png` });
  await sheet.getByRole("button", { name: "All Sessions 18" }).click();
  await sheet
    .getByRole("textbox", { name: "Filter Sessions" })
    .fill("session_1_0");
  await sheet
    .getByRole("button", { name: /^running: Project 1, session_1_0$/u })
    .click();
  await expect(sheet.getByText("Seed reply 2")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-session-detail.png` });
  await sheet.getByRole("button", { exact: true, name: "Back" }).click();
  await sheet.getByRole("button", { exact: true, name: "Close work" }).click();
  await expect(sheet).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop keyboard triage works inside the compact Work sheet", async ({
  page,
}) => {
  await run(page);
  const errors = watchErrors(page);
  await page.setViewportSize({ height: 900, width: 900 });
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Work" }).click();
  const sheet = page.getByRole("dialog", { name: "Work" });
  const attention = sheet.getByRole("button", {
    name: /^Needs attention \d+$/u,
  });
  await attention.click();
  await page.keyboard.press("j");
  const row = sheet.locator('[aria-label$=", selected"]');
  await expect(row).toBeFocused();
  const label = (await row.getAttribute("aria-label")) ?? "";
  const sessionId = /(session_\d+_\d+)/u.exec(label)?.[1] ?? "";
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(
    sheet.getByText(new RegExp(`^${sessionId} · revision`, "u")),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet.locator(`[aria-label="${label}"]`)).toBeFocused();
  expect(errors).toEqual([]);
});
