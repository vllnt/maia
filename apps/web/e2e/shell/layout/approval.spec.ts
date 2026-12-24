import { expect, type Page, type Route, test } from "@playwright/test";

import {
  answer,
  fakeSessionCommands,
  operationOf,
  requestedOperation,
} from "../../codex/faked.ts";

import { expectLayoutHolds } from "./layout.ts";
import {
  composer,
  expectQuiet,
  inProject,
  openIn,
  projectUrl,
  seededOf,
  watchPage,
} from "./shell.ts";

/**
 * The inline approval card, on the seeded Node with the approval itself
 * laid over the Node's answers: the test Node runs no worker, so no Session
 * holds a real approval. The "Approve the migration" Session waits on one
 * (`approval.show`, `approval.list`) with an earlier approval settled in its
 * history; the person declines it with feedback from the composer
 * (`approval.respond`). A bot's proposal waits in the Inbox (`inbox.list`,
 * `inbox.show`) and the person denies it (`inbox.respond`).
 */

type Json = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null;

const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

const OPERATIONS = "**/panel/api/operations";
const NOW = Date.now();
const iso = (offset: number) => new Date(NOW + offset).toISOString();
const MINUTE = 60_000;
const DIGEST = `sha256:${"a".repeat(64)}`;
const VIEWER = "actor_local_user";
const TURN = "turn_e2e_approval";
const PENDING = "approval_e2e_push";
const RULE =
  "Commands that push to a remote need a person.\nThe Project guard names git push.";
const FEEDBACK = "Push to a branch first.";
const EXECUTOR = {
  connectionId: "connection_fixture",
  effort: "high",
  kind: "claude-code",
  model: "opus",
};

