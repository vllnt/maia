import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";

import {
  installCockpitFixture,
  recordedCalls,
  SMALL_FIXTURE,
} from "./cockpit-fixture";
import {
  installRenderCounter,
  renderCounts,
  resetRenderCounts,
} from "./render-counter";

const SCREENSHOTS = "../../.artifacts/session-live-screenshots";
const STREAMING = "session_4_0";
const QUIET = "session_1_0";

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

const calls = (page: Page) => Effect.runPromise(recordedCalls(page));

type StreamControl = {
  readonly fail: (sessionId: string) => void;
  readonly push: (
    sessionId: string,
    turnId: string,
    bodies: readonly Record<string, unknown>[],
  ) => void;
  readonly resync: (sessionId: string) => void;
  readonly subscribes: readonly {
    readonly attachId: string;
    readonly parameters: Record<string, unknown>;
  }[];
};

/** Appends records to the running turn, as the Node's live lane would. */
const pushRecords = (page: Page, bodies: readonly Record<string, unknown>[]) =>
  page.evaluate(
    ([sessionId, records]) => {
      const control = Reflect.get(
        Reflect.get(globalThis, "__COCKPIT__") as object,
        "stream",
      ) as StreamControl;
      control.push(sessionId, "turn_live", records);
    },
    [STREAMING, bodies] as const,
  );

/** Ends the attachment with `resync`, as a full queue would. */
const resyncStream = (page: Page) =>
  page.evaluate((sessionId) => {
    const control = Reflect.get(
      Reflect.get(globalThis, "__COCKPIT__") as object,
      "stream",
    ) as StreamControl;
    control.resync(sessionId);
  }, STREAMING);

/** Ends the attachment with an error frame, as a restarting Node would. */
const failStream = (page: Page) =>
  page.evaluate((sessionId) => {
    const control = Reflect.get(
      Reflect.get(globalThis, "__COCKPIT__") as object,
      "stream",
    ) as StreamControl;
    control.fail(sessionId);
  }, STREAMING);

/** Every attach request the relay received, in order. */
const subscribes = (page: Page) =>
  page.evaluate(
    () =>
      (
        Reflect.get(
          Reflect.get(globalThis, "__COCKPIT__") as object,
          "stream",
        ) as StreamControl
      ).subscribes,
  );

const openSession = async (page: Page, sessionId: string) => {
  await page.keyboard.press("ControlOrMeta+k");
  await page
    .getByRole("dialog", { name: "Launcher" })
    .getByRole("textbox")
    .fill(sessionId);
  await page.keyboard.press("Enter");
  const detail = page.getByRole("region", { name: `Session ${sessionId}` });
  await expect(detail).toBeVisible();
  return detail;
};

/** Opens the cockpit on Home; the Session page takes the wide layout. */
const openCockpit = async (page: Page) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  const errors = watchErrors(page);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { exact: true, level: 1, name: "Home" }),
  ).toBeVisible();
  return errors;
};

