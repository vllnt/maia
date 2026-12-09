import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  grantTestConnection,
  seedTestConnection,
} from "../../../testing/connection-access.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../testing/database.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  readSession,
  readSessionActivation,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
} from "../../storage/index.js";

import {
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  markTurnRunning,
} from "./lifecycle.js";
import { turnSendRequestDigest } from "./request-digest.js";
import { sendTurn } from "./send.js";

const actorId = "actor_local_user";

describe("turn lifecycle attribution and generation-scoped cost", () => {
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

  const send = (sessionId: string, commandId: string) => {
    const parameters = {
      commandId,
      expectedRevision: readSession(database, sessionId).revision,
      input: { text: `Prompt for ${commandId}`, type: "text" },
      sessionId,
    } as const;
    return sendTurn(
      database,
      { actorId, parameters, requestDigest: turnSendRequestDigest(parameters) },
      "2026-08-10T08:00:04.000Z",
    ).turn;
  };

  const makeReadyVendorSession = (input: {
    readonly connectionId: string;
    readonly model: string;
    readonly suffix: string;
    readonly threadId: string;
  }): string => {
    const createParameters = {
      commandId: `command_vendor_create_${input.suffix}`,
      connectionId: input.connectionId,
      expectedRevision: "0",
      model: input.model,
      workspaceId: "workspace_01",
    } as const;
    const sessionId = createSession(
      database,
      {
        actorId,
        parameters: createParameters,
        requestDigest: sessionCreateRequestDigest(createParameters),
      },
      sessionTestRecordedAt,
    ).session.id;
    const startParameters = {
      commandId: `command_vendor_start_${input.suffix}`,
      expectedRevision: "1",
      sessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        maximumActiveSessions: 64,
        parameters: startParameters,
        requestDigest: sessionStartRequestDigest(startParameters),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      database,
      sessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      database,
      {
        executableVersion: "0.147.0",
        runtimeSessionId: `runtime_session_${input.suffix}`,
        runtimeThreadId: input.threadId,
        sessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    return sessionId;
  };

  it("pins claimed binding and model across later binding switches for completed and failed turns", () => {
    const claudeAccount = seedTestConnection(database, "claude-pin", {
      executor: "claude-code",
    });
    const codexAccount = seedTestConnection(database, "codex-pin", {
      executor: "codex-cli",
    });
    grantTestConnection(database, claudeAccount, {
      id: "project_01",
      kind: "project",
    });
    grantTestConnection(database, codexAccount, {
      id: "project_01",
      kind: "project",
    });
    const sessionId = makeReadyVendorSession({
      connectionId: claudeAccount,
      model: "claude-chosen",
      suffix: "pin",
      threadId: "thread_claude_1",
    });
    const claimed = send(sessionId, "command_pin_complete");
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:10.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_pin_complete", turnId: claimed.id },
      "2026-08-10T08:00:11.000Z",
    );
    // Append a later binding sequence and change executor_model before completion.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES (?, 2, 'codex-cli', ?, 'gpt-5.5', ?)`,
      )
      .run(sessionId, codexAccount, "2026-08-10T08:00:12.000Z");
    database
      .prepare(
        "UPDATE sessions SET executor_model = 'gpt-6-override' WHERE session_id = ?",
      )
      .run(sessionId);
    completeTurn(
      database,
      { responseText: "Done.", turnId: claimed.id },
      "2026-08-10T08:00:13.000Z",
    );
    const failed = send(sessionId, "command_pin_fail");
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:14.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_pin_fail", turnId: failed.id },
      "2026-08-10T08:00:15.000Z",
    );
    failTurn(
      database,
      {
        failure: { code: "model_rejected", message: "Unknown model." },
        reason: "runtime_failed",
        state: "failed",
        turnId: failed.id,
      },
      "2026-08-10T08:00:16.000Z",
    );
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, harness, connection_id AS connectionId, model,
             runtime_thread_id AS threadId
           FROM session_turns WHERE session_id = ? ORDER BY sequence`,
        )
        .all(sessionId),
    ).toEqual([
      {
        connectionId: claudeAccount,
        harness: "claude-code",
        id: claimed.id,
        model: "claude-chosen",
        threadId: "thread_claude_1",
      },
      {
        connectionId: codexAccount,
        harness: "codex-cli",
        id: failed.id,
        model: "gpt-6-override",
        threadId: "thread_claude_1",
      },
    ]);
  });

  it("scopes cost deltas and activation emptiness by native conversation generation across A -> B -> A", () => {
    const accountA = seedTestConnection(database, "claude-cost-a", {
      executor: "claude-code",
    });
    const accountB = seedTestConnection(database, "codex-cost-b", {
      executor: "codex-cli",
    });
    grantTestConnection(database, accountA, {
      id: "project_01",
      kind: "project",
    });
    grantTestConnection(database, accountB, {
      id: "project_01",
      kind: "project",
    });
    const sessionId = makeReadyVendorSession({
      connectionId: accountA,
      model: "claude-sonnet",
      suffix: "cost_gen",
      threadId: "thread_a_1",
    });
    const runCostTurn = (commandId: string, reportedSessionCostUsd: number) => {
      const sent = send(sessionId, commandId);
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:10.000Z");
      markTurnRunning(
        database,
        { runtimeTurnId: `runtime_${commandId}`, turnId: sent.id },
        "2026-08-10T08:00:11.000Z",
      );
      const done = completeTurn(
        database,
        { reportedSessionCostUsd, responseText: "Done.", turnId: sent.id },
        "2026-08-10T08:00:12.000Z",
      );
      return "reportedCostUsd" in done ? done.reportedCostUsd : undefined;
    };

    expect(runCostTurn("command_gen_a1", 0.5)).toBe(0.5);
    expect(readSessionActivation(database, sessionId)).not.toHaveProperty(
      "empty",
    );

    // Switch to account B with a fresh native thread: activation starts empty.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES (?, 2, 'codex-cli', ?, 'gpt-5.5', ?)`,
      )
      .run(sessionId, accountB, "2026-08-10T08:00:20.000Z");
    database
      .prepare(
        `UPDATE session_runtime_activations
         SET runtime_thread_id = 'thread_b_1', runtime_session_id = 'rt_b_1'
         WHERE session_id = ?`,
      )
      .run(sessionId);
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      empty: true,
      executor: { connectionId: accountB, kind: "codex-cli", model: "gpt-5.5" },
    });
    expect(runCostTurn("command_gen_b1", 0.2)).toBe(0.2);

    // Return to account A with a fresh native counter (thread_a_2):
    // 0.80 never subtracts thread_a_1's 0.50.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES (?, 3, 'claude-code', ?, 'claude-sonnet', ?)`,
      )
      .run(sessionId, accountA, "2026-08-10T08:00:30.000Z");
    database
      .prepare(
        `UPDATE session_runtime_activations
         SET runtime_thread_id = 'thread_a_2', runtime_session_id = 'rt_a_2'
         WHERE session_id = ?`,
      )
      .run(sessionId);
    expect(readSessionActivation(database, sessionId)).toMatchObject({
      empty: true,
      executor: {
        connectionId: accountA,
        kind: "claude-code",
        model: "claude-sonnet",
      },
    });
    expect(runCostTurn("command_gen_a2_t1", 0.8)).toBe(0.8);
    expect(readSessionActivation(database, sessionId)).not.toHaveProperty(
      "empty",
    );
    // Second turn on the same fresh thread_a_2 subtracts 0.80 -> 0.25.
    expect(runCostTurn("command_gen_a2_t2", 1.05)).toBeCloseTo(0.25, 6);
  });
});