const receiptOf = (
  commandId: unknown,
  method: string,
  target: { readonly id: string; readonly type: string },
): Json => ({
  actorId: VIEWER,
  aggregateRevision: "2",
  commandId,
  createdAt: iso(0),
  eventCursor: "1",
  method,
  receiptId: `receipt_${target.id}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: iso(0),
});

/** An approval record of the Session: pending unless `fields` settle it. */
const approvalOf = (sessionId: string, fields: Json): Json => ({
  createdAt: iso(-10 * MINUTE),
  executor: "claude-code",
  expiresAt: iso(50 * MINUTE),
  forSessionOffered: true,
  kind: "command",
  requestDigest: DIGEST,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId,
  status: "pending",
  turnId: TURN,
  workspaceId: "workspace_e2e",
  ...fields,
});

/** The Session's approvals: one approved earlier, and the one it waits on until the person declines it. */
const approvalsOf = (sessionId: string, declined: boolean) => {
  const earlier = approvalOf(sessionId, {
    approvalId: "approval_e2e_test",
    createdAt: iso(-20 * MINUTE),
    resolution: { actorId: VIEWER, resolvedAt: iso(-19 * MINUTE) },
    revision: "2",
    status: "approved",
    summary: "pnpm test",
  });
  const pending = approvalOf(sessionId, {
    approvalId: PENDING,
    reason: RULE,
    summary: "git push origin main",
  });
  const settled = {
    ...pending,
    resolution: { actorId: VIEWER, reason: FEEDBACK, resolvedAt: iso(0) },
    revision: "2",
    status: "denied",
  };
  return { current: declined ? settled : pending, earlier, settled };
};

const TRANSCRIPT = [
  { role: "user", text: "Ship the migration to main." },
  { role: "assistant", text: "Tests pass. Pushing the branch next." },
].map((message, index) => ({
  ...message,
  index,
  truncated: false,
  turnId: TURN,
}));

/** The page of the transcript a read asks for, from its offset, as the Node pages it. */
const historyPage = (parameters: unknown): Json => {
  const offset = Number(fieldOf(parameters, "offset") ?? 0);
  return {
    executor: "claude-code",
    messages: TRANSCRIPT.slice(offset),
    method: "session.history.read",
    nativeId: "native_e2e_approval",
    offset,
  };
};

const sessionIdIn = (parameters: unknown): unknown =>
  fieldOf(fieldOf(parameters, "target"), "sessionId") ??
  fieldOf(parameters, "sessionId");

/** The Session's record: waiting on the approval until the person declines it, with the history its turn wrote. */
const laidOver = (item: Json, waits: boolean): Json => ({
  ...item,
  executor: EXECUTOR,
  latestTurnId: TURN,
  ...(waits
    ? {
        prompt: {
          approvalId: PENDING,
          expiresAt: iso(50 * MINUTE),
          kind: "command",
          summary: "git push origin main",
        },
        status: "approval",
      }
    : {}),
});

/**
 * The Node's own answer to a routed read, as JSON; none when the page let
 * the request go first, as a reload does with the reads in flight.
 */
const resultOf = async (route: Route): Promise<Json | undefined> => {
  const response = await route.fetch();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return;
  }
  const result = fieldOf(fieldOf(body, "payload"), "result");
  return isRecord(result) ? result : {};
};

const itemsOf = (result: Json): readonly unknown[] => {
  const { items } = result;
  return Array.isArray(items) ? items : [];
};

const listedWith = async (route: Route, sessionId: string, waits: boolean) => {
  const result = await resultOf(route);
  if (result === undefined) return;
  await answer(route, operationOf(route)?.messageId, {
    ...result,
    items: itemsOf(result).map((item) =>
      isRecord(item) && item.id === sessionId ? laidOver(item, waits) : item,
    ),
  });
};

/** What the approval fake saw: each `approval.respond` and every method the page called. */
type ApprovalFake = {
  readonly methods: string[];
  readonly responds: unknown[];
};

/** Answers one approval read or reply for the Session, as the Node would; false for any other request. */
const answerApproval = async (
  route: Route,
  sessionId: string,
  fake: ApprovalFake,
): Promise<boolean> => {
  const operation = operationOf(route);
  if (operation === undefined) return false;
  const id = operation.messageId;
  const approvals = approvalsOf(sessionId, fake.responds.length > 0);
  switch (operation.method) {
    case "approval.show":
      await answer(route, id, {
        approval: approvals.current,
        method: "approval.show",
      });
      return true;
    case "approval.list":
      await answer(route, id, {
        items: [approvals.earlier, approvals.current],
        method: "approval.list",
      });
      return true;
    case "approval.respond": {
      const commandId = fieldOf(operation.parameters, "commandId");
      fake.responds.push(operation.parameters);
      await answer(route, id, {
        approval: approvals.settled,
        commandId,
        delivery: "new",
        method: "approval.respond",
        receipt: receiptOf(commandId, "approval.respond", {
          id: PENDING,
          type: "approval",
        }),
      });
      return true;
    }
    default:
      return false;
  }
};

/** Answers the Session's own reads: its record, its transcript and its empty turn queue. */
const answerSession = async (
  route: Route,
  sessionId: string,
  fake: ApprovalFake,
): Promise<boolean> => {
  const operation = operationOf(route);
  if (operation?.method === "session.list") {
    await listedWith(route, sessionId, fake.responds.length === 0);
    return true;
  }
  if (sessionIdIn(operation?.parameters) !== sessionId) return false;
  if (operation?.method === "session.history.read") {
    await answer(route, operation.messageId, historyPage(operation.parameters));
    return true;
  }
  if (operation?.method !== "turn.queue.list") return false;
  await answer(route, operation.messageId, {
    method: "turn.queue.list",
    queue: [],
    sessionId,
  });
  return true;
};

/**
 * Lays the waiting Session and its approvals over the Node's answers, and
 * answers `approval.respond` as the Node would, settling the approval.
 */
const fakeApproval = async (page: Page, sessionId: string) => {
  const fake: ApprovalFake = { methods: [], responds: [] };
  page.on("request", (request) => {
    const method = requestedOperation(request)?.method;
    if (method !== undefined) fake.methods.push(method);
  });
  await fakeSessionCommands(page, ({ parameters }) => ({
    result: {
      commands: [],
      executor: "claude-code",
      sessionId: parameters.sessionId,
    },
  }));
  await page.route(OPERATIONS, async (route) => {
    if (await answerSession(route, sessionId, fake)) return;
    if (await answerApproval(route, sessionId, fake)) return;
    await route.fallback();
  });
  return fake;
};

const BOT = "principal_release_bot";
const BOT_NAME = "release-bot";
const ITEM = `inbox_${"b".repeat(32)}`;
const OPERATION = "project.rename";
const INPUT = { name: "Docs site", projectId: "project_docs" };

const itemOf = (settled: boolean): Json => ({
  botName: BOT_NAME,
  createdAt: iso(-5 * MINUTE),
  itemId: ITEM,
  kind: "confirmation",
  principalId: VIEWER,
  revision: settled ? "2" : "1",
  schemaVersion: "maia.inbox/v1",
  state: settled ? "settled" : "open",
  updatedAt: settled ? iso(0) : iso(-5 * MINUTE),
});

const confirmationOf = (denied: boolean): Json => ({
  createdAt: iso(-5 * MINUTE),
  expiresAt: iso(60 * MINUTE),
  input: INPUT,
  inputDigest: "c".repeat(64),
  itemId: ITEM,
  operation: OPERATION,
  principalId: BOT,
  principalName: BOT_NAME,
  requestDigest: DIGEST,
  status: denied ? "denied" : "pending",
  targets: [],
  ...(denied ? { resolution: { actorId: VIEWER, resolvedAt: iso(0) } } : {}),
});

/**
 * Adds the bot's proposal to the Node's open Inbox items until the person
 * answers it. The page keeps to the limit the request asked for, as the
 * Node's does: the seeded Node fills a page, and the SDK refuses a longer one.
 */
const listedInbox = async (route: Route, answered: boolean) => {
  const operation = operationOf(route);
  const result = await resultOf(route);
  if (result === undefined) return;
  const limit = fieldOf(operation?.parameters, "limit");
  const kept = typeof limit === "number" ? limit - 1 : undefined;
  await answer(route, operation?.messageId, {
    method: "inbox.list",
    ...result,
    items: answered
      ? itemsOf(result)
      : [itemOf(false), ...itemsOf(result).slice(0, kept)],
  });
};

/** Answers `inbox.show` and `inbox.respond` for the proposal's item as the Node would; false for any other request. */
const answerProposal = async (route: Route, responds: unknown[]) => {
  const operation = operationOf(route);
  if (fieldOf(operation?.parameters, "itemId") !== ITEM) return false;
  const id = operation?.messageId;
  if (operation?.method === "inbox.show") {
    await answer(route, id, {
      confirmation: confirmationOf(responds.length > 0),
      item: itemOf(responds.length > 0),
      method: "inbox.show",
    });
    return true;
  }
  if (operation?.method !== "inbox.respond") return false;
  const commandId = fieldOf(operation.parameters, "commandId");
  responds.push(operation.parameters);
  await answer(route, id, {
    commandId,
    confirmation: confirmationOf(true),
    delivery: "new",
    item: itemOf(true),
    method: "inbox.respond",
    receipt: receiptOf(commandId, "inbox.respond", {
      id: ITEM,
      type: "inbox_item",
    }),
  });
  return true;
};

/** Lays a bot's proposal over the Node's Inbox, and answers `inbox.respond` as the Node would. */
const fakeProposal = async (page: Page) => {
  const responds: unknown[] = [];
  await page.route(OPERATIONS, async (route) => {
    if (operationOf(route)?.method === "inbox.list") {
      await listedInbox(route, responds.length > 0);
      return;
    }
    if (await answerProposal(route, responds)) return;
    await route.fallback();
  });
  return responds;
};

const conversation = (page: Page) =>
  page.getByRole("log", { name: "Conversation" });

// A read a fake answers can be in flight when a test ends; this drops the error it throws then.
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe(
  "the inline approval card",
  { tag: "@flow:session-answer" },
  () => {
    test("shows the pending request with its rule, keeps the settled one, and declines with feedback from the composer", async ({
      page,
    }) => {
      const { sessions } = await seededOf();
      const sessionId = sessions.approve;
      if (sessionId === undefined)
        throw new Error("The seed made no approval Session.");
      const fake = await fakeApproval(page, sessionId);
      const watched = watchPage(page);
      await openIn(page, await projectUrl("web", `/s/${sessionId}`));

      const card = conversation(page).getByRole("region", {
        exact: true,
        name: "Approval",
      });
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(card).toContainText("Waiting for approval");
      await expect(card.getByLabel("Request")).toHaveText(
        "git push origin main",
      );
      await expect(card.locator("[data-risk-note]")).toHaveText(
        "Commands that push to a remote need a person.",
      );
      await expect(
        card.getByRole("button", { name: /^Approve/u }),
      ).toBeVisible();
      await expect(
        card.getByRole("button", { name: /^Always in this Session/u }),
      ).toBeVisible();
      await expect(
        card.getByRole("button", { name: /^Decline/u }),
      ).toBeVisible();
      await card.getByText("Why am I being asked this?").click();
      await expect(card).toContainText("Claude Code asks to run a command.");
      await expect(card).toContainText("The Project guard names git push.");

      const earlier = conversation(page).locator(
        '[data-approval-outcome="approved"]',
      );
      await expect(earlier).toContainText("Approved by You");
      await expect(earlier).toContainText("pnpm test");
      await expectLayoutHolds(page);

      const field = composer(page);
      await expect(field).toHaveAttribute(
        "placeholder",
        "Send feedback to decline this request",
      );
      const prompt = field.locator("xpath=preceding-sibling::div[1]");
      await expect(prompt).toHaveText("Send feedback to decline this request");
      expect(
        await prompt.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
      await field.fill("é".repeat(513));
      await expect(
        page.getByText(/over the 1024 bytes a decline can carry/u),
      ).toBeVisible();
      await field.press("Enter");
      expect(fake.responds).toHaveLength(0);

      await field.fill(`  ${FEEDBACK}  `);
      await field.press("Enter");
      await expect(card).toHaveCount(0);
      await expect(conversation(page)).toContainText(
        "Answered · Receipt receipt_approval_e2e_push.",
      );
      await expect.poll(() => fake.responds.length).toBe(1);
      expect(fake.responds[0]).toMatchObject({
        approvalId: PENDING,
        decision: "deny",
        reason: FEEDBACK,
        requestDigest: DIGEST,
      });
      expect(fake.methods).not.toContain("turn.send");
      await expect(field).toHaveValue("");

      await page.reload();
      const declined = conversation(page).locator(
        '[data-approval-outcome="declined"]',
      );
      await expect(declined).toContainText("Declined by You", {
        timeout: 30_000,
      });
      // The settled request is one line; its feedback waits in the detail a click opens.
      await expect(declined).not.toContainText(`Feedback: ${FEEDBACK}`);
      await declined.locator("[data-step-row]").click();
      await expect(declined.locator("[data-step-detail]")).toContainText(
        `Feedback: ${FEEDBACK}`,
      );
      await expect(earlier).toContainText("Approved by You");
      expect(fake.methods).not.toContain("turn.send");
      expectQuiet(watched);
    });
  },
);

test.describe("a bot's proposal in the Inbox", { tag: "@flow:inbox" }, () => {
  test("a bot's proposal in the Inbox names the bot, shows the operation and its input, and Deny answers it", async ({
    page,
  }) => {
    const responds = await fakeProposal(page);
    const watched = watchPage(page);
    await openIn(page, await inProject("web", "/inbox"));
    await page
      .getByRole("region", { name: "Inbox" })
      .locator("[data-inbox-row]")
      .filter({ hasText: "wants you to confirm a change" })
      .filter({ hasText: BOT_NAME })
      .first()
      .click();

    const card = page.getByRole("region", { exact: true, name: "Approval" });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(card.getByLabel("Request")).toHaveText(OPERATION);
    await expect(card.getByLabel("Input")).toContainText('"name": "Docs site"');
    await expect(
      card.getByRole("button", { name: /^Always in this Session/u }),
    ).toHaveCount(0);
    await card.getByText("Why am I being asked this?").click();
    await expect(card).toContainText(`${BOT_NAME} asks to run an operation.`);
    await expectLayoutHolds(page);

    await card.getByRole("button", { name: /^Deny/u }).click();
    await expect(page.getByText("Denied.", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    expect(responds).toHaveLength(1);
    expect(responds[0]).toMatchObject({
      decision: "deny",
      itemId: ITEM,
      requestDigest: DIGEST,
    });
    expectQuiet(watched);
  });
});
