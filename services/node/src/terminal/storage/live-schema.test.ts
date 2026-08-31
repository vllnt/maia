import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";

import {
  MAX_LIVE_TERMINALS,
  MAX_RETAINED_INACTIVE_TERMINALS,
} from "@maiaos/protocol";
import { afterEach, beforeEach, describe, test } from "vitest";

import { makeSessionTestDatabase } from "../../session/storage/testing/database.js";

const recordedAt = "2026-08-12T01:00:00.000Z";
const digest = "a".repeat(64);

const insertBase = (database: DatabaseSync, terminalId: string): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (?, 'workspace_01', 2, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
};

const insertGeneration = (
  database: DatabaseSync,
  terminalId: string,
  generation = 1,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, cleanup_reason,
        created_at, updated_at
      ) VALUES (?, ?, 'pending', NULL, ?, ?)`,
    )
    .run(terminalId, generation, recordedAt, recordedAt);
};

const insertCreatingLive = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  insertBase(database, terminalId);
  insertGeneration(database, terminalId);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, cleanup_reason,
        revision, columns, rows, deleted_at, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', NULL, 1, 80, 24, NULL, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
};

const insertReceipt = (
  database: DatabaseSync,
  input: {
    readonly commandId: string;
    readonly method: string;
    readonly resultJson?: string;
    readonly terminalId: string;
  },
): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 'actor_local_user', 'terminal', ?)`,
    )
    .run(
      input.commandId,
      `receipt_${input.commandId}`,
      input.method,
      digest,
      input.resultJson ?? '{"accepted":true}',
      recordedAt,
      input.terminalId,
    );
};

const insertPreparedCreate = (
  database: DatabaseSync,
  terminalId: string,
): string => {
  const commandId = `command_create_${terminalId}`;
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
        request_digest, effect_phase, dispatch_state, created_at, updated_at
      ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
        'prepared', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  return commandId;
};

const acknowledgeCreate = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'dispatching', updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'attempted', updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  insertReceipt(database, {
    commandId,
    method: "terminal.create",
    terminalId,
  });
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = 'process-started',
         acknowledgement_digest = ?, updated_at = ? WHERE command_id = ?`,
    )
    .run(digest, recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'running', revision = 2, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
};

const insertRunningLive = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  insertCreatingLive(database, terminalId);
  const commandId = insertPreparedCreate(database, terminalId);
  acknowledgeCreate(database, terminalId, commandId);
};

const insertUnknownTombstone = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  insertCreatingLive(database, terminalId);
  const commandId = insertPreparedCreate(database, terminalId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'dispatching', updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  insertReceipt(database, {
    commandId,
    method: "terminal.create",
    resultJson: '{"outcome":"outcome_unknown"}',
    terminalId,
  });
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'outcome_unknown', unknown_reason = 'node_restarted',
         updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'disconnected', cleanup_state = 'unknown',
         cleanup_reason = 'node_restarted', revision = 2, deleted_at = ?,
         updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, recordedAt, terminalId);
};

const transitionToCleanExit = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'exited', revision = revision + 1, exit_observed_at = ?,
         updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, recordedAt, terminalId);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET cleanup_state = 'known_identity_members_complete',
         revision = revision + 1, updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
};

const insertRunningRestart = (
  database: DatabaseSync,
  terminalId: string,
  commandId = `command_restart_${terminalId}`,
): string => {
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, planned_target_generation,
        restart_source_cleanup_required, mutation_sequence, method,
        request_digest, controller_epoch, controller_revision, effect_phase,
        dispatch_state, target_attempt, created_at, updated_at
      ) VALUES (?, ?, 1, 2, 1, 2, 'terminal.session.restart', ?, 1, 1,
        'source-cleanup', 'prepared', 'not-attempted', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'restarting', revision = 3,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
  return commandId;
};

const attemptSourceCleanup = (
  database: DatabaseSync,
  commandId: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'dispatching', updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'attempted', updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
};

const prepareRestartTarget = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  attemptSourceCleanup(database, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET source_cleanup_ack_digest = ?, updated_at = ? WHERE command_id = ?`,
    )
    .run(digest, recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET cleanup_state = 'known_identity_members_complete', revision = 4,
         updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET effect_phase = 'target-start', dispatch_state = 'prepared',
         updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  insertGeneration(database, terminalId, 2);
};

