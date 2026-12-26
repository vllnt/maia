import type { DatabaseSync } from "node:sqlite";

import {
  SESSION_DEFAULT_STALE_ERROR_CODE,
  type SessionCreateParameters,
  type SessionDefaultsShowParameters,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../testing/database/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  readSession,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
} from "../index.js";
import { listHoldFenceSessions } from "../record/index.js";

import { readSessionDefaults } from "./binding.js";
import { liveExecutorSessions } from "./capacity.js";
import { selectExecutorConnection } from "./selection.js";

const person = "actor_local_user";

const refusalCode = (read: () => unknown): string | undefined => {
  try {
    read();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error.code;
    throw error;
  }
  return undefined;
};

describe("session defaults", () => {
  let database: DatabaseSync;
  let commands = 0;

  const account = (name: string): string => {
    const connectionId = seedTestConnection(database, name);
    grantTestConnection(database, connectionId, {
      id: "project_01",
      kind: "project",
    });
    return connectionId;
  };

  const create = (
    selection: Omit<
      SessionCreateParameters,
      "commandId" | "expectedRevision" | "workspaceId"
    >,
    actorId = person,
  ) => {
    commands += 1;
    const parameters = {
      ...selection,
      commandId: `command_defaults_${String(commands)}`,
      expectedRevision: "0",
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
    );
  };

  const read = (parameters: SessionDefaultsShowParameters, actorId = person) =>
    readSessionDefaults(database, { actorId, parameters });

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedSessionTestWorkspace(database, {
      projectId: "project_02",
      revision: 1n,
      workspaceId: "workspace_02",
    });
  });

  afterEach(() => {
    database.close();
  });

  it("answers the Project of a Workspace or a Project, and refuses one it does not hold", () => {
    expect(read({ workspaceId: "workspace_01" })).toEqual({
      method: "session.defaults.show",
      projectId: "project_01",
    });
    expect(read({ projectId: "project_02" })).toEqual({
      method: "session.defaults.show",
      projectId: "project_02",
    });
    expect(refusalCode(() => read({ projectId: "project_missing" }))).toBe(
      "resource_not_found",
    );
    expect(refusalCode(() => read({ workspaceId: "workspace_missing" }))).toBe(
      "resource_not_found",
    );
  });

  it("keeps the last-used harness, account and effort per Project and person", () => {
    const work = account("codex-work");
    expect(read({ workspaceId: "workspace_01" }).executor).toBeUndefined();
    create({ connectionId: work, effort: "high" });
    expect(read({ workspaceId: "workspace_01" }).executor).toEqual({
      connectionId: work,
      effort: "high",
      kind: "codex-cli",
    });
    create({ effort: "low", executor: "codex-cli" });
    expect(read({ projectId: "project_01" }).executor).toEqual({
      connectionId: work,
      effort: "low",
      kind: "codex-cli",
    });
    create({});
    expect(read({ projectId: "project_01" }).executor?.effort).toBe("low");
    create({ connectionId: work, effort: "xhigh" }, "actor_other");
    expect(read({ projectId: "project_01" }).executor?.effort).toBe("low");
    expect(
      read({ projectId: "project_01" }, "actor_other").executor?.effort,
    ).toBe("xhigh");
    expect(read({ projectId: "project_02" }).executor).toBeUndefined();
  });

  it("names a default whose account no longer takes Sessions, never another account", () => {
    const work = account("codex-work");
    account("codex-spare");
    create({ connectionId: work });
    database
      .prepare(
        "UPDATE connections SET state = 'disabled', revision = revision + 1 WHERE connection_id = ?",
      )
      .run(work);
    expect(refusalCode(() => read({ workspaceId: "workspace_01" }))).toBe(
      SESSION_DEFAULT_STALE_ERROR_CODE,
    );
    expect(() => read({ workspaceId: "workspace_01" })).toThrow(work);
  });

  it("projects only the current binding across live reads when sequences append or runtime switches to Pi", () => {
    seedSessionTestPrimaryCheckout(database, {
      path: "/workspace/project",
      workspaceId: "workspace_01",
    });
    const first = account("codex-first");
    const second = seedTestConnection(database, "claude-second", {
      executor: "claude-code",
    });
    grantTestConnection(database, second, {
      id: "project_01",
      kind: "project",
    });
    const created = create({ connectionId: first, effort: "high" });
    const sessionId = created.session.id;

    // Pending idle Session reserves first's slot until sequence 2 moves it to second.
    const startParameters = {
      commandId: "command_multi_start",
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId: person,
        maximumActiveSessions: 8,
        parameters: startParameters,
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      sessionTestRecordedAt,
    );
    claimQueuedSessionActivation(database, sessionId, sessionTestRecordedAt);
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: "rt_session_1",
        runtimeThreadId: "rt_thread_1",
        sessionId,
      },
      sessionTestRecordedAt,
    );
    expect(liveExecutorSessions(database, first)).toBe(1);
    expect(liveExecutorSessions(database, second)).toBe(0);

    // Append sequence 2 on second account: every live read moves atomically to second.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, effort, created_at)
         VALUES (?, 2, 'claude-code', ?, 'claude-sonnet', 'medium', ?)`,
      )
      .run(sessionId, second, "2026-08-10T08:05:00.000Z");

    expect(readSession(database, sessionId).executor).toEqual({
      connectionId: second,
      effort: "medium",
      kind: "claude-code",
      model: "claude-sonnet",
    });
    expect(read({ projectId: "project_01" }).executor).toEqual({
      connectionId: second,
      effort: "medium",
      kind: "claude-code",
      model: "claude-sonnet",
    });
    expect(liveExecutorSessions(database, first)).toBe(0);
    expect(liveExecutorSessions(database, second)).toBe(1);
    expect(
      selectExecutorConnection(database, {
        kind: "codex-cli",
        projectId: "project_01",
        recordedAt: sessionTestRecordedAt,
      }).connectionId,
    ).toBe(first);
    expect(
      listHoldFenceSessions(database, [{ id: first, kind: "connection" }], 10),
    ).toEqual([]);
    expect(
      listHoldFenceSessions(database, [{ id: second, kind: "connection" }], 10),
    ).toEqual([
      {
        connectionId: second,
        projectId: "project_01",
        sessionId,
        state: "running",
      },
    ]);

    // Switching the Session row to Pi hides historical vendor bindings from live reads.
    database.exec(
      `DELETE FROM session_runtime_activations WHERE session_id = '${sessionId}'`,
    );
    database.exec(
      `UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = '${sessionId}'`,
    );
    expect(readSession(database, sessionId).executor).toBeUndefined();
    expect(read({ projectId: "project_01" }).executor).toBeUndefined();
    expect(liveExecutorSessions(database, second)).toBe(0);
  });
});
