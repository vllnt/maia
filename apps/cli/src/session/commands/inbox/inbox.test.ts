import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { makeTestCli, unexpected } from "../../../testing/cli.js";
import { createIo, makeDependencies } from "../testing/dependencies.js";
import { createdAt, receipt } from "../testing/sessions.js";

void test("routes explicit attached Session send, check, and ack", async () => {
  const calls: unknown[] = [];
  const message = {
    body: "hello from stdin",
    createdAt,
    digest: "a".repeat(64),
    id: "message_01",
    recipientSessionId: "session_recipient",
    schemaVersion: 1 as const,
    senderSessionId: "session_sender",
    subject: "subject",
    workspaceId: "workspace_01",
  };
  const mailboxReceipt = {
    ...receipt,
    aggregateRevision: "2",
    method: "session.message.send",
    target: { id: "mailbox_01", type: "session-mailbox" },
  };
  const pending = {
    attemptCount: 1,
    createdAt,
    firstCheckedAt: createdAt,
    id: "delivery_01",
    lastCheckedAt: createdAt,
    mailboxId: "mailbox_01",
    message,
    sequence: "1",
    state: "pending" as const,
  };
  const dependencies = makeDependencies({
    acknowledgeAttachedSessionDelivery: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          deliveryRecord: {
            ...pending,
            acknowledgedAt: createdAt,
            acknowledgingSessionId: "session_recipient",
            state: "acknowledged",
          },
          mailboxId: "mailbox_01",
          mailboxRevision: "3",
          method: "session.inbox.ack",
          receipt: {
            ...mailboxReceipt,
            aggregateRevision: "3",
            commandId: "command_ack",
            method: "session.inbox.ack",
          },
        },
      });
    },
    checkAttachedSessionInbox: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          content: "untrusted_peer",
          deliveries: [pending],
          mailbox: {
            contentBytes: "23",
            createdAt,
            deliveryCount: "1",
            id: "mailbox_01",
            revision: "2",
            schemaVersion: 1,
            sessionId: "session_recipient",
            updatedAt: createdAt,
            workspaceId: "workspace_01",
          },
          method: "session.inbox.check",
        },
      });
    },
    sendAttachedSessionMessage: (input) => {
      calls.push(input);
      return Effect.succeed({
        ok: true,
        value: {
          delivery: "new",
          deliveryId: pending.id,
          mailboxId: pending.mailboxId,
          message,
          method: "session.message.send",
          receipt: mailboxReceipt,
          sequence: pending.sequence,
        },
      });
    },
  });
  const cli = makeTestCli(dependencies);
  const sendCapture = createIo(() => Effect.succeed(message.body));
  assert.equal(
    await cli(
      [
        "session",
        "message",
        "send",
        "--session",
        message.recipientSessionId,
        "--attached",
        "--subject",
        message.subject,
        "--body-stdin",
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      sendCapture.io,
    ),
    0,
  );
  assert.doesNotMatch(sendCapture.stdout.join(""), /hello from stdin/u);
  assert.equal(
    await cli(
      ["session", "inbox", "check", "--attached", "--limit", "16", "--json"],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.equal(
    await cli(
      [
        "session",
        "inbox",
        "ack",
        pending.id,
        "--attached",
        "--expected-mailbox-revision",
        "2",
        "--command-id",
        "command_ack",
        "--json",
      ],
      "0.0.0",
      createIo().io,
    ),
    0,
  );
  assert.deepEqual(calls, [
    {
      body: message.body,
      commandId: receipt.commandId,
      recipientSessionId: message.recipientSessionId,
      subject: message.subject,
    },
    { limit: 16 },
    {
      commandId: "command_ack",
      deliveryId: pending.id,
      expectedMailboxRevision: "2",
    },
  ]);
});

void test("rejects attached Session identity overrides before I/O", async () => {
  let calls = 0;
  const cli = makeTestCli(
    makeDependencies({
      checkAttachedSessionInbox: () => {
        calls += 1;
        return unexpected();
      },
      sendAttachedSessionMessage: () => {
        calls += 1;
        return unexpected();
      },
    }),
  );
  const outcomes = await Promise.all(
    [
      ["session", "inbox", "check", "--limit", "1"],
      ["session", "inbox", "check", "--attached", "--sender", "session_fake"],
      [
        "session",
        "message",
        "send",
        "--session",
        "session_recipient",
        "--attached",
        "--subject",
        "subject",
        "--body-stdin",
        "--workspace",
        "workspace_fake",
      ],
    ].map((arguments_) =>
      cli([...arguments_, "--json"], "0.0.0", createIo().io),
    ),
  );
  assert.deepEqual(outcomes, [64, 64, 64]);
  assert.equal(calls, 0);
});

void test("rejects unsupported runtime and cursor input before I/O", async () => {
  let calls = 0;
  const dependencies = makeDependencies({
    createSession: () => {
      calls += 1;
      return unexpected();
    },
    listSessionEvents: () => {
      calls += 1;
      return unexpected();
    },
    startSession: () => {
      calls += 1;
      return unexpected();
    },
  });
  const cli = makeTestCli(dependencies);
  const runtimeCapture = createIo();
  const cursorCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--runtime",
        "pi",
        "--json",
      ],
      "0.0.0",
      runtimeCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "create",
        "--workspace",
        "workspace_01",
        "--runtime",
        "codex",
        "--profile",
        "pi-rpc",
        "--json",
      ],
      "0.0.0",
      runtimeCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "events",
        "list",
        "--session",
        "session_01",
        "--after",
        "9223372036854775808",
        "--json",
      ],
      "0.0.0",
      cursorCapture.io,
    ),
    64,
  );
  assert.equal(
    await cli(
      [
        "session",
        "start",
        "session_01",
        "--expected-revision",
        "9223372036854775808",
        "--json",
      ],
      "0.0.0",
      createIo().io,
    ),
    64,
  );
  assert.equal(calls, 0);
});
