import { describe, expect, it } from "vitest";

import {
  sessionCreateParametersSchema,
  sessionDeliverySchema,
  sessionEventSchema,
  sessionEventsListParametersSchema,
  sessionInboxCheckResultSchema,
  sessionMessageSendParametersSchema,
  sessionSchema,
  sessionStartParametersSchema,
} from "./contract.js";

const session = {
  createdAt: "2026-08-10T08:00:00.000Z",
  id: "session_01",
  projectId: "project_01",
  revision: "1",
  runtime: "codex",
  schemaVersion: 2,
  state: "idle",
  updatedAt: "2026-08-10T08:00:00.000Z",
  workspaceId: "workspace_01",
  workspaceRevision: "2",
} as const;

const currentCodexSession = {
  ...session,
  profile: "codex",
  schemaVersion: 3,
} as const;

const piRpcSession = {
  ...session,
  profile: "pi-rpc",
  runtime: "pi",
  schemaVersion: 3,
} as const;

describe("Session mailbox protocol", () => {
  const message = {
    body: "hello",
    createdAt: "2026-08-21T00:00:00.000Z",
    digest: "a".repeat(64),
    id: "message_01",
    recipientSessionId: "session_recipient",
    schemaVersion: 1,
    senderSessionId: "session_sender",
    subject: "subject",
    workspaceId: "workspace_01",
  } as const;

  it("accepts bounded text and rejects hostile message input", () => {
    expect(
      sessionMessageSendParametersSchema.safeParse({
        body: "hello",
        commandId: "command_send",
        recipientSessionId: "session_recipient",
        subject: "subject",
      }).success,
    ).toBe(true);
    ["", "nul\0body", "x".repeat(4097)].forEach((body) => {
      expect(
        sessionMessageSendParametersSchema.safeParse({
          body,
          commandId: "command_send",
          recipientSessionId: "session_recipient",
          subject: "subject",
        }).success,
      ).toBe(false);
    });
  });

  it("requires exact pending/acknowledged delivery state", () => {
    const pending = {
      attemptCount: 0,
      createdAt: message.createdAt,
      id: "delivery_01",
      mailboxId: "mailbox_01",
      message,
      sequence: "1",
      state: "pending",
    } as const;
    expect(sessionDeliverySchema.safeParse(pending).success).toBe(true);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        message: { ...message, recipientSessionId: message.senderSessionId },
      }).success,
    ).toBe(false);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        acknowledgedAt: message.createdAt,
      }).success,
    ).toBe(false);
    expect(
      sessionDeliverySchema.safeParse({
        ...pending,
        acknowledgedAt: message.createdAt,
        acknowledgingSessionId: "session_recipient",
        state: "acknowledged",
      }).success,
    ).toBe(true);
  });

  it("rejects deliveries correlated to another mailbox", () => {
    expect(
      sessionInboxCheckResultSchema.safeParse({
        deliveries: [
          {
            attemptCount: 1,
            createdAt: message.createdAt,
            id: "delivery_01",
            mailboxId: "mailbox_01",
            message,
            sequence: "1",
            state: "pending",
          },
        ],
        mailbox: {
          contentBytes: "12",
          createdAt: message.createdAt,
          deliveryCount: "1",
          id: "mailbox_01",
          revision: "2",
          schemaVersion: 1,
          sessionId: "session_other",
          updatedAt: message.createdAt,
          workspaceId: "workspace_01",
        },
        method: "session.inbox.check",
      }).success,
    ).toBe(false);
    expect(
      sessionInboxCheckResultSchema.safeParse({
        deliveries: [
          {
            attemptCount: 1,
            createdAt: message.createdAt,
            id: "delivery_two",
            mailboxId: "mailbox_01",
            message,
            sequence: "2",
            state: "pending",
          },
          {
            attemptCount: 1,
            createdAt: message.createdAt,
            id: "delivery_one",
            mailboxId: "mailbox_01",
            message: { ...message, id: "message_02" },
            sequence: "1",
            state: "pending",
          },
        ],
        mailbox: {
          contentBytes: "12",
          createdAt: message.createdAt,
          deliveryCount: "2",
          id: "mailbox_01",
          revision: "3",
          schemaVersion: 1,
          sessionId: "session_recipient",
          updatedAt: message.createdAt,
          workspaceId: "workspace_01",
        },
        method: "session.inbox.check",
      }).success,
    ).toBe(false);
  });
});

