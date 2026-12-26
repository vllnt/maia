import type { DatabaseSync } from "node:sqlite";

import type { SessionSettingsSetParameters } from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import { sendTurn, turnSendRequestDigest } from "../../turn/storage/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  startSession,
} from "../activation/index.js";
import { createSession } from "../create/index.js";
import { listSessionEvents } from "../events/index.js";
import { readSessionDefaults } from "../executor/index.js";
import {
  listSessions,
  readSession,
  sessionCreateRequestDigest,
  sessionPinRequestDigest,
  sessionRenameRequestDigest,
  sessionSettingsSetRequestDigest,
  sessionStartRequestDigest,
  showSession,
} from "../record/index.js";

import { pinSession, renameSession, setSessionSettings } from "./rename.js";

/** The wire value that restores the model default. */
const defaultEffort: null = JSON.parse("null");

const actorId = "actor_local_user";
const pinnedAt = "2026-08-10T08:00:10.000Z";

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
    ).toThrow(/Session was not found/u);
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

const pin = (
  database: DatabaseSync,
  parameters: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly pinned: boolean;
    readonly sessionId: string;
  },
  at = pinnedAt,
) =>
  pinSession(
    database,
    { actorId, parameters, requestDigest: sessionPinRequestDigest(parameters) },
    at,
  );

describe("Session pins", () => {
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

  it("pins at the current revision with a receipt, an event and a replay", () => {
    const sessionId = create(database);
    expect(showSession(database, sessionId).session.pinnedAt).toBeUndefined();
    const parameters = {
      commandId: "command_pin",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    };
    const pinned = pin(database, parameters);
    expect([
      pinned.delivery,
      pinned.session.pinnedAt,
      pinned.session.revision,
      pinned.receipt.method,
    ]).toEqual(["new", pinnedAt, "2", "session.pin"]);
    expect(pin(database, parameters)).toMatchObject({
      delivery: "duplicate",
      session: { pinnedAt, revision: "2" },
    });
    expect(showSession(database, sessionId).session.pinnedAt).toBe(pinnedAt);
    const events = listSessionEvents(database, {
      afterSessionCursor: "0",
      limit: 8,
      sessionId,
    });
    expect(events.items.map((event) => event.eventType)).toEqual([
      "session.created",
      "session.pinned",
    ]);
    expect(events.items[1]?.payload).toEqual({ pinned: true });
  });

  it("keeps the first pin time on a second pin and clears it on unpin", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin_1",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    const again = pin(
      database,
      {
        commandId: "command_pin_2",
        expectedRevision: "2",
        pinned: true,
        sessionId,
      },
      "2026-08-10T09:00:00.000Z",
    );
    expect(again.session.pinnedAt).toBe(pinnedAt);
    const unpinned = pin(database, {
      commandId: "command_unpin",
      expectedRevision: "3",
      pinned: false,
      sessionId,
    });
    expect(unpinned.session.pinnedAt).toBeUndefined();
    expect(showSession(database, sessionId).session.pinnedAt).toBeUndefined();
  });

  it("refuses a stale revision and a missing Session", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin_1",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    expect(() =>
      pin(database, {
        commandId: "command_pin_stale",
        expectedRevision: "1",
        pinned: false,
        sessionId,
      }),
    ).toThrow(/revision changed before the pin: it is now 2/u);
    expect(() =>
      pin(database, {
        commandId: "command_pin_missing",
        expectedRevision: "1",
        pinned: true,
        sessionId: "session_missing",
      }),
    ).toThrow(/Session was not found/u);
  });

  it("lists the pin and the archive time on every read of the Session", () => {
    const sessionId = create(database);
    pin(database, {
      commandId: "command_pin",
      expectedRevision: "1",
      pinned: true,
      sessionId,
    });
    database
      .prepare("UPDATE sessions SET archived_at = ? WHERE session_id = ?")
      .run("2026-08-10T10:00:00.000Z", sessionId);
    const listed = listSessions(database, {});
    expect(listed.items.find(({ id }) => id === sessionId)).toMatchObject({
      archivedAt: "2026-08-10T10:00:00.000Z",
      pinnedAt,
    });
  });
});

