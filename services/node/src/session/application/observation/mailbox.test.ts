import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { SESSION_ROLE_DENIED_ERROR_CODE } from "@maiaos/protocol";
import { Effect, Semaphore } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  makeMigratedTestDatabase,
  seedSessionTestProject,
} from "../../../testing/database/index.js";
import {
  createSessionMailbox,
  makeSessionMailboxDatabaseOperations,
} from "../../storage/mailbox/index.js";

import { executeSessionMailboxRequest } from "./mailbox.js";

const recordedAt = "2026-08-21T00:00:00.000Z";
const workspaceId = "workspace_mailbox";

const seedSession = (database: DatabaseSync, sessionId: string): void => {
  seedSessionTestProject(database, "project_mailbox", { recordedAt });
  database.exec(`
    INSERT OR IGNORE INTO workspaces(
      workspace_id, project_id, name, kind, state, revision, created_at, updated_at
    ) VALUES (
      '${workspaceId}', 'project_mailbox', '${workspaceId}', 'local-main', 'ready', 1,
      '${recordedAt}', '${recordedAt}'
    );
    INSERT INTO sessions(
      session_id, workspace_id, workspace_revision, runtime, profile, state,
      revision, created_at, updated_at
    ) VALUES (
      '${sessionId}', '${workspaceId}', 1, 'pi', 'pi-rpc', 'running', 1,
      '${recordedAt}', '${recordedAt}'
    );
  `);
  createSessionMailbox(database, { recordedAt, sessionId, workspaceId });
};

const mailbox = () => {
  const database = makeMigratedTestDatabase(recordedAt);
  seedSession(database, "session_sender");
  seedSession(database, "session_recipient");
  return makeSessionMailboxDatabaseOperations(
    database,
    Semaphore.makeUnsafe(1),
  );
};

const owner = {
  actorId: "actor_session_sender",
  sessionId: "session_sender",
  workspaceId,
};

const send = (commandId: string) =>
  ({
    method: "session.message.send",
    parameters: {
      body: "Reply PONG to me.",
      commandId,
      recipientSessionId: "session_recipient",
      subject: "ping",
    },
  }) as const;

describe("a Session message wakes its recipient (B4)", () => {
  it.effect("notifies once per new message and never for a replay", () =>
    Effect.gen(function* () {
      const notified: (readonly [string, string])[] = [];
      const services = {
        mailbox: mailbox(),
        notify: (recipient: string, messageId: string) =>
          Effect.sync(() => {
            notified.push([recipient, messageId]);
          }),
      };
      const first = yield* executeSessionMailboxRequest(
        services,
        owner,
        send("command_ping"),
      );
      yield* executeSessionMailboxRequest(
        services,
        owner,
        send("command_ping"),
      );
      expect(first).toMatchObject({ delivery: "new" });
      const messageId =
        first.method === "session.message.send" ? first.message.id : "";
      expect(notified).toEqual([["session_recipient", messageId]]);
    }),
  );

  it.effect("delivers the message when the recipient refuses the wake", () =>
    Effect.gen(function* () {
      const services = {
        mailbox: mailbox(),
        notify: () =>
          Effect.fail(
            makeNodeRuntimeError(
              SESSION_ROLE_DENIED_ERROR_CODE,
              "A host-authority Session takes no prompt from this actor.",
            ),
          ),
      };
      const sent = yield* executeSessionMailboxRequest(
        services,
        owner,
        send("command_refused_wake"),
      );
      expect(sent).toMatchObject({ delivery: "new" });
    }),
  );
});
