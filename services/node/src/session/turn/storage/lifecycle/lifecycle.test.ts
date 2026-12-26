import type { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inImmediateTransaction } from "../../../../storage/transaction/index.js";
import {
  grantTestConnection,
  seedTestConnection,
} from "../../../../testing/access/index.js";
import {
  makeSessionTestDatabase,
  seedSessionTestPrimaryCheckout,
  sessionTestRecordedAt,
} from "../../../../testing/database/index.js";
import {
  claimQueuedSessionActivation,
  completeSessionActivation,
  createSession,
  listSessionEvents,
  readSession,
  readSessionActivation,
  resumeSession,
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
  startSession,
  stopSession,
} from "../../../storage/index.js";
import { sessionLifecycleRequestDigest } from "../../../storage/record/index.js";
import { sendTurn } from "../queue/index.js";
import { readTurnRow } from "../record/index.js";
import { turnSendRequestDigest } from "../record/index.js";

import { completeSteeredTurnInOpenTransaction } from "./interrupt.js";
import {
  claimNextQueuedTurn,
  completeTurn,
  failTurn,
  markTurnRunning,
} from "./lifecycle.js";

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

  it("keeps the store's error when SQLite already ended a turn send's command commit", () => {
    const account = seedTestConnection(database, "claude-send-rollback", {
      executor: "claude-code",
    });
    grantTestConnection(database, account, {
      id: "project_01",
      kind: "project",
    });
    const sessionId = makeReadyVendorSession({
      connectionId: account,
      model: "claude-chosen",
      suffix: "send_rollback",
      threadId: "thread_send_rollback",
    });
    database.exec(`CREATE TRIGGER send_fails BEFORE INSERT ON domain_events
      BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`);
    let failure: unknown;
    try {
      send(sessionId, "command_send_rollback");
    } catch (error) {
      failure = error;
    }
    database.exec("DROP TRIGGER send_fails");

    expect(String(failure)).toMatch(/database or disk is full/u);
    expect(database.isTransaction).toBe(false);
    expect(database.isOpen).toBe(true);
  });

  it.each([
    { name: "its own transaction", wrap: <T>(body: () => T): T => body() },
    {
      name: "a savepoint of the caller's transaction",
      wrap: <T>(body: () => T): T => inImmediateTransaction(database, body),
    },
  ])(
    "keeps the store's error when SQLite already ended a turn start's event write in $name",
    ({ wrap }) => {
      const account = seedTestConnection(database, "claude-rollback", {
        executor: "claude-code",
      });
      grantTestConnection(database, account, {
        id: "project_01",
        kind: "project",
      });
      const sessionId = makeReadyVendorSession({
        connectionId: account,
        model: "claude-chosen",
        suffix: "rollback",
        threadId: "thread_rollback",
      });
      const claimed = send(sessionId, "command_rollback");
      claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:10.000Z");
      // A failure SQLite answers by rolling the whole transaction back, as on a full disk.
      database.exec(`CREATE TRIGGER start_fails BEFORE INSERT ON domain_events
        WHEN NEW.event_type = 'turn.started'
        BEGIN SELECT RAISE(ROLLBACK, 'database or disk is full'); END`);
      let failure: unknown;
      try {
        wrap(() =>
          markTurnRunning(
            database,
            { runtimeTurnId: "runtime_rollback", turnId: claimed.id },
            "2026-08-10T08:00:11.000Z",
          ),
        );
      } catch (error) {
        failure = error;
      }
      database.exec("DROP TRIGGER start_fails");

      expect(String(failure)).toMatch(/database or disk is full/u);
      expect(database.isTransaction).toBe(false);
      expect(database.isOpen).toBe(true);
    },
  );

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

  it("returns the claimed settings snapshot, preserves requested model vs reported model, and fills unpinned completion attribution", () => {
    const claudeAccount = seedTestConnection(database, "claude-snap", {
      executor: "claude-code",
    });
    grantTestConnection(database, claudeAccount, {
      id: "project_01",
      kind: "project",
    });
    const sessionId = makeReadyVendorSession({
      connectionId: claudeAccount,
      model: "claude-alias",
      suffix: "snap",
      threadId: "thread_snap_1",
    });
    const sent = send(sessionId, "command_snap_1");
    const claimed = claimNextQueuedTurn(
      database,
      sessionId,
      "2026-08-10T08:00:10.000Z",
    );
    expect(claimed?.settings).toEqual({ model: "claude-alias" });
    // An intervening live edit cannot alter the already-claimed snapshot or row.
    database
      .prepare(
        "UPDATE sessions SET executor_model = 'claude-other' WHERE session_id = ?",
      )
      .run(sessionId);
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_snap_1", turnId: sent.id },
      "2026-08-10T08:00:11.000Z",
    );
    const completed = completeTurn(
      database,
      {
        model: "claude-sonnet-4-5-202608",
        responseText: "Done.",
        turnId: sent.id,
      },
      "2026-08-10T08:00:12.000Z",
    );
    expect(completed).toMatchObject({
      harness: "claude-code",
      model: "claude-sonnet-4-5-202608",
    });
    expect(
      database
        .prepare(
          `SELECT harness, connection_id AS connectionId, model,
             requested_model AS requestedModel
           FROM session_turns WHERE turn_id = ?`,
        )
        .get(sent.id),
    ).toEqual({
      connectionId: claudeAccount,
      harness: "claude-code",
      model: "claude-sonnet-4-5-202608",
      requestedModel: "claude-alias",
    });

    // Unpinned running vendor row (with runtime_thread_id set, attribution NULL) fills from live binding on completion.
    const unpinned = send(sessionId, "command_snap_unpinned");
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:13.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_snap_2", turnId: unpinned.id },
      "2026-08-10T08:00:14.000Z",
    );
    database
      .prepare(
        `UPDATE session_turns
         SET harness = NULL, connection_id = NULL, model = NULL, requested_model = NULL
         WHERE turn_id = ?`,
      )
      .run(unpinned.id);
    completeTurn(
      database,
      { responseText: "Done.", turnId: unpinned.id },
      "2026-08-10T08:00:15.000Z",
    );
    expect(
      database
        .prepare(
          `SELECT harness, connection_id AS connectionId, model,
             requested_model AS requestedModel
           FROM session_turns WHERE turn_id = ?`,
        )
        .get(unpinned.id),
    ).toEqual({
      connectionId: claudeAccount,
      harness: "claude-code",
      model: "claude-other",
      requestedModel: "claude-other",
    });
  });

  it("copies running turn attribution onto steered turns and scopes Pi emptiness by activation command", () => {
    const accountA = seedTestConnection(database, "codex-steer-a", {
      executor: "codex-cli",
    });
    const accountB = seedTestConnection(database, "claude-steer-b", {
      executor: "claude-code",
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
      model: "gpt-5.5",
      suffix: "steer",
      threadId: "thread_steer_a",
    });
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES (?, 2, 'claude-code', ?, 'claude-sonnet', ?)`,
      )
      .run(sessionId, accountB, "2026-08-10T08:00:05.000Z");

    const running = send(sessionId, "command_steer_running");
    const queued = send(sessionId, "command_steer_queued");
    claimNextQueuedTurn(database, sessionId, "2026-08-10T08:00:10.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_steer_1", turnId: running.id },
      "2026-08-10T08:00:11.000Z",
    );
    completeSteeredTurnInOpenTransaction(database, {
      recordedAt: "2026-08-10T08:00:12.000Z",
      row: readTurnRow(database, queued.id),
      steerInto: running.id,
    });
    expect(
      listSessionEvents(database, {
        afterSessionCursor: "0",
        limit: 32,
        sessionId,
      }).items.at(-1),
    ).toMatchObject({
      eventType: "turn.steered",
      payload: { sourceTurnId: running.id, turnId: queued.id },
    });
    expect(
      database
        .prepare(
          `SELECT harness, connection_id AS connectionId, model,
             requested_model AS requestedModel,
             runtime_thread_id AS threadId,
             activation_command_id AS activationCommandId
           FROM session_turns WHERE turn_id = ?`,
        )
        .get(queued.id),
    ).toEqual({
      activationCommandId: "command_vendor_start_steer",
      connectionId: accountB,
      harness: "claude-code",
      model: "claude-sonnet",
      requestedModel: "claude-sonnet",
      threadId: "thread_steer_a",
    });

    // Managed Pi: same-generation resume stays nonempty, while a new Pi activation reusing runtime_thread_id = sessionId starts empty.
    const createPi = {
      commandId: "command_pi_create",
      expectedRevision: "0",
      workspaceId: "workspace_01",
    } as const;
    const piSessionId = createSession(
      database,
      {
        actorId,
        parameters: createPi,
        requestDigest: sessionCreateRequestDigest(createPi),
      },
      sessionTestRecordedAt,
    ).session.id;
    const startPi = {
      commandId: "command_pi_start_1",
      expectedRevision: "1",
      sessionId: piSessionId,
    } as const;
    startSession(
      database,
      {
        actorId,
        maximumActiveSessions: 64,
        parameters: startPi,
        provider: {
          model: "openai-codex/gpt-5.5",
          poolId: "pool_default",
          providerId: "openai-codex",
        },
        requestDigest: sessionStartRequestDigest(startPi),
      },
      "2026-08-10T08:00:01.000Z",
    );
    claimQueuedSessionActivation(
      database,
      piSessionId,
      "2026-08-10T08:00:02.000Z",
    );
    completeSessionActivation(
      database,
      {
        executableVersion: "managed-pi-worker/1",
        runtimeSessionId: piSessionId,
        runtimeThreadId: piSessionId,
        sessionId: piSessionId,
      },
      "2026-08-10T08:00:03.000Z",
    );
    const piTurn = send(piSessionId, "command_pi_turn_1");
    claimNextQueuedTurn(database, piSessionId, "2026-08-10T08:00:04.000Z");
    markTurnRunning(
      database,
      { runtimeTurnId: "runtime_pi_1", turnId: piTurn.id },
      "2026-08-10T08:00:05.000Z",
    );
    completeTurn(
      database,
      { responseText: "Pi done.", turnId: piTurn.id },
      "2026-08-10T08:00:06.000Z",
    );
    // Same-generation stop + resume keeps command_pi_start_1 -> not empty.
    const stopParameters = {
      commandId: "command_pi_stop_1",
      expectedRevision: readSession(database, piSessionId).revision,
      sessionId: piSessionId,
    } as const;
    stopSession(
      database,
      {
        actorId,
        parameters: stopParameters,
        requestDigest: sessionLifecycleRequestDigest(
          "session.stop",
          stopParameters,
        ),
      },
      "2026-08-10T08:00:07.000Z",
    );
    const resumeParameters = {
      commandId: "command_pi_resume_1",
      expectedRevision: readSession(database, piSessionId).revision,
      sessionId: piSessionId,
    } as const;
    resumeSession(
      database,
      {
        actorId,
        maximumActiveSessions: 64,
        parameters: resumeParameters,
        requestDigest: sessionLifecycleRequestDigest(
          "session.resume",
          resumeParameters,
        ),
      },
      "2026-08-10T08:00:08.000Z",
    );
    expect(readSessionActivation(database, piSessionId)).not.toHaveProperty(
      "empty",
    );

    // Replacing the activation (as Pi -> vendor -> Pi does) reuses runtime_thread_id = sessionId with a new command_id -> empty!
    database
      .prepare(
        `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
           result_json, event_cursor, created_at, actor_id, target_type, target_id)
         VALUES ('command_pi_start_2', 'receipt_pi_2', 'session.switch.confirm',
           'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
      )
      .run("2026-08-10T08:00:09.000Z", piSessionId);
    database
      .prepare("DELETE FROM session_runtime_activations WHERE session_id = ?")
      .run(piSessionId);
    database
      .prepare(
        `INSERT INTO session_runtime_activations(session_id, command_id, runtime,
           profile, status, working_directory, runtime_thread_id, runtime_session_id,
           executable_version, provider_pool_id, provider_id, model, created_at, updated_at)
         VALUES (?, 'command_pi_start_2', 'pi', 'pi-rpc', 'ready', '/workspace/project',
           ?, ?, 'managed-pi-worker/1', 'pool_default', 'openai-codex',
           'openai-codex/gpt-5.5', ?, ?)`,
      )
      .run(
        piSessionId,
        piSessionId,
        piSessionId,
        "2026-08-10T08:00:09.000Z",
        "2026-08-10T08:00:09.000Z",
      );
    expect(readSessionActivation(database, piSessionId)).toMatchObject({
      empty: true,
    });
  });
});
