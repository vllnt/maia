import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { MAX_SESSION_MAILBOX_DELIVERIES } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../storage/schema/index.js";
import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../../testing/database/index.js";

import {
  acknowledgeSessionDelivery,
  checkSessionInbox,
  createSessionMailbox,
  sendSessionMessage,
  sessionInboxAckRequestDigest,
  sessionMessageRequestDigest,
} from "./mailbox.js";

const recordedAt = "2026-08-21T00:00:00.000Z";
const actorId = "actor_local_user";

const seedSession = (input: {
  readonly database: DatabaseSync;
  readonly projectId?: string;
  readonly sessionId: string;
  readonly state?: string;
  readonly workspaceId?: string;
}): void => {
  const workspaceId = input.workspaceId ?? "workspace_mailbox";
  const projectId = input.projectId ?? "project_mailbox";
  const state = input.state ?? "running";
  seedSessionTestProject(input.database, projectId, { recordedAt });
  input.database.exec(`
    INSERT OR IGNORE INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      '${workspaceId}', '${projectId}', '${workspaceId}', 'local-main', 'ready', 1,
      '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      '${input.sessionId}', '${workspaceId}', 1, 'pi', 'pi-rpc', '${state}', 1,
      '${recordedAt}', '${recordedAt}'
    );
  `);
  createSessionMailbox(input.database, {
    recordedAt,
    sessionId: input.sessionId,
    workspaceId,
  });
};

const makeDatabase = (): DatabaseSync => {
  const database = makeMigratedTestDatabase(recordedAt);
  seedSession({ database, sessionId: "session_sender" });
  seedSession({ database, sessionId: "session_recipient" });
  return database;
};

const sendParameters = (commandId: string, body = "hello") => ({
  body,
  commandId,
  recipientSessionId: "session_recipient",
  subject: "subject",
});

const send = (
  database: DatabaseSync,
  commandId: string,
  message: string | { readonly at?: string; readonly body?: string } = {},
) => {
  const { at = recordedAt, body } =
    typeof message === "string" ? { body: message } : message;
  const parameters = sendParameters(commandId, body);
  return sendSessionMessage(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionMessageRequestDigest({
        parameters,
        senderSessionId: "session_sender",
        workspaceId: "workspace_mailbox",
      }),
      senderSessionId: "session_sender",
      workspaceId: "workspace_mailbox",
    },
    at,
  );
};

const recipient = {
  sessionId: "session_recipient",
  workspaceId: "workspace_mailbox",
};
const minutesAfter = (minutes: number): string =>
  new Date(Date.parse(recordedAt) + minutes * 60_000).toISOString();
const overflow = { at: minutesAfter(300), body: "x" };

const fillMailbox = (database: DatabaseSync, count: number, body: string) =>
  Array.from({ length: count }, (_, index) =>
    send(database, `command_fill_${String(index)}`, {
      at: minutesAfter(index),
      body,
    }),
  );

const checkRecipient = (database: DatabaseSync, limit = 16) =>
  checkSessionInbox(
    database,
    { parameters: { limit }, ...recipient },
    recordedAt,
  );

const acknowledge = (
  database: DatabaseSync,
  deliveryId: string,
  commandId: string,
) => {
  const parameters = {
    commandId,
    deliveryId,
    expectedMailboxRevision: checkRecipient(database, 1).mailbox.revision,
  };
  return acknowledgeSessionDelivery(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionInboxAckRequestDigest({ parameters, ...recipient }),
      ...recipient,
    },
    recordedAt,
  );
};

const messageCount = (database: DatabaseSync) =>
  database.prepare("SELECT count(*) AS count FROM session_messages").get();