const insertExitedRestartTarget = (
  database: DatabaseSync,
  terminalId: string,
  commandId = `command_restart_${terminalId}`,
): string => {
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, planned_target_generation,
        restart_source_cleanup_required, mutation_sequence, method,
        request_digest, controller_epoch, controller_revision, effect_phase,
        dispatch_state, target_attempt, created_at, updated_at
      ) VALUES (?, ?, 1, 2, 0, 2, 'terminal.session.restart', ?, 1, 1,
        'target-start', 'prepared', 'not-attempted', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  insertGeneration(database, terminalId, 2);
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET state = 'restarting', revision = 5, exit_code = NULL,
         exit_signal = NULL, exit_observed_at = NULL, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
  return commandId;
};

const attemptRestartTarget = (
  database: DatabaseSync,
  commandId: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'dispatching',
         target_attempt = 'may-have-been-attempted', updated_at = ?
       WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'attempted', target_attempt = 'attempted',
         updated_at = ? WHERE command_id = ?`,
    )
    .run(recordedAt, commandId);
};

const acknowledgeRestartTarget = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  attemptRestartTarget(database, commandId);
  insertReceipt(database, {
    commandId,
    method: "terminal.session.restart",
    terminalId,
  });
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = 'process-started',
         acknowledgement_digest = ?, updated_at = ? WHERE command_id = ?`,
    )
    .run(digest, recordedAt, commandId);
};

