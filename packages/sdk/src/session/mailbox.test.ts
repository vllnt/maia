import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";

import { createLocalNodeClient } from "../index.js";

void test("routes typed Session mailbox operations", async () => {
  const methods: string[] = [];
  const recordedAt = "2026-08-21T00:00:00.000Z";
  const message = {
    body: "hello",
    createdAt: recordedAt,
    digest: "a".repeat(64),
    id: "message_01",
    recipientSessionId: "session_recipient",
    schemaVersion: 1,
    senderSessionId: "session_sender",
    subject: "subject",
    workspaceId: "workspace_01",
  } as const;
  const pending = {
    attemptCount: 1,
    createdAt: recordedAt,
    id: "delivery_01",
    mailboxId: "mailbox_01",
    message,
    sequence: "1",
    state: "pending" as const,
  };
  const receipt = (method: string, revision: string) => ({
    actorId: "actor_local_user",
    aggregateRevision: revision,
    commandId: `command_${revision}`,
    createdAt: recordedAt,
    eventCursor: revision,
    method,
    receiptId: `receipt_${revision}`,
    schemaVersion: 1 as const,
    state: "succeeded" as const,
    target: { id: "mailbox_01", type: "session-mailbox" },
    updatedAt: recordedAt,
  });
  const results = new Map<string, unknown>([
    [
      "session.inbox.ack",
      {
        delivery: "new",
        deliveryRecord: {
          ...pending,
          acknowledgedAt: recordedAt,
          acknowledgingSessionId: "session_recipient",
          state: "acknowledged",
        },
        mailboxId: "mailbox_01",
        mailboxRevision: "3",
        method: "session.inbox.ack",
        receipt: receipt("session.inbox.ack", "3"),
      },
    ],
    [
      "session.inbox.check",
      {
        content: "untrusted_peer",
        deliveries: [pending],
        mailbox: {
          contentBytes: "12",
          createdAt: recordedAt,
          deliveryCount: "1",
          id: "mailbox_01",
          revision: "2",
          schemaVersion: 1,
          sessionId: "session_recipient",
          updatedAt: recordedAt,
          workspaceId: "workspace_01",
        },
        method: "session.inbox.check",
      },
    ],
    [
      "session.message.send",
      {
        delivery: "new",
        deliveryId: pending.id,
        mailboxId: pending.mailboxId,
        message,
        method: "session.message.send",
        receipt: receipt("session.message.send", "2"),
        sequence: pending.sequence,
      },
    ],
  ]);
  const client = createLocalNodeClient({
    request(envelope) {
      const method = (envelope.payload as { readonly method: string }).method;
      methods.push(method);
      return Promise.resolve({
        correlationId: envelope.messageId,
        kind: "response",
        messageId: `response_${String(methods.length)}`,
        payload: { ok: true, result: results.get(method) },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      });
    },
  });
  await client.sendSessionMessage(
    {
      body: message.body,
      commandId: "command_2",
      recipientSessionId: message.recipientSessionId,
      subject: message.subject,
    },
    { messageId: "request_send" },
  );
  await client.checkSessionInbox({ limit: 8 }, { messageId: "request_check" });
  await client.acknowledgeSessionDelivery(
    {
      commandId: "command_3",
      deliveryId: pending.id,
      expectedMailboxRevision: "2",
    },
    { messageId: "request_ack" },
  );
  assert.deepEqual(methods, [
    "session.message.send",
    "session.inbox.check",
    "session.inbox.ack",
  ]);
});