describe("Session mailbox storage", () => {
  it("persists FIFO messages and replays exact send and acknowledgement", () => {
    const database = makeDatabase();
    const first = send(database, "command_send_one", "one");
    const replay = send(database, "command_send_one", "one");
    const second = send(database, "command_send_two", "two");
    expect(() => send(database, "command_send_one", "changed")).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    expect(replay).toMatchObject({
      delivery: "duplicate",
      deliveryId: first.deliveryId,
    });
    const checked = checkSessionInbox(
      database,
      {
        parameters: { limit: 16 },
        sessionId: "session_recipient",
        workspaceId: "workspace_mailbox",
      },
      recordedAt,
    );
    expect(checked.deliveries.map((delivery) => delivery.message.body)).toEqual(
      ["one", "two"],
    );
    expect(checked.deliveries.at(1)?.id).toBe(second.deliveryId);
    expect(
      JSON.stringify(
        database
          .prepare(
            "SELECT event_type AS eventType, payload_json AS payloadJson FROM domain_events WHERE aggregate_type = 'session-mailbox' ORDER BY global_sequence",
          )
          .all(),
      ),
    ).not.toMatch(/hello|subject|one|two/u);
    const parameters = {
      commandId: "command_ack_one",
      deliveryId: first.deliveryId,
      expectedMailboxRevision: checked.mailbox.revision,
    };
    const input = {
      actorId,
      parameters,
      requestDigest: sessionInboxAckRequestDigest({
        parameters,
        sessionId: "session_recipient",
        workspaceId: "workspace_mailbox",
      }),
      sessionId: "session_recipient",
      workspaceId: "workspace_mailbox",
    };
    const acknowledged = acknowledgeSessionDelivery(
      database,
      input,
      recordedAt,
    );
    expect(acknowledged.deliveryRecord).toMatchObject({
      acknowledgingSessionId: "session_recipient",
      state: "acknowledged",
    });
    send(database, "command_send_three", "three");
    expect(send(database, "command_send_one", "one")).toEqual({
      ...first,
      delivery: "duplicate",
    });
    expect(acknowledgeSessionDelivery(database, input, recordedAt)).toEqual({
      ...acknowledged,
      delivery: "duplicate",
    });
    expect(
      checkSessionInbox(
        database,
        {
          parameters: {},
          sessionId: "session_recipient",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ).deliveries.map((delivery) => delivery.message.body),
    ).toEqual(["two", "three"]);
    const senderMailbox = checkSessionInbox(
      database,
      {
        parameters: {},
        sessionId: "session_sender",
        workspaceId: "workspace_mailbox",
      },
      recordedAt,
    ).mailbox;
    const wrongOwner = {
      commandId: "command_wrong_owner",
      deliveryId: second.deliveryId,
      expectedMailboxRevision: senderMailbox.revision,
    };
    expect(() =>
      acknowledgeSessionDelivery(
        database,
        {
          actorId,
          parameters: wrongOwner,
          requestDigest: sessionInboxAckRequestDigest({
            parameters: wrongOwner,
            sessionId: "session_sender",
            workspaceId: "workspace_mailbox",
          }),
          sessionId: "session_sender",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "resource_not_found" }));
    database.close();
  });

  it("accepts the operator or the Session's own actor and refuses another Session's actor", () => {
    const database = makeDatabase();
    const sendAs = (commandId: string, sender: string) => {
      const parameters = sendParameters(commandId);
      return sendSessionMessage(
        database,
        {
          actorId: sender,
          parameters,
          requestDigest: sessionMessageRequestDigest({
            parameters,
            senderSessionId: "session_sender",
            workspaceId: "workspace_mailbox",
          }),
          senderSessionId: "session_sender",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      );
    };
    expect(sendAs("command_own", "actor_session_sender")).toMatchObject({
      delivery: "new",
    });
    expect(() => sendAs("command_forged", "actor_session_recipient")).toThrow(
      expect.objectContaining({ code: "authentication_failed" }),
    );
    expect(() => sendAs("command_arbitrary", "actor_anyone")).toThrow(
      expect.objectContaining({ code: "authentication_failed" }),
    );
    const delivered = sendAs("command_operator", actorId);
    const parameters = {
      commandId: "command_ack_forged",
      deliveryId: delivered.deliveryId,
      expectedMailboxRevision: checkSessionInbox(
        database,
        {
          parameters: {},
          sessionId: "session_recipient",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ).mailbox.revision,
    };
    expect(() =>
      acknowledgeSessionDelivery(
        database,
        {
          actorId: "actor_session_sender",
          parameters,
          requestDigest: sessionInboxAckRequestDigest({
            parameters,
            sessionId: "session_recipient",
            workspaceId: "workspace_mailbox",
          }),
          sessionId: "session_recipient",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "authentication_failed" }));
    expect(
      acknowledgeSessionDelivery(
        database,
        {
          actorId: "actor_session_recipient",
          parameters,
          requestDigest: sessionInboxAckRequestDigest({
            parameters,
            sessionId: "session_recipient",
            workspaceId: "workspace_mailbox",
          }),
          sessionId: "session_recipient",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toMatchObject({ delivery: "new" });
    database.close();
  });

  it("retains pending delivery across database restart", () => {
    const root = mkdtempSync(join(tmpdir(), "maia-session-mailbox-"));
    const path = join(root, "maia.sqlite");
    try {
      const first = new DatabaseSync(path);
      configureDatabase(first);
      applyMigrations(first, LATEST_SCHEMA_VERSION, recordedAt);
      seedSession({ database: first, sessionId: "session_sender" });
      seedSession({ database: first, sessionId: "session_recipient" });
      const sent = send(first, "command_restart");
      first.close();
      const restarted = new DatabaseSync(path);
      configureDatabase(restarted);
      expect(
        checkSessionInbox(
          restarted,
          {
            parameters: {},
            sessionId: "session_recipient",
            workspaceId: "workspace_mailbox",
          },
          recordedAt,
        ).deliveries.at(0)?.id,
      ).toBe(sent.deliveryId);
      restarted.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("denies self, another Project, stopped-recipient, and digest spoofing, and reaches another Workspace of the Project (B4)", () => {
    const database = makeDatabase();
    seedSession({
      database,
      sessionId: "session_other",
      workspaceId: "workspace_other",
    });
    seedSession({
      database,
      projectId: "project_stranger",
      sessionId: "session_stranger",
      workspaceId: "workspace_stranger",
    });
    const self = {
      ...sendParameters("command_self"),
      recipientSessionId: "session_sender",
    };
    expect(() =>
      sendSessionMessage(
        database,
        {
          actorId,
          parameters: self,
          requestDigest: sessionMessageRequestDigest({
            parameters: self,
            senderSessionId: "session_sender",
            workspaceId: "workspace_mailbox",
          }),
          senderSessionId: "session_sender",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    const sendTo = (recipientSessionId: string) => {
      const parameters = {
        ...sendParameters(`command_${recipientSessionId}`),
        recipientSessionId,
      };
      return sendSessionMessage(
        database,
        {
          actorId,
          parameters,
          requestDigest: sessionMessageRequestDigest({
            parameters,
            senderSessionId: "session_sender",
            workspaceId: "workspace_mailbox",
          }),
          senderSessionId: "session_sender",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      );
    };
    const reached = sendTo("session_other");
    expect(reached.delivery).toBe("new");
    expect(reached.message).toMatchObject({
      recipientSessionId: "session_other",
      senderSessionId: "session_sender",
      workspaceId: "workspace_other",
    });
    expect(
      checkSessionInbox(
        database,
        {
          parameters: {},
          sessionId: "session_other",
          workspaceId: "workspace_other",
        },
        recordedAt,
      ).deliveries.map(({ message }) => message.senderSessionId),
    ).toEqual(["session_sender"]);
    expect(() => sendTo("session_stranger")).toThrow(
      expect.objectContaining({ code: "session_message_cross_project" }),
    );
    expect(() => sendTo("session_missing")).toThrow(
      expect.objectContaining({ code: "resource_not_found" }),
    );
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run("session_recipient");
    expect(() => send(database, "command_stopped")).toThrow(
      expect.objectContaining({ code: "storage_conflict" }),
    );
    database
      .prepare("UPDATE sessions SET state = 'running' WHERE session_id = ?")
      .run("session_recipient");
    expect(() =>
      sendSessionMessage(
        database,
        {
          actorId,
          parameters: sendParameters("command_spoof"),
          requestDigest: "0".repeat(64),
          senderSessionId: "session_sender",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toThrow(expect.objectContaining({ code: "storage_conflict" }));
    database.close();
  });

  it("rolls back every check-attempt update when one delivery fails", () => {
    const database = makeDatabase();
    send(database, "command_check_one", "one");
    send(database, "command_check_two", "two");
    database.exec(`CREATE TRIGGER reject_second_delivery_check
      BEFORE UPDATE OF attempt_count ON session_deliveries
      WHEN OLD.delivery_id = (
        SELECT delivery_id FROM session_deliveries
        ORDER BY mailbox_sequence DESC LIMIT 1
      )
      BEGIN
        SELECT RAISE(ABORT, 'check interrupted by test');
      END`);
    expect(() =>
      checkSessionInbox(
        database,
        {
          parameters: { limit: 16 },
          sessionId: "session_recipient",
          workspaceId: "workspace_mailbox",
        },
        recordedAt,
      ),
    ).toThrow(/check interrupted/u);
    expect(
      database
        .prepare(
          "SELECT attempt_count AS attemptCount FROM session_deliveries ORDER BY mailbox_sequence",
        )
        .all(),
    ).toEqual([{ attemptCount: 0 }, { attemptCount: 0 }]);
    database.close();
  });

  it("refuses a message past the unread delivery quota and frees one slot per acknowledgement", () => {
    const database = makeDatabase();
    const [first] = fillMailbox(database, MAX_SESSION_MAILBOX_DELIVERIES, "x");
    expect(() => send(database, "command_over_count", overflow)).toThrow(
      expect.objectContaining({ code: "mailbox_saturated" }),
    );
    expect(messageCount(database)).toEqual({ count: 256 });
    acknowledge(database, first?.deliveryId ?? "", "command_free_count");
    expect(send(database, "command_after_ack", overflow)).toMatchObject({
      sequence: "257",
    });
    expect(() => send(database, "command_over_again", overflow)).toThrow(
      expect.objectContaining({ code: "mailbox_saturated" }),
    );
    expect(messageCount(database)).toEqual({ count: 257 });
    database.close();
  });

  it("accepts more send and acknowledge cycles than the quota holds", () => {
    const database = makeDatabase();
    const cycles = MAX_SESSION_MAILBOX_DELIVERIES + 1;
    Array.from({ length: cycles }, (_, index) => {
      const sent = send(database, `command_cycle_${String(index)}`, {
        at: minutesAfter(index),
        body: "x",
      });
      return acknowledge(
        database,
        sent.deliveryId,
        `command_ack_${String(index)}`,
      );
    });
    expect(messageCount(database)).toEqual({ count: cycles });
    expect(checkRecipient(database).mailbox).toMatchObject({
      contentBytes: "0",
      deliveryCount: "0",
    });
    database.close();
  });

  it("frees a delivery's bytes when it is acknowledged", () => {
    const database = makeDatabase();
    const sent = fillMailbox(database, 255, "b".repeat(4096));
    expect(() =>
      send(database, "command_over_bytes", {
        ...overflow,
        body: "b".repeat(4096),
      }),
    ).toThrow(expect.objectContaining({ code: "mailbox_saturated" }));
    acknowledge(database, sent[0]?.deliveryId ?? "", "command_free_bytes");
    expect(
      send(database, "command_after_bytes", {
        ...overflow,
        body: "b".repeat(4096),
      }),
    ).toMatchObject({ sequence: "256" });
    database.close();
  });

  it("admits mail to a mailbox whose counters kept every delivery ever made", () => {
    const database = makeDatabase();
    database
      .prepare(
        "UPDATE session_mailboxes SET delivery_count = 256, content_bytes = 1048576, head_sequence = 256 WHERE session_id = ?",
      )
      .run("session_recipient");
    expect(send(database, "command_after_upgrade")).toMatchObject({
      sequence: "257",
    });
    expect(checkRecipient(database).mailbox).toMatchObject({
      contentBytes: "12",
      deliveryCount: "1",
    });
    database.close();
  });

  it("trips the Project's messages-per-minute guard for a sender and admits it again a minute later", () => {
    const database = makeDatabase();
    database
      .prepare(
        `INSERT INTO project_session_guards(project_id, max_depth,
           max_live_children, max_messages_per_minute, max_leases_per_session,
           updated_at)
         VALUES ('project_mailbox', 1, 8, 2, 8, ?)`,
      )
      .run(recordedAt);
    database.exec(
      "INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision) VALUES ('project_guard', 'project_mailbox', 1)",
    );
    send(database, "command_rate_one");
    send(database, "command_rate_two", {
      at: "2026-08-21T00:00:30.000Z",
      body: "two",
    });
    expect(() =>
      send(database, "command_rate_three", {
        at: "2026-08-21T00:00:59.000Z",
        body: "three",
      }),
    ).toThrow(
      expect.objectContaining({
        code: "guard_messages_per_minute_exceeded",
        message: expect.stringContaining("messages limit is 2"),
        retryable: true,
      }),
    );
    expect(
      database.prepare("SELECT count(*) AS count FROM session_messages").get(),
    ).toEqual({ count: 2 });
    expect(
      send(database, "command_rate_three", {
        at: "2026-08-21T00:01:00.001Z",
        body: "three",
      }).delivery,
    ).toBe("new");
    database.close();
  });
});
