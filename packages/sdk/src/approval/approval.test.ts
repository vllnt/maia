import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-10-03T12:00:00.000Z";
const digest = `sha256:${"b".repeat(64)}`;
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
  approvalId: pending.approvalId,
  commandId: "command_01",
  decision: "approve_for_session",
  requestDigest: digest,
} as const;
const responded = {
  approval: {
    ...pending,
    resolution: {
      actorId: "actor_local_user",
      forSession: true,
      resolvedAt: "2026-10-03T12:01:00.000Z",
    },
    revision: "2",
    status: "approved",
  },
  commandId: respondInput.commandId,
  delivery: "new",
  method: "approval.respond",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: respondInput.commandId,
    createdAt: "2026-10-03T12:01:00.000Z",
    eventCursor: "4",
    method: "approval.respond",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: pending.approvalId, type: "approval" },
    updatedAt: "2026-10-03T12:01:00.000Z",
  },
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
/** An unverifiable answer leaves its outcome to reconcile by command id. */
const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";

void test("approval SDK maps list, show and respond losslessly", async () => {
  const seen: unknown[] = [];
  const listed = { items: [pending], method: "approval.list" };
  assert.deepEqual(
    await clientFor(listed, seen).listApprovals({ limit: 10 }, options),
    listed,
  );
  const shown = { approval: pending, method: "approval.show" };
  assert.deepEqual(
    await clientFor(shown, seen).showApproval(
      { approvalId: pending.approvalId },
      options,
    ),
    shown,
  );
  assert.deepEqual(
    await clientFor(responded, seen).respondToApproval(respondInput, options),
    responded,
  );
  assert.deepEqual(seen, [
    { method: "approval.list", parameters: { limit: 10 } },
    {
      method: "approval.show",
      parameters: { approvalId: pending.approvalId },
    },
    { method: "approval.respond", parameters: respondInput },
  ]);
});

void test("approval SDK refuses a resolution other than the decision sent", async () => {
  await assert.rejects(
    clientFor(responded).respondToApproval(
      { ...respondInput, decision: "approve" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(responded).respondToApproval(
      { ...respondInput, requestDigest: `sha256:${"c".repeat(64)}` },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor({ items: [pending], method: "approval.list" }).listApprovals(
      { limit: 10, sessionId: "session_02" },
      options,
    ),
    isInvalidResponse,
  );
});