test("@desktop the Session streams every item kind, reattaches after a resync and settles an interrupt", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  const detail = await openSession(page, STREAMING);
  const conversation = detail.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByText("Live", { exact: true })).toBeVisible();
  await Promise.all(
    [
      "Fix the failing test",
      "Reading the failing test first.",
      "Tool · read_file",
      '{"path":"src/app.ts"}',
      "$ pnpm test",
      "1 failing: expected 2, got 1",
      "Changed files",
      "Approval requested",
      "Rate limited; retrying.",
    ].map((text) =>
      expect(
        conversation.getByText(text, { exact: true }).first(),
      ).toBeVisible(),
    ),
  );
  await expect(
    conversation.getByText("Pending", { exact: true }),
  ).toBeVisible();
  // Approving reads the request, then answers it through the native sheet.
  await conversation
    .getByRole("button", { exact: true, name: "Approve" })
    .click();
  await expect(page.getByText("Approved.", { exact: true })).toBeVisible();
  await expect(
    conversation.getByRole("button", { exact: true, name: "Approve" }),
  ).toHaveCount(0);
  const afterApproval = await calls(page);
  const answers = afterApproval.filter(
    (call) => call.method === "approval.respond",
  );
  expect(
    afterApproval
      .filter((call) => call.method.startsWith("approval."))
      .map((call) => call.method),
  ).toEqual(["approval.show", "approval.respond"]);
  expect(
    answers.map((call) => [
      call.parameters.approvalId,
      call.parameters.decision,
      call.parameters.requestDigest,
    ]),
  ).toEqual([["approval_live", "approve", `sha256:${"c".repeat(64)}`]]);
  const held = await page.evaluate(
    () =>
      (Reflect.get(globalThis, "__COCKPIT__") as { sheets: string[] }).sheets,
  );
  expect(held).toEqual(["approval.respond"]);
  await expect(
    conversation.getByText(/The test fails because app is 1\./u),
  ).toBeVisible();
  const summary = detail.getByRole("group", { name: "Summary" });
  await expect(
    summary.getByRole("heading", { name: "Fix the failing test" }),
  ).toBeVisible();
  await expect(summary.getByText(/Codex · account-0/u)).toBeVisible();
  await expect(
    summary.getByText(/^1 turn · .+ · 4\.2k tokens$/u),
  ).toBeVisible();
  const changes = detail.getByRole("region", { name: "Changes" });
  await expect(
    changes.getByText("maia/session_4_0 · 2 files · +128 −42"),
  ).toBeVisible();
  await expect(changes.getByRole("listitem")).toHaveCount(2);

  await pushRecords(page, [
    { delta: "Changing it to 2.", itemId: "item_17", type: "item.delta" },
  ]);
  await expect(conversation.getByText(/Changing it to 2\./u)).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-streaming.png` });

  // A resync makes the viewer reattach after its cursor (the approval's
  // record is 20); nothing repeats.
  await resyncStream(page);
  await expect
    .poll(async () => {
      const requests = await subscribes(page);
      return requests.length;
    })
    .toBe(2);
  const [, reattach] = await subscribes(page);
  const cursor = reattach?.parameters;
  expect(cursor).toEqual({
    after: { epoch: "instance_cockpit", sequence: 20 },
    sessionId: STREAMING,
  });
  await pushRecords(page, [
    {
      delta: " Running the test again.",
      itemId: "item_17",
      type: "item.delta",
    },
  ]);
  await expect(
    conversation.getByText(/Running the test again\./u),
  ).toBeVisible();
  await expect(conversation.getByText(/Changing it to 2\./u)).toHaveCount(1);

  // Markup in a message stays text: it never becomes an element.
  await pushRecords(page, [
    {
      item: {
        kind: "message",
        role: "assistant",
        text: '<img src="x" onerror="alert(1)"> [docs](javascript:alert(1))',
      },
      itemId: "item_xss",
      status: "completed",
      type: "item.completed",
    },
  ]);
  await expect(
    conversation.getByText(/<img src="x" onerror="alert\(1\)">/u),
  ).toBeVisible();
  await expect(page.locator('img[src="x"]')).toHaveCount(0);

  await detail.getByRole("button", { exact: true, name: "Interrupt" }).click();
  const confirm = page.getByRole("dialog", { name: "Interrupt the reply?" });
  await expect(
    confirm.getByText("The agent stops working on the current message."),
  ).toBeVisible();
  await confirm.getByRole("button", { exact: true, name: "Interrupt" }).click();
  await expect(conversation.getByText("Turn interrupted")).toBeVisible();
  const afterInterrupt = await calls(page);
  const interrupts = afterInterrupt.filter(
    (call) => call.method === "turn.interrupt",
  );
  expect(
    interrupts.map((call) => [
      call.parameters.turnId,
      call.parameters.expectedRevision,
    ]),
  ).toEqual([["turn_live", "1"]]);
  const axe = await new AxeBuilder({ page })
    .include(`[aria-label="Session ${STREAMING}"]`)
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-interrupted.png` });
  expect(errors).toEqual([]);
});

test("@desktop answering an approval re-renders the approval items, not the other items", async ({
  page,
}) => {
  await installRenderCounter(page);
  const errors = await openCockpit(page);
  const detail = await openSession(page, STREAMING);
  const conversation = detail.getByRole("region", { name: "Conversation" });
  await expect(
    conversation.getByText("Pending", { exact: true }),
  ).toBeVisible();
  // The counter sees the other items too, so the zero below is not a miss.
  const seen = await renderCounts(page);
  expect(seen.otherItems).toBeGreaterThan(0);
  await resetRenderCounts(page);
  // Answering flips the busy flag, which an approval's buttons read.
  await conversation
    .getByRole("button", { exact: true, name: "Approve" })
    .click();
  await expect(page.getByText("Approved.", { exact: true })).toBeVisible();
  const counts = await renderCounts(page);
  expect(counts.approvals).toBeGreaterThan(0);
  expect(counts.otherItems).toBe(0);
  expect(errors).toEqual([]);
});

