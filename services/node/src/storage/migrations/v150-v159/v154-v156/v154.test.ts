import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

import { seedSessionTestWorkspace } from "../../../../testing/database/index.js";
import {
  applyMigrations,
  configureDatabase,
  migrationInternals,
  readPragmaNumber,
  storageCompatibilityOf,
} from "../../../schema/index.js";

/** This migration's number; the schema it upgrades is one below. */
const VERSION = 154;
const now = "2026-12-09T10:00:00.000Z";
const nil = JSON.parse("null") as null;

const openPopulatedV153 = (path = ":memory:"): DatabaseSync => {
  const database = new DatabaseSync(path);
  configureDatabase(database);
  applyMigrations(database, VERSION - 1, now);
  seedSessionTestWorkspace(database, {
    projectId: "project_01",
    revision: 1n,
    workspaceId: "workspace_01",
  });
  const connections: readonly (readonly [string, string])[] = [
    ["connection_codex", "codex-cli"],
    ["connection_claude", "claude-code"],
    ["connection_gateway", "codex-cli"],
  ];
  connections.forEach(([id, executor]) =>
    database
      .prepare(
        `INSERT INTO connections(connection_id, name, executor, config_root_kind,
           config_root_path, state, max_concurrent_sessions, revision, created_at, updated_at)
         VALUES (?, ?, ?, 'maia-managed', ?, 'enabled', 2, 1, ?, ?)`,
      )
      .run(id, id.slice(11), executor, `/private/${id}`, now, now),
  );
  database
    .prepare(
      `INSERT INTO connection_gateways(connection_id, base_url, created_at)
       VALUES ('connection_gateway', 'https://gateway.example.com', ?)`,
    )
    .run(now);
  const insertReceipt = (commandId: string, sessionId: string) =>
    database
      .prepare(
        `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
           result_json, event_cursor, created_at, actor_id, target_type, target_id)
         VALUES (?, ?, 'session.start', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
      )
      .run(commandId, `receipt_${commandId}`, now, sessionId);

  // Pi Session with a failed activation carrying v056 failure fields.
  database
    .prepare(
      `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
         profile, state, revision, created_at, updated_at)
       VALUES ('session_pi', 'workspace_01', 1, 'pi', 'pi-rpc', 'failed', 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_pi_start", "session_pi");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, failure_reason, failure_code, failure_message,
         created_at, updated_at)
       VALUES ('session_pi', 'command_pi_start', 'pi', 'pi-rpc', 'failed',
         '/workspace/project', 'activation_failed', 'runtime_failed', 'Pi exited.', ?, ?)`,
    )
    .run(now, now);

  // Vendor Sessions: codex-cli (ready with completed + refused turns), claude-code (stopped), gateway (idle).
  const vendorSessions: readonly (readonly [
    string,
    string,
    string,
    string,
    null | string,
    null | string,
  ])[] = [
    [
      "session_codex",
      "codex-cli",
      "connection_codex",
      "running",
      "gpt-5.5",
      "high",
    ],
    [
      "session_claude",
      "claude-code",
      "connection_claude",
      "stopped",
      "claude-sonnet",
      nil,
    ],
    [
      "session_gateway",
      "claude-code",
      "connection_gateway",
      "idle",
      "anthropic/claude-sonnet-4.5",
      "medium",
    ],
  ];
  vendorSessions.forEach(
    ([id, executor, connectionId, state, model, effort]) => {
      database.exec("BEGIN");
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id,
           model, effort, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(id, executor, connectionId, model, effort, now);
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES (?, 'workspace_01', 1, 'codex', 'codex', ?, 1, ?, ?)`,
        )
        .run(id, state, now, now);
      database.exec("COMMIT");
    },
  );

  insertReceipt("command_codex_start", "session_codex");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, runtime_thread_id, runtime_session_id,
         executable_version, created_at, updated_at)
       VALUES ('session_codex', 'command_codex_start', 'codex', 'codex', 'ready',
         '/workspace/project', 'thread_codex_1', 'rt_session_1', '0.147.0', ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_codex_turn_ok", "session_codex");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
       VALUES ('turn_codex_ok', 'session_codex', 'command_codex_turn_ok', 'completed',
         'Hello', 'rt_turn_1', 'Hi', 1, 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_codex_turn_refused", "session_codex");
  database
    .prepare(
      `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
         runtime_turn_id, failure_reason, failure_code, failure_message,
         revision, session_revision, created_at, updated_at)
       VALUES ('turn_codex_refused', 'session_codex', 'command_codex_turn_refused', 'failed',
         'Retry', 'rt_turn_2', 'runtime_failed', 'model_rejected', 'Unknown model.',
         1, 1, ?, ?)`,
    )
    .run(now, now);
  insertReceipt("command_claude_start", "session_claude");
  database
    .prepare(
      `INSERT INTO session_runtime_activations(session_id, command_id, runtime, profile,
         status, working_directory, created_at, updated_at)
       VALUES ('session_claude', 'command_claude_start', 'codex', 'codex', 'stopped',
         '/workspace/project', ?, ?)`,
    )
    .run(now, now);

  return database;
};

const schemaNames = (
  database: DatabaseSync,
  type: "index" | "trigger" | "view",
  pattern: string,
): readonly unknown[] =>
  database
    .prepare(
      `SELECT name FROM sqlite_master WHERE type = ? AND name LIKE ? ORDER BY name`,
    )
    .all(type, pattern)
    .map((row) => row.name);

describe(`migration ${String(VERSION)} immutable multi-binding storage`, () => {
  it("upgrades populated Pi and vendor rows with foreign keys on and preserves failure fields, indexes and triggers", () => {
    using database = openPopulatedV153();
    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION - 1,
      verdict: "migrates",
    });

    applyMigrations(database, VERSION, now);

    expect(storageCompatibilityOf(database)).toEqual({
      schemaVersion: VERSION,
      verdict: "migrates",
    });
    expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(
      database
        .prepare(
          `SELECT session_id AS sessionId, sequence, executor, connection_id AS connectionId,
             model, effort
           FROM session_current_binding ORDER BY session_id`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_claude",
        effort: nil,
        executor: "claude-code",
        model: "claude-sonnet",
        sequence: 1,
        sessionId: "session_claude",
      },
      {
        connectionId: "connection_codex",
        effort: "high",
        executor: "codex-cli",
        model: "gpt-5.5",
        sequence: 1,
        sessionId: "session_codex",
      },
      {
        connectionId: "connection_gateway",
        effort: "medium",
        executor: "claude-code",
        model: "anthropic/claude-sonnet-4.5",
        sequence: 1,
        sessionId: "session_gateway",
      },
    ]);
    // Failed Pi activation keeps its v056 failure columns and status index.
    expect(
      database
        .prepare(
          `SELECT status, failure_reason AS reason, failure_code AS code,
             failure_message AS message
           FROM session_runtime_activations WHERE session_id = 'session_pi'`,
        )
        .get(),
    ).toEqual({
      code: "runtime_failed",
      message: "Pi exited.",
      reason: "activation_failed",
      status: "failed",
    });
    expect(
      schemaNames(database, "index", "session_runtime_activations_%"),
    ).toEqual(["session_runtime_activations_status"]);
    expect(
      schemaNames(database, "index", "session_executor_bindings_%"),
    ).toEqual(["session_executor_bindings_connection"]);
    expect(schemaNames(database, "view", "session_current_binding")).toEqual([
      "session_current_binding",
    ]);
    expect(
      database
        .prepare(
          `SELECT name FROM sqlite_master WHERE type = 'trigger'
             AND tbl_name IN ('session_executor_bindings', 'sessions', 'session_runtime_activations')
             AND name IN (
               'session_executor_bindings_immutable_delete',
               'session_executor_bindings_immutable_update',
               'session_executor_bindings_match_connection',
               'session_runtime_activations_admitted_runtime_insert',
               'session_runtime_activations_runtime_profile_immutable',
               'sessions_admitted_runtime_insert',
               'sessions_runtime_profile_immutable'
             )
           ORDER BY name`,
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      "session_executor_bindings_immutable_delete",
      "session_executor_bindings_immutable_update",
      "session_executor_bindings_match_connection",
      "session_runtime_activations_admitted_runtime_insert",
      "session_runtime_activations_runtime_profile_immutable",
      "sessions_admitted_runtime_insert",
      "sessions_runtime_profile_immutable",
    ]);
    // Historical turns get generation + account/model backfill.
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, connection_id AS connectionId, model,
             requested_model AS requestedModel,
             runtime_thread_id AS threadId,
             activation_command_id AS activationCommandId
           FROM session_turns ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        activationCommandId: "command_codex_start",
        connectionId: "connection_codex",
        id: "turn_codex_ok",
        model: "gpt-5.5",
        requestedModel: "gpt-5.5",
        threadId: "thread_codex_1",
      },
      {
        activationCommandId: "command_codex_start",
        connectionId: "connection_codex",
        id: "turn_codex_refused",
        model: "gpt-5.5",
        requestedModel: "gpt-5.5",
        threadId: "thread_codex_1",
      },
    ]);
  });

  it("isolates restarted generations, recovers claim-time edited models, and populates in-flight vendor turns on upgrade", () => {
    using database = openPopulatedV153();
    let eventNumber = 0;
    const insertEvent = (input: {
      readonly aggregateSequence: number;
      readonly eventType: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly sessionId: string;
    }) => {
      eventNumber += 1;
      const eventId = `event_${String(eventNumber).padStart(26, "0")}`;
      database
        .prepare(
          `INSERT INTO domain_events(event_id, source, event_type, schema_version,
             ts_ms, recorded_at, aggregate_type, aggregate_id, aggregate_sequence,
             payload_json)
           VALUES (?, 'session', ?, 1, 1000, ?, 'session', ?, ?, ?)`,
        )
        .run(
          eventId,
          input.eventType,
          now,
          input.sessionId,
          input.aggregateSequence,
          JSON.stringify(input.payload),
        );
    };
    const insertReceipt = (commandId: string, sessionId: string) =>
      database
        .prepare(
          `INSERT INTO command_receipts(command_id, receipt_id, method, request_digest,
             result_json, event_cursor, created_at, actor_id, target_type, target_id)
           VALUES (?, ?, 'turn.send', 'digest', '{}', 0, ?, 'actor_local_user', 'session', ?)`,
        )
        .run(commandId, `receipt_${commandId}`, now, sessionId);
    const seedVendor = (input: {
      readonly activationCommandId: string;
      readonly connectionId: string;
      readonly executor: string;
      readonly model: string;
      readonly sessionId: string;
      readonly threadId: string;
    }) => {
      database.exec("BEGIN");
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id,
             model, created_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          input.sessionId,
          input.executor,
          input.connectionId,
          input.model,
          now,
        );
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES (?, 'workspace_01', 1, 'codex', 'codex', 'running', 12, ?, ?)`,
        )
        .run(input.sessionId, now, now);
      database.exec("COMMIT");
      insertReceipt(input.activationCommandId, input.sessionId);
      database
        .prepare(
          `INSERT INTO session_runtime_activations(session_id, command_id, runtime,
             profile, status, working_directory, runtime_thread_id, runtime_session_id,
             executable_version, created_at, updated_at)
           VALUES (?, ?, 'codex', 'codex', 'ready', '/workspace/project', ?, ?, '0.147.0', ?, ?)`,
        )
        .run(
          input.sessionId,
          input.activationCommandId,
          input.threadId,
          `rt_${input.threadId}`,
          now,
          now,
        );
    };

    // 1) Completed old thread + unused replacement thread (started at seq 10 after turn at seq 6).
    seedVendor({
      activationCommandId: "cmd_restarted_start",
      connectionId: "connection_claude",
      executor: "claude-code",
      model: "claude-a",
      sessionId: "session_restarted",
      threadId: "thread_replacement",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_restarted",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_old_thread" },
      sessionId: "session_restarted",
    });
    insertEvent({
      aggregateSequence: 6,
      eventType: "turn.started",
      payload: { turnId: "turn_old_thread" },
      sessionId: "session_restarted",
    });
    insertEvent({
      aggregateSequence: 10,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_restarted",
    });
    insertReceipt("cmd_old_thread", "session_restarted");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, response_text, harness, connection_id, model,
           reported_cost_usd, reported_session_cost_usd, revision, session_revision,
           created_at, updated_at)
         VALUES ('turn_old_thread', 'session_restarted', 'cmd_old_thread', 'completed',
           'Old', 'rt_old', 'Done', 'claude-code', 'connection_claude', 'claude-a',
           0.5, 0.5, 1, 7, ?, ?)`,
      )
      .run(now, now);

    // 2) Refusal of model-a -> settings edit to model-b -> refusal of model-b -> settings edit to model-c.
    seedVendor({
      activationCommandId: "cmd_edited_start",
      connectionId: "connection_codex",
      executor: "codex-cli",
      model: "model-a",
      sessionId: "session_edited",
      threadId: "thread_edited",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_edited",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_refused_a" },
      sessionId: "session_edited",
    });
    insertEvent({
      aggregateSequence: 7,
      eventType: "session.settings.changed",
      payload: { model: "model-b" },
      sessionId: "session_edited",
    });
    insertEvent({
      aggregateSequence: 9,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_refused_b" },
      sessionId: "session_edited",
    });
    insertEvent({
      aggregateSequence: 11,
      eventType: "session.settings.changed",
      payload: { model: "model-c" },
      sessionId: "session_edited",
    });
    database
      .prepare(
        "UPDATE sessions SET executor_model = 'model-c' WHERE session_id = 'session_edited'",
      )
      .run();
    insertReceipt("cmd_refused_a", "session_edited");
    insertReceipt("cmd_refused_b", "session_edited");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, failure_reason, failure_code, failure_message,
           revision, session_revision, created_at, updated_at)
         VALUES
           ('turn_refused_a', 'session_edited', 'cmd_refused_a', 'failed', 'Ask A',
            'rt_a', 'runtime_failed', 'model_rejected', 'No A', 1, 6, ?, ?),
           ('turn_refused_b', 'session_edited', 'cmd_refused_b', 'failed', 'Ask B',
            'rt_b', 'runtime_failed', 'model_rejected', 'No B', 1, 10, ?, ?)`,
      )
      .run(now, now, now, now);

    // 3) In-flight running vendor turn with NULL harness/connection_id/model before upgrade.
    seedVendor({
      activationCommandId: "cmd_inflight_start",
      connectionId: "connection_claude",
      executor: "claude-code",
      model: "claude-inflight",
      sessionId: "session_inflight",
      threadId: "thread_inflight",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_inflight",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_running" },
      sessionId: "session_inflight",
    });
    insertEvent({
      aggregateSequence: 6,
      eventType: "turn.started",
      payload: { turnId: "turn_running" },
      sessionId: "session_inflight",
    });
    insertReceipt("cmd_running", "session_inflight");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, revision, session_revision, created_at, updated_at)
         VALUES ('turn_running', 'session_inflight', 'cmd_running', 'running',
           'Working', 'rt_running', 1, 6, ?, ?)`,
      )
      .run(now, now);

    // 4) Settings edit between turn.dispatching and turn.started must not overwrite the claimed model.
    seedVendor({
      activationCommandId: "cmd_ack_race_start",
      connectionId: "connection_codex",
      executor: "codex-cli",
      model: "model-a",
      sessionId: "session_ack_race",
      threadId: "thread_ack_race",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 4,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_refused_b_race" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "session.settings.changed",
      payload: { model: "model-b" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 6,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_refused_b_race" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 7,
      eventType: "session.settings.changed",
      payload: { model: "model-a" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 8,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_claimed_a" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 9,
      eventType: "session.settings.changed",
      payload: { model: "model-b" },
      sessionId: "session_ack_race",
    });
    insertEvent({
      aggregateSequence: 10,
      eventType: "turn.started",
      payload: { turnId: "turn_claimed_a" },
      sessionId: "session_ack_race",
    });
    insertReceipt("cmd_refused_b_race", "session_ack_race");
    insertReceipt("cmd_claimed_a", "session_ack_race");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, response_text, failure_reason, failure_code, failure_message,
           revision, session_revision, created_at, updated_at)
         VALUES
           ('turn_refused_b_race', 'session_ack_race', 'cmd_refused_b_race', 'failed',
            'Refuse B', 'rt_b_race', NULL, 'runtime_failed', 'model_rejected', 'No B',
            1, 6, ?, ?),
           ('turn_claimed_a', 'session_ack_race', 'cmd_claimed_a', 'completed',
            'Run A', 'rt_a_race', 'Done', NULL, NULL, NULL, 1, 11, ?, ?)`,
      )
      .run(now, now, now, now);

    // 5) Legacy turn with turn.started alone (no turn.dispatching) attributes to turn.started.
    seedVendor({
      activationCommandId: "cmd_legacy_ack_start",
      connectionId: "connection_codex",
      executor: "codex-cli",
      model: "model-legacy-a",
      sessionId: "session_legacy_ack",
      threadId: "thread_legacy_ack",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_legacy_ack",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "turn.started",
      payload: { turnId: "turn_legacy_ack" },
      sessionId: "session_legacy_ack",
    });
    insertEvent({
      aggregateSequence: 7,
      eventType: "session.settings.changed",
      payload: { model: "model-legacy-b" },
      sessionId: "session_legacy_ack",
    });
    insertReceipt("cmd_legacy_ack", "session_legacy_ack");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, response_text, revision, session_revision, created_at, updated_at)
         VALUES ('turn_legacy_ack', 'session_legacy_ack', 'cmd_legacy_ack', 'completed',
           'Legacy', 'rt_legacy_ack', 'Done', 1, 8, ?, ?)`,
      )
      .run(now, now);

    // 6) Steered/promoted turn inherits the running source turn's claim model, not a later settings edit.
    seedVendor({
      activationCommandId: "cmd_steer_start",
      connectionId: "connection_claude",
      executor: "claude-code",
      model: "claude-refused",
      sessionId: "session_steer",
      threadId: "thread_steer",
    });
    insertEvent({
      aggregateSequence: 3,
      eventType: "session.runtime.started",
      payload: {},
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 4,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_steer_refused" },
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 5,
      eventType: "session.settings.changed",
      payload: { model: "claude-running" },
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 6,
      eventType: "turn.dispatching",
      payload: { turnId: "turn_steer_source" },
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 7,
      eventType: "turn.started",
      payload: { turnId: "turn_steer_source" },
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 8,
      eventType: "session.settings.changed",
      payload: { model: "claude-refused" },
      sessionId: "session_steer",
    });
    insertEvent({
      aggregateSequence: 9,
      eventType: "turn.steered",
      payload: {
        sourceTurnId: "turn_steer_source",
        turnId: "turn_steer_promoted",
      },
      sessionId: "session_steer",
    });
    insertReceipt("cmd_steer_refused", "session_steer");
    insertReceipt("cmd_steer_source", "session_steer");
    insertReceipt("cmd_steer_promoted", "session_steer");
    database
      .prepare(
        `INSERT INTO session_turns(turn_id, session_id, command_id, state, input_text,
           runtime_turn_id, response_text, failure_reason, failure_code, failure_message,
           revision, session_revision, created_at, updated_at)
         VALUES
           ('turn_steer_refused', 'session_steer', 'cmd_steer_refused', 'failed',
            'Refuse', 'rt_steer_ref', NULL, 'runtime_failed', 'model_rejected', 'No model',
            1, 4, ?, ?),
           ('turn_steer_source', 'session_steer', 'cmd_steer_source', 'running',
            'Run', 'rt_steer_src', NULL, NULL, NULL, NULL, 1, 7, ?, ?),
           ('turn_steer_promoted', 'session_steer', 'cmd_steer_promoted', 'completed',
            'Steer', 'rt_steer_src', '', NULL, NULL, NULL, 1, 9, ?, ?)`,
      )
      .run(now, now, now, now, now, now);

    applyMigrations(database, VERSION, now);

    // Old thread turn stays unattached to the fresh replacement activation.
    expect(
      database
        .prepare(
          `SELECT runtime_thread_id AS threadId,
             activation_command_id AS activationCommandId
           FROM session_turns WHERE turn_id = 'turn_old_thread'`,
        )
        .get(),
    ).toEqual({ activationCommandId: nil, threadId: nil });

    // Refused turns keep the exact model in effect at their own claim, not later edits.
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, harness, connection_id AS connectionId,
             requested_model AS requestedModel, model
           FROM session_turns WHERE session_id = 'session_edited' ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_codex",
        harness: "codex-cli",
        id: "turn_refused_a",
        model: "model-a",
        requestedModel: "model-a",
      },
      {
        connectionId: "connection_codex",
        harness: "codex-cli",
        id: "turn_refused_b",
        model: "model-b",
        requestedModel: "model-b",
      },
    ]);

    // In-flight vendor turn receives full recoverable attribution and generation identity.
    expect(
      database
        .prepare(
          `SELECT harness, connection_id AS connectionId, model,
             requested_model AS requestedModel,
             runtime_thread_id AS threadId,
             activation_command_id AS activationCommandId
           FROM session_turns WHERE turn_id = 'turn_running'`,
        )
        .get(),
    ).toEqual({
      activationCommandId: "cmd_inflight_start",
      connectionId: "connection_claude",
      harness: "claude-code",
      model: "claude-inflight",
      requestedModel: "claude-inflight",
      threadId: "thread_inflight",
    });

    // Claimed turn keeps its dispatch-time model despite a settings edit before ack.
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, harness, connection_id AS connectionId,
             requested_model AS requestedModel, model
           FROM session_turns WHERE session_id = 'session_ack_race' ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_codex",
        harness: "codex-cli",
        id: "turn_refused_b_race",
        model: "model-b",
        requestedModel: "model-b",
      },
      {
        connectionId: "connection_codex",
        harness: "codex-cli",
        id: "turn_claimed_a",
        model: "model-a",
        requestedModel: "model-a",
      },
    ]);

    // Legacy turn without turn.dispatching still falls back to turn.started.
    expect(
      database
        .prepare(
          `SELECT requested_model AS requestedModel, model
           FROM session_turns WHERE turn_id = 'turn_legacy_ack'`,
        )
        .get(),
    ).toEqual({
      model: "model-legacy-a",
      requestedModel: "model-legacy-a",
    });

    // Promoted/steered turn follows sourceTurnId to the running turn's claim model and does not clear claude-refused.
    expect(
      database
        .prepare(
          `SELECT turn_id AS id, harness, connection_id AS connectionId,
             requested_model AS requestedModel, model
           FROM session_turns WHERE session_id = 'session_steer' ORDER BY sequence`,
        )
        .all(),
    ).toEqual([
      {
        connectionId: "connection_claude",
        harness: "claude-code",
        id: "turn_steer_refused",
        model: "claude-refused",
        requestedModel: "claude-refused",
      },
      {
        connectionId: "connection_claude",
        harness: "claude-code",
        id: "turn_steer_source",
        model: "claude-running",
        requestedModel: "claude-running",
      },
      {
        connectionId: "connection_claude",
        harness: "claude-code",
        id: "turn_steer_promoted",
        model: "claude-running",
        requestedModel: "claude-running",
      },
    ]);
  });

  it("supports append-only binding sequences, enforces immutability and guards, and hides Pi from session_current_binding", () => {
    using database = openPopulatedV153();
    applyMigrations(database, VERSION, now);

    // Append sequence 2 and 3 on the same Session; current view exposes sequence 3 alone.
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, effort, created_at)
         VALUES ('session_claude', 2, 'codex-cli', 'connection_codex', 'gpt-5.5', 'high', ?)`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, sequence, executor,
           connection_id, model, created_at)
         VALUES ('session_claude', 3, 'claude-code', 'connection_claude', 'claude-opus', ?)`,
      )
      .run(now);
    expect(
      database
        .prepare(
          "SELECT sequence, executor, model FROM session_executor_bindings WHERE session_id = 'session_claude' ORDER BY sequence",
        )
        .all(),
    ).toEqual([
      { executor: "claude-code", model: "claude-sonnet", sequence: 1 },
      { executor: "codex-cli", model: "gpt-5.5", sequence: 2 },
      { executor: "claude-code", model: "claude-opus", sequence: 3 },
    ]);
    expect(
      database
        .prepare(
          "SELECT sequence, executor, model FROM session_current_binding WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toEqual({ executor: "claude-code", model: "claude-opus", sequence: 3 });

    // Rejects sequence < 1, duplicate (session_id, sequence), mismatched account, UPDATE and DELETE.
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 0, 'claude-code', 'connection_claude', ?)`,
        )
        .run(now),
    ).toThrow(/CHECK constraint failed/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 2, 'claude-code', 'connection_claude', ?)`,
        )
        .run(now),
    ).toThrow(/UNIQUE constraint failed/u);
    expect(() =>
      database
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, sequence, executor,
             connection_id, created_at)
           VALUES ('session_claude', 4, 'claude-code', 'connection_codex', ?)`,
        )
        .run(now),
    ).toThrow(/does not match/u);
    expect(() => {
      database.exec("UPDATE session_executor_bindings SET effort = 'low'");
    }).toThrow(/immutable/u);
    expect(() => {
      database.exec("DELETE FROM session_executor_bindings");
    }).toThrow(/immutable/u);

    // Binding-first Session creation still works with BEFORE INSERT reading session_executor_bindings.
    database.exec("BEGIN");
    database
      .prepare(
        `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
         VALUES ('session_new_vendor', 'codex-cli', 'connection_codex', ?)`,
      )
      .run(now);
    database
      .prepare(
        `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
           profile, state, revision, created_at, updated_at)
         VALUES ('session_new_vendor', 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
      )
      .run(now, now);
    database.exec("COMMIT");
    expect(() =>
      database
        .prepare(
          `INSERT INTO sessions(session_id, workspace_id, workspace_revision, runtime,
             profile, state, revision, created_at, updated_at)
           VALUES ('session_unbound', 'workspace_01', 1, 'codex', 'codex', 'idle', 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/require Pi identity or an executor binding/u);

    // Restrictive FK keeps sessions(runtime, profile) locked while an activation references it.
    expect(() => {
      database.exec(
        "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_claude'",
      );
    }).toThrow(/FOREIGN KEY constraint failed/u);

    // Deleting the stopped activation lets the Session switch to Pi and hides it from session_current_binding while keeping audit rows.
    database.exec(
      "DELETE FROM session_runtime_activations WHERE session_id = 'session_claude'",
    );
    database.exec(
      "UPDATE sessions SET runtime = 'pi', profile = 'pi-rpc' WHERE session_id = 'session_claude'",
    );
    expect(
      database
        .prepare(
          "SELECT 1 FROM session_current_binding WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      database
        .prepare(
          "SELECT count(*) AS count FROM session_executor_bindings WHERE session_id = 'session_claude'",
        )
        .get(),
    ).toEqual({ count: 3 });

    // Unbound Pi Session still cannot switch to codex without an executor binding.
    database.exec(
      "DELETE FROM session_runtime_activations WHERE session_id = 'session_pi'",
    );
    expect(() => {
      database.exec(
        "UPDATE sessions SET runtime = 'codex', profile = 'codex' WHERE session_id = 'session_pi'",
      );
    }).toThrow(/requires Pi identity or an executor binding/u);
  });

  it("rolls back cleanly across the rebuild on fault or foreign-key corruption", () => {
    const directory = mkdtempSync(join(tmpdir(), "maia-v154-"));
    try {
      const faultPath = join(directory, "fault.sqlite");
      const seeded = openPopulatedV153(faultPath);
      seeded.close();

      const writer = new DatabaseSync(faultPath);
      configureDatabase(writer);
      expect(() => {
        migrationInternals.applyMigrationBatch({
          afterMigration: (version) => {
            if (version === VERSION) throw new Error("v154 injected fault");
          },
          appliedAt: now,
          database: writer,
          targetVersion: VERSION,
        });
      }).toThrow("v154 injected fault");
      writer.close();

      using reopened = new DatabaseSync(faultPath);
      configureDatabase(reopened);
      expect(readPragmaNumber(reopened, "PRAGMA user_version")).toBe(
        VERSION - 1,
      );
      expect(schemaNames(reopened, "view", "session_current_binding")).toEqual(
        [],
      );
      expect(
        reopened
          .prepare("SELECT count(*) AS count FROM session_executor_bindings")
          .get(),
      ).toEqual({ count: 3 });
      expect(reopened.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

      // With FKs enabled, the migration batch rejects pre-existing FK corruption before commit.
      const corruptPath = join(directory, "corrupt.sqlite");
      const corrupt = openPopulatedV153(corruptPath);
      corrupt.exec("PRAGMA foreign_keys = OFF");
      corrupt
        .prepare(
          `INSERT INTO session_executor_bindings(session_id, executor, connection_id, created_at)
           VALUES ('session_missing_parent', 'codex-cli', 'connection_codex', ?)`,
        )
        .run(now);
      corrupt.exec("PRAGMA foreign_keys = ON");
      expect(() => {
        applyMigrations(corrupt, VERSION, now);
      }).toThrow(/foreign key check/u);
      expect(readPragmaNumber(corrupt, "PRAGMA user_version")).toBe(
        VERSION - 1,
      );
      corrupt.close();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