describe("session protocol", () => {
  it("accepts strict durable session creation and activation contracts", () => {
    expect(sessionSchema.parse(session)).toEqual(session);
    expect(sessionSchema.parse(currentCodexSession)).toEqual(
      currentCodexSession,
    );
    expect(sessionSchema.parse(piRpcSession)).toEqual(piRpcSession);
    expect(
      sessionCreateParametersSchema.parse({
        commandId: "command_01",
        expectedRevision: "0",
        runtime: "codex",
        workspaceId: "workspace_01",
      }),
    ).toEqual({
      commandId: "command_01",
      expectedRevision: "0",
      runtime: "codex",
      workspaceId: "workspace_01",
    });
    expect(
      sessionCreateParametersSchema.parse({
        commandId: "command_pi_01",
        expectedRevision: "0",
        profile: "pi-rpc",
        runtime: "pi",
        workspaceId: "workspace_01",
      }),
    ).toEqual({
      commandId: "command_pi_01",
      expectedRevision: "0",
      profile: "pi-rpc",
      runtime: "pi",
      workspaceId: "workspace_01",
    });
    expect(
      sessionStartParametersSchema.parse({
        commandId: "command_start_01",
        expectedRevision: "1",
        sessionId: session.id,
      }),
    ).toEqual({
      commandId: "command_start_01",
      expectedRevision: "1",
      sessionId: session.id,
    });
    expect(
      [
        "starting",
        "running",
        "waiting-approval",
        "interrupted",
        "recovering",
        "stopping",
        "stopped",
        "failed",
      ].every(
        (state) => sessionSchema.safeParse({ ...session, state }).success,
      ),
    ).toBe(true);
  });

  it("rejects fabricated runtime state and excess fields", () => {
    expect(sessionSchema.safeParse({ ...session, state: "busy" }).success).toBe(
      false,
    );
    expect(sessionSchema.safeParse({ ...session, processId: 42 }).success).toBe(
      false,
    );
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "command_01",
        expectedRevision: "1",
        runtime: "codex",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      sessionCreateParametersSchema.safeParse({
        commandId: "command_pi_01",
        expectedRevision: "0",
        profile: "codex",
        runtime: "pi",
        workspaceId: "workspace_01",
      }).success,
    ).toBe(false);
    expect(
      sessionSchema.safeParse({
        ...piRpcSession,
        profile: "codex",
      }).success,
    ).toBe(false);
  });

  it("keeps session and global cursor domains explicit and bounded", () => {
    const event = {
      commandId: "command_01",
      eventType: "session.created",
      globalCursor: "44",
      payload: {
        profile: "codex",
        projectId: "project_01",
        runtime: "codex",
        workspaceId: "workspace_01",
        workspaceRevision: "2",
      },
      recordedAt: "2026-08-10T08:00:00.000Z",
      schemaVersion: 3,
      sessionCursor: "1",
      sessionId: "session_01",
    } as const;
    const startRequestedEvent = {
      ...event,
      commandId: "command_start_01",
      eventType: "session.start.requested",
      payload: { profile: "codex", runtime: "codex" },
      schemaVersion: 3,
      sessionCursor: "2",
    } as const;
    expect(sessionEventSchema.parse(event)).toEqual(event);
    expect(sessionEventSchema.parse(startRequestedEvent)).toEqual(
      startRequestedEvent,
    );
    expect(
      sessionEventsListParametersSchema.parse({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: "session_01",
      }),
    ).toEqual({
      afterSessionCursor: "0",
      limit: 32,
      sessionId: "session_01",
    });
    expect(
      sessionEventsListParametersSchema.safeParse({
        afterCursor: "0",
        limit: 32,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
    expect(
      sessionEventsListParametersSchema.safeParse({
        afterSessionCursor: "0",
        limit: 33,
        sessionId: "session_01",
      }).success,
    ).toBe(false);
  });
});
