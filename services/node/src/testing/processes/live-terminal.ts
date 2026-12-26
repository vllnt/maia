import type { DatabaseSync } from "node:sqlite";

const recordedAt = "2026-08-12T01:00:00.000Z";
const digest = "a".repeat(64);

const insertCreateReceipt = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  database
    .prepare(
      `INSERT INTO command_receipts(
        command_id, receipt_id, method, request_digest, result_json,
        event_cursor, created_at, actor_id, target_type, target_id
      ) VALUES (?, ?, 'terminal.create', ?, '{"accepted":true}', 0, ?,
        'actor_local_user', 'terminal', ?)`,
    )
    .run(commandId, `receipt_${commandId}`, digest, recordedAt, terminalId);
};

const insertLiveIdentity = (
  database: DatabaseSync,
  terminalId: string,
  workspaceId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminals(
        terminal_id, workspace_id, workspace_revision, platform,
        unavailability_code, state, revision, chunk_head, created_at, updated_at
      ) VALUES (?, ?, 2, 'darwin',
        'terminal_containment_unsupported', 'unavailable', 1, 0, ?, ?)`,
    )
    .run(terminalId, workspaceId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_generations(
        terminal_id, generation, cleanup_state, created_at, updated_at
      ) VALUES (?, 1, 'pending', ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
  database
    .prepare(
      `INSERT INTO terminal_live_sessions(
        terminal_id, generation, state, cleanup_state, revision,
        columns, rows, created_at, updated_at
      ) VALUES (?, 1, 'creating', 'pending', 1, 80, 24, ?, ?)`,
    )
    .run(terminalId, recordedAt, recordedAt);
};

const attemptCreate = (
  database: DatabaseSync,
  terminalId: string,
  commandId: string,
): void => {
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence,
        native_operation_sequence, method, request_digest, effect_phase,
        dispatch_state, created_at, updated_at
      ) VALUES (?, ?, 1, 1, 1, 'terminal.create', ?, 'native-effect',
        'prepared', ?, ?)`,
    )
    .run(commandId, terminalId, digest, recordedAt, recordedAt);
  ["dispatching", "attempted"].forEach((state) => {
    database
      .prepare(
        `UPDATE terminal_live_mutations SET dispatch_state = ?,
          updated_at = ? WHERE command_id = ?`,
      )
      .run(state, recordedAt, commandId);
  });
};

const acknowledgeCreate = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  const commandId = `command_create_${terminalId}`;
  attemptCreate(database, terminalId, commandId);
  insertCreateReceipt(database, terminalId, commandId);
  database
    .prepare(
      `UPDATE terminal_live_mutations
       SET dispatch_state = 'acknowledged',
         acknowledgement_command_id = command_id,
         acknowledgement_kind = 'process-started', acknowledgement_digest = ?,
         updated_at = ? WHERE command_id = ?`,
    )
    .run(digest, recordedAt, commandId);
};

/**
 * Seeds a live Terminal running at generation 1 after an acknowledged create,
 * through the same constraints the Node's own writes meet.
 */
export const seedRunningLiveTerminal = (
  database: DatabaseSync,
  terminalId: string,
  workspaceId = "workspace_01",
): void => {
  insertLiveIdentity(database, terminalId, workspaceId);
  acknowledgeCreate(database, terminalId);
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'running', revision = 2,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
};

const beginLiveTerminalClose = (
  database: DatabaseSync,
  terminalId: string,
): void => {
  database
    .prepare(
      `UPDATE terminal_live_sessions SET state = 'closing', revision = 3,
        updated_at = ? WHERE terminal_id = ?`,
    )
    .run(recordedAt, terminalId);
};

/**
 * Leaves a native operation prepared, as a Node crash between the prepare
 * and the dispatch does: a close also moves the Terminal to closing. Restart recovery skips it.
 */
export const prepareLiveTerminalOperation = (
  database: DatabaseSync,
  terminalId: string,
  method: "terminal.session.close" | "terminal.session.resize",
): void => {
  const resize = method === "terminal.session.resize";
  database
    .prepare(
      `INSERT INTO terminal_live_mutations(
        command_id, terminal_id, generation, mutation_sequence,
        native_operation_sequence, method, request_digest, effect_phase,
        dispatch_state, controller_epoch, controller_revision,
        resize_columns, resize_rows, created_at, updated_at
      ) VALUES (?, ?, 1, 2, 2, ?, ?, 'native-effect', 'prepared', 1, 1,
        NULLIF(?, 0), NULLIF(?, 0), ?, ?)`,
    )
    .run(
      `command_${method}_${terminalId}`,
      terminalId,
      method,
      digest,
      resize ? 100 : 0,
      resize ? 30 : 0,
      recordedAt,
      recordedAt,
    );
  if (!resize) beginLiveTerminalClose(database, terminalId);
};