describe("Session model and effort", () => {
  let database: DatabaseSync;

  /** A Session on a vendor account of this kind, created with a model and an effort. */
  const executorSession = (kind: "claude-code" | "codex-cli"): string => {
    const connectionId = seedTestConnection(database, `${kind}-work`, {
      executor: kind,
    });
    grantTestConnection(database, connectionId, {
      id: "project_01",
      kind: "project",
    });
    const parameters = {
      commandId: `command_create_${kind}`,
      connectionId,
      effort: "medium",
      expectedRevision: "0",
      model: "model-a",
      workspaceId: "workspace_01",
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

  const set = (parameters: SessionSettingsSetParameters) =>
    setSessionSettings(
      database,
      {
        actorId,
        parameters,
        requestDigest: sessionSettingsSetRequestDigest(parameters),
      },
      "2026-08-10T08:00:10.000Z",
    );

  const refusal = (parameters: SessionSettingsSetParameters) => {
    try {
      set(parameters);
    } catch (error) {
      if (error instanceof NodeRuntimeError) return error.code;
      throw error;
    }
    return;
  };

  const bindingOf = (sessionId: string) =>
    database
      .prepare(
        "SELECT model, effort FROM session_executor_bindings WHERE session_id = ?",
      )
      .get(sessionId);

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

  it("sets the model and effort at the current revision with a receipt, an event and a replay", () => {
    const sessionId = executorSession("codex-cli");
    const parameters = {
      commandId: "command_settings",
      effort: "high",
      expectedRevision: "1",
      model: "model-b",
      sessionId,
    } as const;
    const result = set(parameters);
    expect(result).toMatchObject({
      delivery: "new",
      method: "session.settings.set",
      receipt: { method: "session.settings.set" },
      session: {
        executor: { effort: "high", kind: "codex-cli", model: "model-b" },
        revision: "2",
      },
    });
    expect(showSession(database, sessionId).session.executor).toMatchObject({
      effort: "high",
      model: "model-b",
    });
    expect(set(parameters)).toMatchObject({
      delivery: "duplicate",
      session: { revision: "2" },
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 8,
        sessionId,
      }).items.map(({ eventType, payload }) => ({ eventType, payload })),
    ).toContainEqual({
      eventType: "session.settings.changed",
      payload: { effort: "high", model: "model-b" },
    });
    // The binding keeps the Session's launch values.
    expect(bindingOf(sessionId)).toEqual({
      effort: "medium",
      model: "model-a",
    });
    // The next new Session in the Project starts from the effort in use.
    expect(
      readSessionDefaults(database, {
        actorId,
        parameters: { workspaceId: "workspace_01" },
      }).executor?.effort,
    ).toBe("high");
  });

  it("changes the effort alone or the model alone and keeps the other", () => {
    const sessionId = executorSession("claude-code");
    set({
      commandId: "command_effort",
      effort: "xhigh",
      expectedRevision: "1",
      sessionId,
    });
    expect(showSession(database, sessionId).session.executor).toMatchObject({
      effort: "xhigh",
      model: "model-a",
    });
    set({
      commandId: "command_model",
      expectedRevision: "2",
      model: "model-c",
      sessionId,
    });
    expect(showSession(database, sessionId).session.executor).toMatchObject({
      effort: "xhigh",
      model: "model-c",
    });
  });

  it("clears an explicit effort atomically with the model, without restoring the launch effort", () => {
    const sessionId = executorSession("codex-cli");
    const parameters = {
      commandId: "command_default",
      effort: defaultEffort,
      expectedRevision: "1",
      model: "plain",
      sessionId,
    } as const;
    expect(set(parameters).session.executor).toEqual({
      connectionId: expect.any(String),
      kind: "codex-cli",
      model: "plain",
    });
    expect(
      showSession(database, sessionId).session.executor,
    ).not.toHaveProperty("effort");
    expect(readSession(database, sessionId).useDefaultEffort).toBe(true);
    expect(set(parameters).delivery).toBe("duplicate");
    const { effort: _effort, ...withoutEffort } = parameters;
    expect(refusal(withoutEffort)).toBe("storage_conflict");
    expect(bindingOf(sessionId)?.effort).toBe("medium");
    expect(
      readSessionDefaults(database, {
        actorId,
        parameters: { workspaceId: "workspace_01" },
      }).executor,
    ).not.toHaveProperty("effort");
    set({
      commandId: "command_after_default",
      expectedRevision: "2",
      model: "plain-next",
      sessionId,
    });
    expect(
      showSession(database, sessionId).session.executor,
    ).not.toHaveProperty("effort");
    expect(readSession(database, sessionId).useDefaultEffort).toBe(true);
    set({
      commandId: "command_explicit_again",
      effort: "low",
      expectedRevision: "3",
      sessionId,
    });
    expect(readSession(database, sessionId).useDefaultEffort).toBeUndefined();
  });

  it("refuses a level the executor lacks, a stale revision, a reused command ID and a Session with no vendor executor", () => {
    const claude = executorSession("claude-code");
    expect(
      refusal({
        commandId: "command_ultra",
        effort: "ultra",
        expectedRevision: "1",
        sessionId: claude,
      }),
    ).toBe("configuration_invalid");
    expect(
      refusal({
        commandId: "command_stale",
        effort: "low",
        expectedRevision: "0",
        sessionId: claude,
      }),
    ).toBe("storage_conflict");
    set({
      commandId: "command_low",
      effort: "low",
      expectedRevision: "1",
      sessionId: claude,
    });
    expect(
      refusal({
        commandId: "command_low",
        effort: "high",
        expectedRevision: "2",
        sessionId: claude,
      }),
    ).toBe("storage_conflict");
    const plain = create(database, "plain");
    expect(
      refusal({
        commandId: "command_plain",
        effort: "low",
        expectedRevision: "1",
        sessionId: plain,
      }),
    ).toBe("command_not_implemented");
    expect(showSession(database, plain).session.revision).toBe("1");
  });
});