const advanceAcknowledgedRestart = (
  database: DatabaseSync,
  terminalId: string,
  revision = 5,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_sessions
       SET generation = 2, state = 'running', cleanup_state = 'pending',
         cleanup_reason = NULL, revision = ?, updated_at = ?
       WHERE terminal_id = ?`,
    )
    .run(revision, recordedAt, terminalId);
};

describe("v9 live Terminal storage constraints", () => {
  let database = makeSessionTestDatabase();

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  afterEach(() => {
    database.close();
  });

  test("preserves generations and enforces exact chunk, event, and operation sequence", () => {
    const terminalId = "terminal_live_sequence";
    insertRunningLive(database, terminalId);

    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_mutations(
            command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
            request_digest, controller_epoch, controller_revision,
            effect_phase, dispatch_state, created_at, updated_at
          ) VALUES ('command_gap', ?, 1, 3, 3, 'terminal.session.resize', ?, 1, 1,
            'native-effect', 'prepared', ?, ?)`,
        )
        .run(terminalId, digest, recordedAt, recordedAt),
    );

    const bytes = Buffer.from("one\n", "utf8");
    database
      .prepare(
        `INSERT INTO terminal_live_chunks(
          terminal_id, chunk_cursor, generation, content, byte_length,
          line_count, content_digest, recorded_at
        ) VALUES (?, 1, 1, ?, ?, 1, ?, ?)`,
      )
      .run(terminalId, bytes, bytes.byteLength, digest, recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_chunks(
            terminal_id, chunk_cursor, generation, content, byte_length,
            line_count, content_digest, recorded_at
          ) VALUES (?, 3, 1, ?, ?, 1, ?, ?)`,
        )
        .run(terminalId, bytes, bytes.byteLength, digest, recordedAt),
    );
    database
      .prepare(
        `INSERT INTO terminal_live_events(
          terminal_id, event_cursor, generation, event_type, chunk_cursor,
          metadata_json, recorded_at
        ) VALUES (?, 1, 1, 'output', 1, '{}', ?)`,
      )
      .run(terminalId, recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_events(
            terminal_id, event_cursor, generation, event_type,
            metadata_json, recorded_at
          ) VALUES (?, 3, 1, 'cleanup', '{}', ?)`,
        )
        .run(terminalId, recordedAt),
    );

    const commandId = insertRunningRestart(database, terminalId);
    prepareRestartTarget(database, terminalId, commandId);
    acknowledgeRestartTarget(database, terminalId, commandId);
    advanceAcknowledgedRestart(database, terminalId);

    assert.equal(
      (
        database
          .prepare(
            `SELECT count(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      2,
    );
    assert.equal(
      (
        database
          .prepare(
            `SELECT count(*) AS count FROM terminal_live_chunks
             WHERE terminal_id = ? AND generation = 1`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      1,
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_events(
            terminal_id, event_cursor, generation, event_type, chunk_cursor,
            metadata_json, recorded_at
          ) VALUES (?, 2, 2, 'output', 1, '{}', ?)`,
        )
        .run(terminalId, recordedAt),
    );
  });

  test("keeps unknown tombstones fenced and retains immutable kind markers", () => {
    Array.from({ length: MAX_LIVE_TERMINALS - 1 }, (_, index) => index).forEach(
      (index) => {
        insertUnknownTombstone(database, `terminal_unknown_${String(index)}`);
      },
    );
    insertRunningLive(database, "terminal_known_cleanup");
    transitionToCleanExit(database, "terminal_known_cleanup");
    insertRunningLive(database, "terminal_reclaimed_known_clean");

    database.exec("BEGIN IMMEDIATE");
    try {
      insertBase(database, "terminal_over_capacity");
      insertGeneration(database, "terminal_over_capacity");
      assert.throws(() =>
        database
          .prepare(
            `INSERT INTO terminal_live_sessions(
              terminal_id, generation, state, cleanup_state, revision,
              columns, rows, created_at, updated_at
            ) VALUES ('terminal_over_capacity', 1, 'creating', 'pending', 1,
              80, 24, ?, ?)`,
          )
          .run(recordedAt, recordedAt),
      );
    } finally {
      database.exec("ROLLBACK");
    }
    assert.throws(() =>
      database
        .prepare(
          `DELETE FROM terminal_live_sessions
           WHERE terminal_id = 'terminal_unknown_0'`,
        )
        .run(),
    );
    assert.throws(() =>
      database
        .prepare(
          `DELETE FROM terminal_live_generations
           WHERE terminal_id = 'terminal_unknown_0'`,
        )
        .run(),
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'exited', cleanup_state = 'known_identity_members_complete',
             cleanup_reason = NULL, exit_observed_at = ?, revision = 3,
             updated_at = ? WHERE terminal_id = 'terminal_unknown_0'`,
        )
        .run(recordedAt, recordedAt),
    );
  });

  test("admits sixteen active identities beside sixty-four clean inactive histories", () => {
    Array.from(
      { length: MAX_RETAINED_INACTIVE_TERMINALS },
      (_, index) => index,
    ).forEach((index) => {
      const terminalId = `terminal_inactive_${String(index)}`;
      insertRunningLive(database, terminalId);
      transitionToCleanExit(database, terminalId);
    });
    Array.from({ length: MAX_LIVE_TERMINALS }, (_, index) => index).forEach(
      (index) => {
        insertRunningLive(database, `terminal_active_${String(index)}`);
      },
    );
    const counts = database
      .prepare(
        `SELECT
          SUM(CASE WHEN state = 'exited' AND
            cleanup_state = 'known_identity_members_complete' THEN 1 ELSE 0 END)
            AS inactive,
          SUM(CASE WHEN state IN ('creating', 'running', 'closing', 'restarting')
            OR cleanup_state IN ('pending', 'unknown') THEN 1 ELSE 0 END)
            AS active
         FROM terminal_live_sessions`,
      )
      .get() as { readonly active: number; readonly inactive: number };
    assert.deepEqual({ ...counts }, { active: 16, inactive: 64 });

    database.exec("BEGIN IMMEDIATE");
    try {
      insertBase(database, "terminal_active_over_capacity");
      insertGeneration(database, "terminal_active_over_capacity");
      assert.throws(() =>
        database
          .prepare(
            `INSERT INTO terminal_live_sessions(
              terminal_id, generation, state, cleanup_state, revision,
              columns, rows, created_at, updated_at
            ) VALUES ('terminal_active_over_capacity', 1, 'creating', 'pending',
              1, 80, 24, ?, ?)`,
          )
          .run(recordedAt, recordedAt),
      );
    } finally {
      database.exec("ROLLBACK");
    }

    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET state = 'exited', revision = 3, exit_observed_at = ?, updated_at = ?
         WHERE terminal_id = 'terminal_active_0'`,
      )
      .run(recordedAt, recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET cleanup_state = 'known_identity_members_complete', revision = 4,
             updated_at = ? WHERE terminal_id = 'terminal_active_0'`,
        )
        .run(recordedAt),
    );
  });

  test("requires exact fences, bounded reasons, and dispatch-state vocabulary", () => {
    const terminalId = "terminal_live_mutation_guards";
    insertRunningLive(database, terminalId);

    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_mutations(
            command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
            request_digest, input_id, input_sequence, input_byte_length,
            input_digest, effect_phase, dispatch_state, created_at, updated_at
          ) VALUES ('command_write_unfenced', ?, 1, 2,
            'terminal.input.write', ?, 'input_1', 1, 1, ?,
            'native-effect', 'prepared', ?, ?)`,
        )
        .run(terminalId, digest, digest, recordedAt, recordedAt),
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_mutations(
            command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
            request_digest, controller_epoch, controller_revision,
            effect_phase, dispatch_state, created_at, updated_at
          ) VALUES ('command_create_fenced', ?, 1, 2, 2, 'terminal.create', ?, 1, 1,
            'native-effect', 'prepared', ?, ?)`,
        )
        .run(terminalId, digest, recordedAt, recordedAt),
    );

    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, controller_epoch, controller_revision,
          resize_columns, resize_rows,
          effect_phase, dispatch_state, created_at, updated_at
        ) VALUES ('command_unknown_reason', ?, 1, 2, 2, 'terminal.session.resize',
          ?, 1, 1, 80, 24, 'native-effect', 'prepared', ?, ?)`,
      )
      .run(terminalId, digest, recordedAt, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching',
          updated_at = ? WHERE command_id = 'command_unknown_reason'`,
      )
      .run(recordedAt);
    insertReceipt(database, {
      commandId: "command_unknown_reason",
      method: "terminal.session.resize",
      terminalId,
    });
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'outcome_unknown', unknown_reason = 'anything',
             updated_at = ? WHERE command_id = 'command_unknown_reason'`,
        )
        .run(recordedAt),
    );

    const columns = new Set(
      database
        .prepare("PRAGMA table_info(terminal_live_mutations)")
        .all()
        .map((row) => (row as { readonly name: string }).name),
    );
    assert.equal(columns.has("dispatch_state"), true);
    assert.equal(columns.has("status"), false);
  });

  test("enforces lifecycle cleanup monotonicity and restart guards", () => {
    const creatingId = "terminal_lifecycle_creating";
    insertCreatingLive(database, creatingId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'restarting',
             cleanup_state = 'known_identity_members_complete', revision = 2,
             updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, creatingId),
    );

    const unknownId = "terminal_lifecycle_unknown";
    insertRunningLive(database, unknownId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET state = 'exited', revision = 3, exit_observed_at = ?, updated_at = ?
         WHERE terminal_id = ?`,
      )
      .run(recordedAt, recordedAt, unknownId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'restarting', revision = 4, exit_observed_at = NULL,
             updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, unknownId),
    );
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET cleanup_state = 'unknown', cleanup_reason = 'cleanup_deadline',
           revision = 4, updated_at = ? WHERE terminal_id = ?`,
      )
      .run(recordedAt, unknownId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET cleanup_state = 'known_identity_members_complete',
             cleanup_reason = NULL, revision = 5, updated_at = ?
           WHERE terminal_id = ?`,
        )
        .run(recordedAt, unknownId),
    );

    const cleanId = "terminal_lifecycle_clean";
    insertRunningLive(database, cleanId);
    transitionToCleanExit(database, cleanId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'restarting', revision = 5, exit_observed_at = NULL,
             updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, cleanId),
    );

    database.exec("BEGIN IMMEDIATE");
    try {
      insertBase(database, "terminal_bad_initial_generation");
      assert.throws(() =>
        database
          .prepare(
            `INSERT INTO terminal_live_generations(
              terminal_id, generation, cleanup_state, created_at, updated_at
            ) VALUES ('terminal_bad_initial_generation', 1,
              'known_identity_members_complete', ?, ?)`,
          )
          .run(recordedAt, recordedAt),
      );
    } finally {
      database.exec("ROLLBACK");
    }
  });

  test("makes acknowledgement kinds exact and mutation outcomes immutable", () => {
    const acknowledgedId = "terminal_mutation_acknowledged";
    insertRunningLive(database, acknowledgedId);
    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, controller_epoch, controller_revision,
          resize_columns, resize_rows,
          effect_phase, dispatch_state, created_at, updated_at
        ) VALUES ('command_resize_ack', ?, 1, 2, 2, 'terminal.session.resize', ?,
          1, 1, 80, 24, 'native-effect', 'prepared', ?, ?)`,
      )
      .run(acknowledgedId, digest, recordedAt, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching',
          updated_at = ? WHERE command_id = 'command_resize_ack'`,
      )
      .run(recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'attempted',
          updated_at = ? WHERE command_id = 'command_resize_ack'`,
      )
      .run(recordedAt);
    insertReceipt(database, {
      commandId: "command_resize_ack",
      method: "terminal.session.resize",
      terminalId: acknowledgedId,
    });
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'acknowledged',
             acknowledgement_command_id = command_id,
             acknowledgement_kind = 'cleanup-known',
             acknowledgement_digest = ?, updated_at = ?
           WHERE command_id = 'command_resize_ack'`,
        )
        .run(digest, recordedAt),
    );
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'acknowledged',
           acknowledgement_command_id = command_id,
           acknowledgement_kind = 'pty-resized',
           acknowledgement_digest = ?, updated_at = ?
         WHERE command_id = 'command_resize_ack'`,
      )
      .run(digest, recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'outcome_unknown',
             acknowledgement_command_id = NULL, acknowledgement_kind = NULL,
             acknowledgement_digest = NULL,
             unknown_reason = 'native_acknowledgement_lost', updated_at = ?
           WHERE command_id = 'command_resize_ack'`,
        )
        .run(recordedAt),
    );

    const unknownId = "terminal_mutation_unknown";
    insertRunningLive(database, unknownId);
    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, controller_epoch, controller_revision,
          signal_name,
          effect_phase, dispatch_state, created_at, updated_at
        ) VALUES ('command_signal_unknown', ?, 1, 2, 2, 'terminal.session.signal',
          ?, 1, 1, 'hangup', 'native-effect', 'prepared', ?, ?)`,
      )
      .run(unknownId, digest, recordedAt, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching',
          updated_at = ? WHERE command_id = 'command_signal_unknown'`,
      )
      .run(recordedAt);
    insertReceipt(database, {
      commandId: "command_signal_unknown",
      method: "terminal.session.signal",
      resultJson: '{"outcome":"outcome_unknown"}',
      terminalId: unknownId,
    });
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'outcome_unknown', unknown_reason = 'host_failed',
           updated_at = ? WHERE command_id = 'command_signal_unknown'`,
      )
      .run(recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'acknowledged',
             acknowledgement_command_id = command_id,
             acknowledgement_kind = 'signal-delivered',
             acknowledgement_digest = ?, unknown_reason = NULL, updated_at = ?
           WHERE command_id = 'command_signal_unknown'`,
        )
        .run(digest, recordedAt),
    );

    const policyId = "terminal_mutation_policy";
    insertRunningLive(database, policyId);
    insertReceipt(database, {
      commandId: "command_policy",
      method: "terminal.controller.request",
      terminalId: policyId,
    });
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_mutations(
            command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
            request_digest, effect_phase, dispatch_state, created_at, updated_at
          ) VALUES ('command_policy_prepared', ?, 1, 2, NULL,
            'terminal.controller.request', ?, 'policy', 'prepared', ?, ?)`,
        )
        .run(policyId, digest, recordedAt, recordedAt),
    );
    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, effect_phase, dispatch_state,
          acknowledgement_command_id, acknowledgement_kind,
          acknowledgement_digest, created_at, updated_at
        ) VALUES ('command_policy', ?, 1, 2, NULL, 'terminal.controller.request', ?,
          'policy', 'acknowledged', 'command_policy', 'policy-recorded', ?, ?, ?)`,
      )
      .run(policyId, digest, digest, recordedAt, recordedAt);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations SET updated_at = ?
           WHERE command_id = 'command_policy'`,
        )
        .run("2026-08-12T02:00:00.000Z"),
    );
  });

  test("binds write acknowledgement length and stores no raw input columns", () => {
    const terminalId = "terminal_write_ack";
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `INSERT INTO terminal_live_mutations(
          command_id, terminal_id, generation, mutation_sequence, native_operation_sequence, method,
          request_digest, controller_epoch, controller_revision, input_id,
          input_sequence, input_byte_length, input_digest, effect_phase,
          dispatch_state, created_at, updated_at
        ) VALUES ('command_write', ?, 1, 2, 2, 'terminal.input.write', ?, 1, 1,
          'input_01', 1, 3, ?, 'native-effect', 'prepared', ?, ?)`,
      )
      .run(terminalId, digest, digest, recordedAt, recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'dispatching',
          updated_at = ? WHERE command_id = 'command_write'`,
      )
      .run(recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = 'attempted',
          updated_at = ? WHERE command_id = 'command_write'`,
      )
      .run(recordedAt);
    insertReceipt(database, {
      commandId: "command_write",
      method: "terminal.input.write",
      terminalId,
    });
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'acknowledged',
             acknowledgement_command_id = command_id,
             acknowledgement_kind = 'pty-write-accepted',
             acknowledgement_digest = ?, acknowledged_byte_length = 2,
             updated_at = ? WHERE command_id = 'command_write'`,
        )
        .run(digest, recordedAt),
    );
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'acknowledged',
           acknowledgement_command_id = command_id,
           acknowledgement_kind = 'pty-write-accepted',
           acknowledgement_digest = ?, acknowledged_byte_length = 3,
           updated_at = ? WHERE command_id = 'command_write'`,
      )
      .run(digest, recordedAt);

    const mutationColumns = new Set(
      database
        .prepare("PRAGMA table_info(terminal_live_mutations)")
        .all()
        .map((row) => (row as { readonly name: string }).name),
    );
    assert.equal(mutationColumns.has("content"), false);
    assert.equal(mutationColumns.has("raw_input"), false);
  });

  test("requires a recorded source cleanup acknowledgement before target preparation", () => {
    const terminalId = "terminal_restart_prepare";
    insertRunningLive(database, terminalId);
    const commandId = insertRunningRestart(database, terminalId);

    assert.throws(() => {
      insertGeneration(database, terminalId, 2);
    });
    attemptSourceCleanup(database, commandId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET cleanup_state = 'known_identity_members_complete', revision = 4,
             updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, terminalId),
    );
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET source_cleanup_ack_digest = ?, updated_at = ? WHERE command_id = ?`,
      )
      .run(digest, recordedAt, commandId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET cleanup_state = 'known_identity_members_complete', revision = 4,
           updated_at = ? WHERE terminal_id = ?`,
      )
      .run(recordedAt, terminalId);
    assert.throws(() => {
      insertGeneration(database, terminalId, 2);
    });
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET effect_phase = 'target-start', dispatch_state = 'prepared',
           updated_at = ? WHERE command_id = ?`,
      )
      .run(recordedAt, commandId);
    insertGeneration(database, terminalId, 2);

    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT generation, cleanup_state AS cleanupState
             FROM terminal_live_generations WHERE terminal_id = ?
             ORDER BY generation DESC LIMIT 1`,
          )
          .get(terminalId) as {
          readonly cleanupState: string;
          readonly generation: number;
        }),
      },
      { cleanupState: "pending", generation: 2 },
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT dispatch_state AS dispatchState, effect_phase AS effectPhase,
              target_attempt AS targetAttempt
             FROM terminal_live_mutations WHERE command_id = ?`,
          )
          .get(commandId) as {
          readonly dispatchState: string;
          readonly effectPhase: string;
          readonly targetAttempt: string;
        }),
      },
      {
        dispatchState: "prepared",
        effectPhase: "target-start",
        targetAttempt: "not-attempted",
      },
    );
  });

  test("keeps source-cleanup unknown on S with no target generation or late success", () => {
    const terminalId = "terminal_restart_source_unknown";
    insertRunningLive(database, terminalId);
    const commandId = insertRunningRestart(database, terminalId);
    attemptSourceCleanup(database, commandId);
    insertReceipt(database, {
      commandId,
      method: "terminal.session.restart",
      resultJson: '{"outcome":"outcome_unknown","phase":"source-cleanup"}',
      terminalId,
    });
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'outcome_unknown', unknown_reason = 'node_restarted',
           updated_at = ? WHERE command_id = ?`,
      )
      .run(recordedAt, commandId);
    database
      .prepare(
        `UPDATE terminal_live_sessions
         SET state = 'disconnected', cleanup_state = 'unknown',
           cleanup_reason = 'node_restarted', revision = 4, updated_at = ?
         WHERE terminal_id = ?`,
      )
      .run(recordedAt, terminalId);

    assert.equal(
      (
        database
          .prepare(
            `SELECT count(*) AS count FROM terminal_live_generations
             WHERE terminal_id = ? AND generation = 2`,
          )
          .get(terminalId) as { readonly count: number }
      ).count,
      0,
    );
    assert.throws(() => {
      insertGeneration(database, terminalId, 2);
    });
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'acknowledged',
             acknowledgement_command_id = command_id,
             acknowledgement_kind = 'process-started',
             acknowledgement_digest = ?, unknown_reason = NULL, updated_at = ?
           WHERE command_id = ?`,
        )
        .run(digest, recordedAt, commandId),
    );
  });

  test("fences target-start acknowledgement loss on T with its exact reason", () => {
    const terminalId = "terminal_restart_target_unknown";
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `INSERT INTO terminal_live_observers(
          observer_id, terminal_id, generation, attach_id, command_id,
          after_cursor, expires_at, created_at, updated_at
        ) VALUES ('observer_target_unknown', ?, 1, 'attach_target_unknown',
          'command_observer_target_unknown', 0, ?, ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt, recordedAt);
    const commandId = insertRunningRestart(database, terminalId);
    prepareRestartTarget(database, terminalId, commandId);
    attemptRestartTarget(database, commandId);
    insertReceipt(database, {
      commandId,
      method: "terminal.session.restart",
      resultJson: '{"outcome":"outcome_unknown","phase":"target-start"}',
      terminalId,
    });
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'outcome_unknown',
             unknown_reason = 'cleanup_deadline', updated_at = ?
           WHERE command_id = ?`,
        )
        .run(recordedAt, commandId),
    );
    database
      .prepare(
        `UPDATE terminal_live_mutations
         SET dispatch_state = 'outcome_unknown',
           unknown_reason = 'native_acknowledgement_lost', updated_at = ?
         WHERE command_id = ?`,
      )
      .run(recordedAt, commandId);

    const advanceUnknown = (cleanupReason: string) =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET generation = 2, state = 'disconnected', cleanup_state = 'unknown',
             cleanup_reason = ?, revision = 5, updated_at = ?
           WHERE terminal_id = ?`,
        )
        .run(cleanupReason, recordedAt, terminalId);
    assert.throws(() => advanceUnknown("host_failed"));
    assert.throws(() => advanceUnknown("native_acknowledgement_lost"));
    database
      .prepare(
        `DELETE FROM terminal_live_observers
         WHERE observer_id = 'observer_target_unknown'`,
      )
      .run();
    advanceUnknown("native_acknowledgement_lost");

    assert.deepEqual(
      database
        .prepare(
          `SELECT generation, cleanup_state AS cleanupState,
            cleanup_reason AS cleanupReason
           FROM terminal_live_generations WHERE terminal_id = ?
           ORDER BY generation`,
        )
        .all(terminalId)
        .map((row) => ({
          ...row,
          cleanupReason:
            (row as { readonly cleanupReason?: string }).cleanupReason ??
            undefined,
        })),
      [
        {
          cleanupReason: undefined,
          cleanupState: "known_identity_members_complete",
          generation: 1,
        },
        {
          cleanupReason: "native_acknowledgement_lost",
          cleanupState: "unknown",
          generation: 2,
        },
      ],
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'running', cleanup_state = 'pending', cleanup_reason = NULL,
             revision = 6, updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, terminalId),
    );
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_mutations
           SET dispatch_state = 'acknowledged',
             acknowledgement_command_id = command_id,
             acknowledgement_kind = 'process-started',
             acknowledgement_digest = ?, unknown_reason = NULL, updated_at = ?
           WHERE command_id = ?`,
        )
        .run(digest, recordedAt, commandId),
    );
  });

  test("requires target preparation before the exited known-clean restart edge", () => {
    const terminalId = "terminal_exited_restart";
    insertRunningLive(database, terminalId);
    transitionToCleanExit(database, terminalId);
    assert.throws(() =>
      database
        .prepare(
          `UPDATE terminal_live_sessions
           SET state = 'restarting', revision = 5, exit_observed_at = NULL,
             updated_at = ? WHERE terminal_id = ?`,
        )
        .run(recordedAt, terminalId),
    );

    const commandId = insertExitedRestartTarget(database, terminalId);
    const state = database
      .prepare(
        `SELECT session.state, session.cleanup_state AS cleanupState,
          mutation.effect_phase AS effectPhase,
          mutation.dispatch_state AS dispatchState,
          generation.cleanup_state AS targetCleanupState
         FROM terminal_live_sessions session
         JOIN terminal_live_mutations mutation
           ON mutation.terminal_id = session.terminal_id
          AND mutation.method = 'terminal.session.restart'
         JOIN terminal_live_generations generation
           ON generation.terminal_id = session.terminal_id
          AND generation.generation = 2
         WHERE session.terminal_id = ?`,
      )
      .get(terminalId) as Record<string, unknown>;
    assert.deepEqual(
      { ...state },
      {
        cleanupState: "known_identity_members_complete",
        dispatchState: "prepared",
        effectPhase: "target-start",
        state: "restarting",
        targetCleanupState: "pending",
      },
    );
    acknowledgeRestartTarget(database, terminalId, commandId);
    advanceAcknowledgedRestart(database, terminalId, 6);
  });

  test("revokes old authorities before acknowledged generation advance", () => {
    const terminalId = "terminal_generation_authority";
    insertRunningLive(database, terminalId);
    database
      .prepare(
        `INSERT INTO terminal_live_observers(
          observer_id, terminal_id, generation, attach_id, command_id,
          after_cursor, expires_at, created_at, updated_at
        ) VALUES ('observer_old', ?, 1, 'attach_old', 'command_observer_old',
          0, ?, ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_controller_requests(
          controller_request_id, terminal_id, generation, command_id, state,
          position, requested_lease_ms, requested_at, expires_at, updated_at
        ) VALUES ('request_old', ?, 1, 'command_request_old', 'pending',
          1, 1000, ?, ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt, recordedAt);
    database
      .prepare(
        `INSERT INTO terminal_live_controller_leases(
          lease_id, terminal_id, generation, epoch, revision, state,
          expires_at, created_at, updated_at
        ) VALUES ('lease_old', ?, 1, 1, 1, 'active', ?, ?, ?)`,
      )
      .run(terminalId, recordedAt, recordedAt, recordedAt);

    const commandId = insertRunningRestart(database, terminalId);
    prepareRestartTarget(database, terminalId, commandId);
    acknowledgeRestartTarget(database, terminalId, commandId);
    assert.throws(() => {
      advanceAcknowledgedRestart(database, terminalId);
    });

    database
      .prepare(
        "DELETE FROM terminal_live_observers WHERE observer_id = 'observer_old'",
      )
      .run();
    database
      .prepare(
        `UPDATE terminal_live_controller_requests
         SET state = 'denied', position = NULL, denial_reason = 'expired',
           updated_at = ? WHERE controller_request_id = 'request_old'`,
      )
      .run(recordedAt);
    database
      .prepare(
        `UPDATE terminal_live_controller_leases
         SET state = 'revoked', revision = 2, updated_at = ?
         WHERE lease_id = 'lease_old'`,
      )
      .run(recordedAt);
    advanceAcknowledgedRestart(database, terminalId);

    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_observers(
            observer_id, terminal_id, generation, attach_id, command_id,
            after_cursor, expires_at, created_at, updated_at
          ) VALUES ('observer_stale', ?, 1, 'attach_stale',
            'command_observer_stale', 0, ?, ?, ?)`,
        )
        .run(terminalId, recordedAt, recordedAt, recordedAt),
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_controller_requests(
            controller_request_id, terminal_id, generation, command_id, state,
            position, requested_lease_ms, requested_at, expires_at, updated_at
          ) VALUES ('request_stale', ?, 1, 'command_request_stale', 'pending',
            1, 1000, ?, ?, ?)`,
        )
        .run(terminalId, recordedAt, recordedAt, recordedAt),
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_controller_leases(
            lease_id, terminal_id, generation, epoch, revision, state,
            expires_at, created_at, updated_at
          ) VALUES ('lease_stale', ?, 1, 2, 1, 'active', ?, ?, ?)`,
        )
        .run(terminalId, recordedAt, recordedAt, recordedAt),
    );
    assert.throws(() =>
      database
        .prepare(
          `INSERT INTO terminal_live_events(
            terminal_id, event_cursor, generation, event_type,
            metadata_json, recorded_at
          ) VALUES (?, 1, 1, 'cleanup', '{}', ?)`,
        )
        .run(terminalId, recordedAt),
    );
    assert.deepEqual(
      {
        ...(database
          .prepare(
            `SELECT generation, state FROM terminal_live_sessions
             WHERE terminal_id = ?`,
          )
          .get(terminalId) as {
          readonly generation: number;
          readonly state: string;
        }),
      },
      { generation: 2, state: "running" },
    );
  });
});
