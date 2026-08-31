import assert from "node:assert/strict";
import test from "node:test";

import { type CliDependencies, type CliIo, makeCli } from "../index.js";

const unexpected = (): Promise<never> =>
  Promise.reject(new Error("The dependency should not be called."));

const makeDependencies = (
  overrides: Partial<CliDependencies> = {},
): CliDependencies => ({
  acknowledgeRunDelivery: unexpected,
  acquireTerminalController: unexpected,
  attachWorkspaceRepository: unexpected,
  cancelRunQuestion: unexpected,
  checkRunInbox: unexpected,
  closeTerminal: unexpected,
  createRun: unexpected,
  createSession: unexpected,
  createTerminal: unexpected,
  getReceipt: unexpected,
  interruptTurn: unexpected,
  listProjects: unexpected,
  listReceipts: unexpected,
  listRuns: unexpected,
  listSessionEvents: unexpected,
  listSessions: unexpected,
  listTasks: unexpected,
  listTerminalEvents: unexpected,
  listTerminals: unexpected,
  listWorkspaces: unexpected,
  openRunQuestion: unexpected,
  readStatus: unexpected,
  readTerminal: unexpected,
  registerProject: unexpected,
  releaseTerminalController: unexpected,
  replyRunQuestion: unexpected,
  requestTerminalController: unexpected,
  resizeTerminal: unexpected,
  sendTurn: unexpected,
  settleRunDispatchTerminal: unexpected,
  showCurrentContext: unexpected,
  showDispatch: unexpected,
  showProject: unexpected,
  showRun: unexpected,
  showSession: unexpected,
  showTask: unexpected,
  showTerminal: unexpected,
  showTerminalControllerRequest: unexpected,
  showTurn: unexpected,
  showWorkspace: unexpected,
  signalTerminal: unexpected,
  startSession: unexpected,
  writeTerminalInput: unexpected,
  ...overrides,
});

const createIo = (stdin?: CliIo["stdin"]) => {
  const stderr: string[] = [];
  const stdout: string[] = [];
  const io: CliIo = {
    stderr: (text) => stderr.push(text),
    ...(stdin === undefined ? {} : { stdin }),
    stdout: (text) => stdout.push(text),
  };
  return { io, stderr, stdout };
};

const createdAt = "2026-08-10T08:00:00.000Z";
const session = {
  createdAt,
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  runtime: "codex",
  schemaVersion: 2,
  state: "idle",
  updatedAt: createdAt,
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt,
  eventCursor: "8",
  method: "session.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: session.id, type: "session" },
  updatedAt: createdAt,
} as const;

void test("parses compact durable session commands", async () => {
  let createInput: unknown;
  let eventInput: unknown;
  let startInput: unknown;
  const dependencies = makeDependencies({
    createSession: (input) => {
      createInput = input;
      return Promise.resolve({
        ok: true,
        value: {
          delivery: "new",
          method: "session.create",
          receipt,
          session,
        },
      });
    },
    listSessionEvents: (input) => {
      eventInput = input;
      return Promise.resolve({
        ok: true,
        value: {
          headSessionCursor: "1",
          items: [],
          method: "session.events.list",
          sessionId: session.id,
        },
      });
    },
    startSession: (input) => {
      startInput = input;
      return Promise.resolve({
        ok: true,
        value: {
          delivery: "new",
          method: "session.start",
          receipt: {
            ...receipt,
            aggregateRevision: "2",
            method: "session.start",
          },
          session: {
            ...session,
            revision: "2",
            state: "starting",
          },
        },
      });
    },
  });
  const cli = makeCli(dependencies);
  const createCapture = createIo();
  const piCreateCapture = createIo();
  const eventCapture = createIo();

  assert.equal(
    await cli(
      [
        "session",
        "create",
        session.workspaceId,
        "--command-id",
        receipt.commandId,
        "--json",
      ],
      "0.0.0",
      createCapture.io,
    ),
    0,
  );
  assert.deepEqual(createInput, {
    commandId: receipt.commandId,
    workspaceId: session.workspaceId,
  });
  assert.equal(
    JSON.parse(createCapture.stdout.join("")).result.result.sessionId,
    session.id,
  );

  assert.equal(
    await cli(
      ["session", "create", session.workspaceId, "--runtime", "pi"],
      "0.0.0",
      piCreateCapture.io,
    ),
    64,
  );
  assert.match(piCreateCapture.stderr.join(""), /unknown option/u);

  assert.equal(
    await cli(
      ["session", "events", session.id, "--after", "1", "--limit", "2"],
      "0.0.0",
      eventCapture.io,
    ),
    0,
  );
  assert.deepEqual(eventInput, {
    afterSessionCursor: "1",
    limit: 2,
    sessionId: session.id,
  });

  const startCapture = createIo();
  assert.equal(
    await cli(
      [
        "session",
        "start",
        session.id,
        "--expected-revision",
        "1",
        "--command-id",
        "command_start_01",
        "--json",
      ],
      "0.0.0",
      startCapture.io,
    ),
    0,
  );
  assert.deepEqual(startInput, {
    commandId: "command_start_01",
    expectedRevision: "1",
    sessionId: session.id,
  });
  assert.deepEqual(JSON.parse(startCapture.stdout.join("")).result.result, {
    delivery: "new",
    receipt: {
      ...receipt,
      aggregateRevision: "2",
      method: "session.start",
    },
    revision: "2",
    sessionId: session.id,
    state: "starting",
  });
});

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
      return Promise.resolve({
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
      return Promise.resolve({
        ok: true,
        value: {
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
      return Promise.resolve({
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
  const cli = makeCli(dependencies);
  const sendCapture = createIo(() => Promise.resolve(message.body));
  assert.equal(
    await cli(
      [
        "session",
        "message",
        "send",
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
  const cli = makeCli(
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
  const cli = makeCli(dependencies);
  const runtimeCapture = createIo();
  const cursorCapture = createIo();

  assert.equal(
    await cli(
      ["session", "create", "workspace_01", "--runtime", "pi", "--json"],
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
