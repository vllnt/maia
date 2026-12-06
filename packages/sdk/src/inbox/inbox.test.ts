import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-03T12:00:00.000Z";
const later = "2026-10-03T12:01:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
const itemId = `inbox_${"a".repeat(32)}`;
const open = {
  approvalId: "approval_01",
  createdAt: at,
  itemId,
  kind: "approval",
  principalId: "actor_local_user",
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: "session_01",
  state: "open",
  turnId: "turn_01",
  updatedAt: at,
} as const;
const pending = {
  approvalId: "approval_01",
  createdAt: at,
  executor: "codex-cli",
  expiresAt: "2026-10-03T12:10:00.000Z",
  forSessionOffered: true,
  kind: "command",
  requestDigest: digest,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: "session_01",
  status: "pending",
  summary: "touch ../outside",
  turnId: "turn_01",
  workspaceId: "workspace_01",
} as const;
const respondInput = {
  commandId: "command_01",
  decision: "approve",
  itemId,
  requestDigest: digest,
} as const;
const receiptOf = (
  method: string,
  commandId: string,
  target: { readonly id: string; readonly type: string },
) =>
  ({
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId,
    createdAt: later,
    eventCursor: "4",
    method,
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target,
    updatedAt: later,
  }) as const;
const settled = {
  ...open,
  revision: "2",
  state: "settled",
  updatedAt: later,
} as const;
const responded = {
  approval: {
    ...pending,
    resolution: { actorId: "actor_local_user", resolvedAt: later },
    revision: "2",
    status: "approved",
  },
  commandId: respondInput.commandId,
  delivery: "new",
  item: settled,
  method: "inbox.respond",
  receipt: receiptOf("inbox.respond", respondInput.commandId, {
    id: pending.approvalId,
    type: "approval",
  }),
} as const;
const settledResult = {
  commandId: "command_02",
  delivery: "new",
  item: settled,
  method: "inbox.settle",
  receipt: receiptOf("inbox.settle", "command_02", {
    id: itemId,
    type: "inbox_item",
  }),
} as const;
const until = "2026-10-03T13:00:00.000Z";
const snoozed = {
  commandId: "command_03",
  delivery: "new",
  item: { ...open, revision: "2", snoozedUntil: until, state: "snoozed" },
  method: "inbox.snooze",
  receipt: receiptOf("inbox.snooze", "command_03", {
    id: itemId,
    type: "inbox_item",
  }),
} as const;

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const isInvalidResponse = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";
/** An unverifiable change leaves its outcome to reconcile by command id. */
const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";

void test("inbox SDK maps the five operations losslessly", async () => {
  const seen: unknown[] = [];
  const listed = { items: [open], method: "inbox.list" };
  assert.deepEqual(
    await clientFor(listed, seen).listInbox({ limit: 10 }, options),
    listed,
  );
  const shown = { approval: pending, item: open, method: "inbox.show" };
  assert.deepEqual(
    await clientFor(shown, seen).showInboxItem({ itemId }, options),
    shown,
  );
  assert.deepEqual(
    await clientFor(responded, seen).respondToInboxItem(respondInput, options),
    responded,
  );
  const settleInput = {
    commandId: "command_02",
    expectedRevision: "1",
    itemId,
  } as const;
  assert.deepEqual(
    await clientFor(settledResult, seen).settleInboxItem(settleInput, options),
    settledResult,
  );
  const snoozeInput = { ...settleInput, commandId: "command_03", until };
  assert.deepEqual(
    await clientFor(snoozed, seen).snoozeInboxItem(snoozeInput, options),
    snoozed,
  );
  assert.deepEqual(seen, [
    { method: "inbox.list", parameters: { limit: 10 } },
    { method: "inbox.show", parameters: { itemId } },
    { method: "inbox.respond", parameters: respondInput },
    { method: "inbox.settle", parameters: settleInput },
    { method: "inbox.snooze", parameters: snoozeInput },
  ]);
});