test("@desktop archive keeps the branch, then resume runs the Session again", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  const detail = await openSession(page, STREAMING);
  await expect(
    detail
      .getByRole("region", { name: "Changes" })
      .getByText("apps/client/review.ts"),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { exact: true, name: "Resume" }),
  ).toHaveCount(0);
  await detail.getByRole("button", { exact: true, name: "Archive" }).click();
  const confirm = page.getByRole("dialog", { name: "Archive Session?" });
  await expect(
    confirm.getByText(
      new RegExp(
        "^Project 4 · Codex stops; its work is committed to its branch",
        "u",
      ),
    ),
  ).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-archive-confirm.png` });
  await confirm.getByRole("button", { exact: true, name: "Archive" }).click();
  await expect(page.getByText(/^Archived\.$/u)).toBeVisible();
  // The page shows the Session's status beside its title.
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  await expect(
    detail.getByRole("button", { exact: true, name: "Archive" }),
  ).toHaveCount(0);
  await detail.getByRole("button", { exact: true, name: "Resume" }).click();
  await page
    .getByRole("dialog", { name: "Resume Session?" })
    .getByRole("button", { exact: true, name: "Resume" })
    .click();
  await expect(page.getByText("Resumed.")).toBeVisible();
  const afterResume = await calls(page);
  const lifecycle = afterResume
    .filter((call) =>
      ["session.archive", "session.resume"].includes(call.method),
    )
    .map((call) => [call.method, call.parameters.expectedRevision]);
  expect(lifecycle).toEqual([
    ["session.archive", "3"],
    ["session.resume", "4"],
  ]);
  expect(errors).toEqual([]);
});

test("@desktop New Session picks the executor, a gateway model and a base branch", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.keyboard.press("n");
  const sheet = page.getByRole("dialog", { name: "New Session" });
  await expect(
    sheet.getByRole("button", { exact: true, name: "This computer" }),
  ).toBeVisible();
  await expect(
    sheet.getByRole("button", { name: "Codex · 1 account, 1 gateway" }),
  ).toBeVisible();
  await sheet
    .getByRole("button", {
      name: "Claude Code · signed out, 1 account, 1 gateway",
    })
    .click();
  await sheet.getByRole("button", { exact: true, name: "Project 1" }).click();
  await sheet.getByRole("button", { exact: true, name: "account-1" }).click();
  await sheet
    .getByRole("button", { exact: true, name: "team-gateway" })
    .click();
  await sheet.getByRole("textbox", { name: "Model" }).fill("claude-sonnet-5");
  await sheet.getByRole("textbox", { name: "Base branch" }).fill("main");
  await sheet.getByRole("textbox", { name: "Task" }).fill("Review the parser");
  await page.screenshot({ path: `${SCREENSHOTS}/desktop-new-session.png` });
  await sheet.getByRole("button", { exact: true, name: "Preview" }).click();
  await Promise.all(
    [
      "Agent: Claude Code",
      "Account: team-gateway",
      "Model: claude-sonnet-5",
      "Worktree: from main",
    ].map((line) =>
      expect(sheet.getByText(line, { exact: true })).toBeVisible(),
    ),
  );
  await sheet
    .getByRole("button", { exact: true, name: "Create 1 Sessions" })
    .click();
  await expect(
    sheet
      .getByRole("list", { name: "Creation results" })
      .getByText("sent", { exact: true }),
  ).toBeVisible();
  const afterCreate = await calls(page);
  const creates = afterCreate.filter(
    (call) => call.method === "session.create",
  );
  expect(creates.map((call) => call.parameters)).toEqual([
    expect.objectContaining({
      connectionId: "connection_gateway",
      executor: "claude-code",
      model: "claude-sonnet-5",
      worktree: { baseRef: "main" },
    }),
  ]);
  expect(errors).toEqual([]);
});

test("@mobile the Session stacks summary, changes and the live conversation", async ({
  page,
}) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  const errors = watchErrors(page);
  await page.goto(`/s/${STREAMING}`);
  const detail = page.getByRole("region", { name: `Session ${STREAMING}` });
  await expect(detail.getByText("Changed files")).toBeVisible();
  await expect(detail.getByText("apps/client/review.ts")).toBeVisible();
  await expect(detail.getByText("Live", { exact: true })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > innerWidth,
  );
  expect(overflow).toBe(false);
  await page.screenshot({ path: `${SCREENSHOTS}/mobile-session.png` });
  await page.getByRole("button", { exact: true, name: "Back" }).click();
  await expect(detail).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop @mobile Refresh attaches an ended stream again after its cursor", async ({
  page,
}, testInfo) => {
  await Effect.runPromise(installCockpitFixture(page, SMALL_FIXTURE));
  const errors = watchErrors(page);
  await page.goto(`/s/${STREAMING}`);
  const detail = page.getByRole("region", { name: `Session ${STREAMING}` });
  const conversation = detail.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByText("Live", { exact: true })).toBeVisible();
  await failStream(page);
  await expect(
    conversation.getByText("Stream ended: The Node is restarting.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({
    path: `${SCREENSHOTS}/${testInfo.project.name}-stream-ended.png`,
  });
  await detail.getByRole("button", { exact: true, name: "Refresh" }).click();
  await expect(conversation.getByText("Live", { exact: true })).toBeVisible();
  const requests = await subscribes(page);
  expect(requests.map((request) => request.parameters)).toEqual([
    { sessionId: STREAMING },
    {
      after: { epoch: "instance_cockpit", sequence: 18 },
      sessionId: STREAMING,
    },
  ]);
  await pushRecords(page, [
    { delta: "Back after the restart.", itemId: "item_17", type: "item.delta" },
  ]);
  await expect(
    conversation.getByText(/Back after the restart\./u),
  ).toBeVisible();
  const axe = await new AxeBuilder({ page })
    .include(`[aria-label="Session ${STREAMING}"]`)
    .analyze();
  expect(axe.violations).toEqual([]);
  await page.screenshot({
    path: `${SCREENSHOTS}/${testInfo.project.name}-stream-refreshed.png`,
  });
  expect(errors).toEqual([]);
});

const PRUNED_NOTE = "Earlier history was pruned.";

test("@desktop @mobile a pruned history shows one note above the turns", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.evaluate(() => {
    Reflect.set(
      Reflect.get(globalThis, "__COCKPIT__") as object,
      "prunedEvents",
      1,
    );
  });
  const detail = await openSession(page, STREAMING);
  const conversation = detail.getByRole("region", { name: "Conversation" });
  const note = conversation.getByText(PRUNED_NOTE);
  await expect(note).toHaveCount(1);
  // The streaming conversation is long: on the wide layout its pane overflows
  // and follows the newest items. The note sits outside that pane, so it stays
  // in view without any scrolling.
  const turns = conversation.getByLabel("Turns");
  if (test.info().project.name.startsWith("desktop"))
    await expect
      .poll(() =>
        turns.evaluate((node) => node.scrollHeight > node.clientHeight),
      )
      .toBe(true);
  await expect(note).toBeInViewport();
  await expect(
    conversation.getByText("Fix the failing test").first(),
  ).toBeVisible();
  await page.screenshot({
    path: `${SCREENSHOTS}/pruned-history-${test.info().project.name}.png`,
  });
  expect(errors).toEqual([]);
});

test("@desktop @mobile a whole history shows no pruned note", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  const detail = await openSession(page, STREAMING);
  const conversation = detail.getByRole("region", { name: "Conversation" });
  await expect(
    conversation.getByText("Fix the failing test").first(),
  ).toBeVisible();
  await expect(conversation.getByText(PRUNED_NOTE)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("@desktop @mobile a fully pruned history shows the note, not an empty conversation", async ({
  page,
}) => {
  const errors = await openCockpit(page);
  await page.evaluate(() => {
    Reflect.set(
      Reflect.get(globalThis, "__COCKPIT__") as object,
      "prunedEvents",
      100_000,
    );
  });
  // A Session with no live records: the pruned journal is all it has to show.
  const detail = await openSession(page, QUIET);
  const conversation = detail.getByRole("region", { name: "Conversation" });
  await expect(conversation.getByText(PRUNED_NOTE)).toHaveCount(1);
  await expect(conversation.getByText("No messages yet.")).toHaveCount(0);
  expect(errors).toEqual([]);
});
