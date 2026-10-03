import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import { sendTurn, turnSendRequestDigest } from "../turn/storage/index.js";

import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  startSession,
} from "./activation.js";
import { createSession } from "./create.js";
import { listSessionEvents } from "./events.js";
import {
  sessionCreateRequestDigest,
  sessionRenameRequestDigest,
  sessionStartRequestDigest,
  showSession,
} from "./record/index.js";
import { renameSession } from "./rename.js";

const actorId = "actor_local_user";

const create = (database: DatabaseSync, title?: string): string => {
  const parameters = {
    commandId: `command_create_${title ?? "untitled"}`.replaceAll(" ", "_"),
    expectedRevision: "0",
    workspaceId: "workspace_01",
    ...(title === undefined ? {} : { title }),
  } as const;
  return createSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    },
    sessionTestRecordedAt,
  ).session.id;
};

/** A running Session at revision 3, ready for its first turn. */
const makeRunning = (database: DatabaseSync, sessionId: string): void => {
  const parameters = {
    commandId: `command_start_${sessionId}`,
    expectedRevision: "1",
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      parameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(parameters),
    },
    "2026-08-10T08:00:01.000Z",
  );
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:02.000Z");
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${sessionId}`,
      runtimeThreadId: `runtime_thread_${sessionId}`,
      sessionId,
    },
    "2026-08-10T08:00:03.000Z",
  );
};

const send = (
  database: DatabaseSync,
  sessionId: string,
  turn: { readonly expectedRevision: string; readonly text: string },
) => {
  const parameters = {
    commandId: `command_turn_${turn.expectedRevision}`,
    expectedRevision: turn.expectedRevision,
    input: { text: turn.text, type: "text" },
    sessionId,
  } as const;
  sendTurn(
    database,
    { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
    "2026-08-10T08:00:04.000Z",
  );
};

const rename = (
  database: DatabaseSync,
  parameters: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
    readonly title: string;
  },
) =>
  renameSession(
    database,
    {
      actorId,
      parameters,
      requestDigest: sessionRenameRequestDigest(parameters),
    },
    "2026-08-10T08:00:10.000Z",
  );

const titleOf = (database: DatabaseSync, sessionId: string) =>
  showSession(database, sessionId).session.title;

describe("Session titles", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("keeps the title a Session was created with", () => {
    const sessionId = create(database, "Ship the docs");
    makeRunning(database, sessionId);
    send(database, sessionId, {
      expectedRevision: "3",
      text: "Something else entirely",
    });
    expect(titleOf(database, sessionId)).toBe("Ship the docs");
  });

  it("takes an untitled Session's title from the first line of its first turn only", () => {
    const sessionId = create(database);
    expect(titleOf(database, sessionId)).toBeUndefined();
    makeRunning(database, sessionId);
    send(database, sessionId, {
      expectedRevision: "3",
      text: "\n  Fix   the build\nthen run tests",
    });
    send(database, sessionId, { expectedRevision: "4", text: "A later turn" });
    expect(titleOf(database, sessionId)).toBe("Fix the build");
  });

  it("renames at the current revision with a receipt, an event and a replay", () => {
    const sessionId = create(database);
    const parameters = {
      commandId: "command_rename",
      expectedRevision: "1",
      sessionId,
      title: "Review the diff",
    };
    const renamed = rename(database, parameters);
    expect([
      renamed.delivery,
      renamed.session.title,
      renamed.session.revision,
      renamed.session.state,
      renamed.receipt.method,
      renamed.receipt.commandId,
    ]).toEqual([
      "new",
      "Review the diff",
      "2",
      "idle",
      "session.rename",
      "command_rename",
    ]);
    expect(rename(database, parameters)).toMatchObject({
      delivery: "duplicate",
      session: { revision: "2", title: "Review the diff" },
    });
    expect(titleOf(database, sessionId)).toBe("Review the diff");
    const events = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 8,
      sessionId,
    });
    expect(events.items.map((event) => event.eventType)).toEqual([
      "session.created",
      "session.renamed",
    ]);
    expect(events.items[1]?.payload).toEqual({ title: "Review the diff" });
  });

  it("refuses a stale revision and a reused command ID with another title", () => {
    const sessionId = create(database);
    rename(database, {
      commandId: "command_rename_1",
      expectedRevision: "1",
      sessionId,
      title: "First",
    });
    expect(() =>
      rename(database, {
        commandId: "command_rename_2",
        expectedRevision: "1",
        sessionId,
        title: "Second",
      }),
    ).toThrow(/revision changed before the rename: it is now 2/u);
    expect(() =>
      rename(database, {
        commandId: "command_rename_1",
        expectedRevision: "1",
        sessionId,
        title: "Other",
      }),
    ).toThrow();
    expect(titleOf(database, sessionId)).toBe("First");
  });

  it("refuses to rename a Session that does not exist", () => {
    expect(() =>
      rename(database, {
        commandId: "command_rename_missing",
        expectedRevision: "1",
        sessionId: "session_missing",
        title: "Nothing",
      }),
    ).toThrow(/session was not found/u);
  });

  it("renames a stopped Session too: a title is metadata", () => {
    const sessionId = create(database);
    database
      .prepare("UPDATE sessions SET state = 'stopped' WHERE session_id = ?")
      .run(sessionId);
    expect(
      rename(database, {
        commandId: "command_rename_stopped",
        expectedRevision: "1",
        sessionId,
        title: "Kept",
      }).session,
    ).toMatchObject({ state: "stopped", title: "Kept" });
  });

  it("does not let a default title replace a rename", () => {
    const sessionId = create(database);
    rename(database, {
      commandId: "command_rename_first",
      expectedRevision: "1",
      sessionId,
      title: "Chosen",
    });
    makeRunningAt(database, sessionId, "2");
    send(database, sessionId, {
      expectedRevision: "4",
      text: "First turn text",
    });
    expect(titleOf(database, sessionId)).toBe("Chosen");
  });
});

/** Starts a Session whose revision a rename already advanced. */
const makeRunningAt = (
  database: DatabaseSync,
  sessionId: string,
  revision: string,
): void => {
  const parameters = {
    commandId: `command_start_at_${sessionId}`,
    expectedRevision: revision,
    sessionId,
  } as const;
  startSession(
    database,
    {
      actorId,
      parameters,
      provider: {
        model: "openai-codex/gpt-5.5",
        poolId: "pool_default",
        providerId: "openai-codex",
      },
      requestDigest: sessionStartRequestDigest(parameters),
    },
    "2026-08-10T08:00:11.000Z",
  );
  claimQueuedSessionActivation(database, sessionId, "2026-08-10T08:00:12.000Z");
  completeSessionActivation(
    database,
    {
      executableVersion: "0.147.0",
      runtimeSessionId: `runtime_session_${sessionId}`,
      runtimeThreadId: `runtime_thread_${sessionId}`,
      sessionId,
    },
    "2026-08-10T08:00:13.000Z",
  );
};