void test("inbox SDK refuses an answer other than the one sent", async () => {
  await assert.rejects(
    clientFor(responded).respondToInboxItem(
      { ...respondInput, decision: "deny" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(responded).respondToInboxItem(
      { ...respondInput, requestDigest: `sha256:${"c".repeat(64)}` },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(responded).respondToInboxItem(
      { ...respondInput, itemId: `inbox_${"c".repeat(32)}` },
      options,
    ),
    isOutcomeUnknown,
  );
});

/** B4: a person's decision on a bot's proposal, which ran the proposed operation. */
const { approvalId: _approval, turnId: _turn, ...openItem } = open;
const confirmationItem = { ...openItem, kind: "confirmation" } as const;
const proposal = {
  createdAt: at,
  expiresAt: "2026-10-04T12:00:00.000Z",
  input: {
    commandId: "command_x",
    expectedRevision: "3",
    sessionId: "session_01",
  },
  inputDigest: "e".repeat(64),
  itemId,
  operation: "session.archive",
  principalId: "principal_bot",
  requestDigest: digest,
  resolution: {
    actorId: "actor_local_user",
    executedReceiptId: "receipt_09",
    resolvedAt: later,
  },
  revision: "3",
  status: "confirmed",
  targets: [{ id: "session_01", type: "session" }],
} as const;
const confirmed = {
  commandId: respondInput.commandId,
  confirmation: proposal,
  delivery: "new",
  executed: {
    ...receiptOf("session.archive", "command_x", {
      id: "session_01",
      type: "session",
    }),
    proposedBy: "principal_bot",
    receiptId: "receipt_09",
  },
  item: { ...confirmationItem, revision: "2", state: "settled" },
  method: "inbox.respond",
  receipt: {
    ...receiptOf("inbox.respond", respondInput.commandId, {
      id: itemId,
      type: "inbox_item",
    }),
    proposedBy: "principal_bot",
  },
} as const;

void test("inbox SDK refuses a decision on a bot's proposal other than the one read", async () => {
  assert.deepEqual(
    await clientFor(confirmed).respondToInboxItem(respondInput, options),
    confirmed,
  );
  await assert.rejects(
    clientFor(confirmed).respondToInboxItem(
      { ...respondInput, requestDigest: `sha256:${"c".repeat(64)}` },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(confirmed).respondToInboxItem(
      { ...respondInput, decision: "deny" },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("inbox SDK refuses a change to another item or state", async () => {
  const input = {
    commandId: "command_02",
    expectedRevision: "1",
    itemId,
  } as const;
  await assert.rejects(
    clientFor(snoozed).settleInboxItem(
      { ...input, commandId: "command_03" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(settledResult).settleInboxItem(
      { ...input, itemId: `inbox_${"c".repeat(32)}` },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(snoozed).snoozeInboxItem(
      { ...input, commandId: "command_03", until: at },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("inbox SDK refuses a list or item outside the request", async () => {
  await assert.rejects(
    clientFor({ items: [open], method: "inbox.list" }).listInbox(
      { limit: 10, state: "settled" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor({
      items: [open, { ...open, itemId: `inbox_${"d".repeat(32)}` }],
      method: "inbox.list",
    }).listInbox({ limit: 1 }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor({
      approval: pending,
      item: open,
      method: "inbox.show",
    }).showInboxItem({ itemId: `inbox_${"c".repeat(32)}` }, options),
    isInvalidResponse,
  );
});

/** MUSTREAD-1: a Session's text for its person, posted with its own credential. */
const mustRead = {
  ...openItem,
  kind: "must_read",
  title: "Draft: release notes",
} as const;
const postInput = {
  commandId: "command_04",
  markdown: "# Release notes\n\n- one",
  title: "Draft: release notes",
} as const;
const posted = {
  commandId: "command_04",
  delivery: "new",
  item: mustRead,
  method: "inbox.post",
  receipt: {
    ...receiptOf("inbox.post", "command_04", {
      id: itemId,
      type: "inbox_item",
    }),
    aggregateRevision: "1",
  },
} as const;

void test("inbox SDK posts a must-read text and shows it back", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(posted, seen).postInboxItem(postInput, options),
    posted,
  );
  const shown = {
    item: mustRead,
    markdown: postInput.markdown,
    method: "inbox.show",
  };
  assert.deepEqual(
    await clientFor(shown, seen).showInboxItem({ itemId }, options),
    shown,
  );
  assert.deepEqual(seen, [
    { method: "inbox.post", parameters: postInput },
    { method: "inbox.show", parameters: { itemId } },
  ]);
});

void test("inbox SDK refuses a post answered with another command or title", async () => {
  await assert.rejects(
    clientFor(posted).postInboxItem(
      { ...postInput, commandId: "command_05" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(posted).postInboxItem(
      { ...postInput, title: "Another text" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor({ ...posted, item: { ...confirmationItem } }).postInboxItem(
      postInput,
      options,
    ),
    isOutcomeUnknown,
  );
});
