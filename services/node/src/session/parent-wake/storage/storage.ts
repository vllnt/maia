import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { sessionParentSql } from "../../storage/parent-link/index.js";

/** How a child's turn ended; each one wakes an opted-in parent. */
export type ChildTurnSettledState =
  "completed" | "failed" | "interrupted" | "outcome-unknown";

/**
 * The most wakes one parent has waiting: recorded and not yet queued, or
 * queued and not yet run. The Node records a settle past the cap as `capped`
 * and sends nothing; a waiting wake still reaches the parent, which reads its
 * children then. Half the pending-turn bound of a Session, so a person's turn
 * still fits.
 */
export const MAX_WAITING_CHILD_WAKES = 4;

/** The most pending wakes one pass sends; the next commit runs the next pass. */
export const CHILD_WAKE_BATCH = 16;

const parentRowSchema = Schema.Struct({ parentSessionId: Schema.String });
const decodeParentRow = Schema.decodeUnknownSync(parentRowSchema);
const waitingRowSchema = Schema.Struct({ waiting: Schema.Number });
const decodeWaitingRow = Schema.decodeUnknownSync(waitingRowSchema);

const PARENT_SQL = `SELECT parent.session_id AS parentSessionId FROM sessions
  JOIN sessions AS parent ON parent.session_id = ${sessionParentSql}
  WHERE sessions.session_id = ? AND parent.wake_on_child_settle = 1`;

const WAITING_SQL = `SELECT COUNT(*) AS waiting FROM session_child_wakes w
  LEFT JOIN session_turns t ON t.turn_id = w.wake_turn_id
  WHERE w.parent_session_id = ?
    AND (w.outcome = 'pending' OR (w.outcome = 'delivered' AND t.state = 'queued'))`;

const INSERT_SQL = `INSERT INTO session_child_wakes(
    child_turn_id, child_session_id, parent_session_id, turn_state,
    outcome, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?)`;

/** The parent on this Node that opted in to the child's wakes, if any. */
const optedInParent = (
  database: DatabaseSync,
  childSessionId: string,
): string | undefined => {
  const row = database.prepare(PARENT_SQL).get(childSessionId);
  return row === undefined ? undefined : decodeParentRow(row).parentSessionId;
};

/**
 * Records the wake a child's ended turn owes its parent, in the transaction
 * that ends the turn: nothing when the child has no parent on this Node that
 * opted in, `capped` when the parent already has its most wakes waiting, and
 * `pending` otherwise. A turn ends once, and the child turn keys the row.
 */
export const recordChildWake = (
  database: DatabaseSync,
  input: {
    readonly childSessionId: string;
    readonly childTurnId: string;
    readonly recordedAt: string;
    readonly state: ChildTurnSettledState;
  },
): void => {
  const parentSessionId = optedInParent(database, input.childSessionId);
  if (parentSessionId === undefined) return;
  const { waiting } = decodeWaitingRow(
    database.prepare(WAITING_SQL).get(parentSessionId),
  );
  database
    .prepare(INSERT_SQL)
    .run(
      input.childTurnId,
      input.childSessionId,
      parentSessionId,
      input.state,
      waiting >= MAX_WAITING_CHILD_WAKES ? "capped" : "pending",
      input.recordedAt,
      input.recordedAt,
    );
};

const pendingRowSchema = Schema.Struct({
  childSessionId: Schema.String,
  childTurnId: Schema.String,
  parentSessionId: Schema.String,
  state: Schema.Literals([
    "completed",
    "failed",
    "interrupted",
    "outcome-unknown",
  ]),
});

/** A wake the Node owes a parent and has not queued yet. */
export type PendingChildWake = typeof pendingRowSchema.Type;

const decodePendingRow = Schema.decodeUnknownSync(pendingRowSchema);

/**
 * The oldest pending wakes whose parent can take a turn now (running, not
 * archived, its runtime ready), in the order the turns ended, at most
 * `CHILD_WAKE_BATCH`. A wake for a stopped parent stays pending without
 * holding a place in the batch, and goes once the parent runs again.
 */
export const listPendingChildWakes = (
  database: DatabaseSync,
): readonly PendingChildWake[] =>
  database
    .prepare(
      `SELECT w.child_turn_id AS childTurnId,
        w.child_session_id AS childSessionId,
        w.parent_session_id AS parentSessionId, w.turn_state AS state
      FROM session_child_wakes w
      JOIN sessions parent ON parent.session_id = w.parent_session_id
      WHERE w.outcome = 'pending' AND parent.state = 'running'
        AND parent.archived_at IS NULL
        AND EXISTS (SELECT 1 FROM session_runtime_activations a
          WHERE a.session_id = parent.session_id AND a.status = 'ready')
      ORDER BY w.rowid LIMIT ?`,
    )
    .all(CHILD_WAKE_BATCH)
    .map((row) => decodePendingRow(row));

/** The refusal code of a wake whose parent a person archived before it went. */
export const PARENT_ARCHIVED_CODE = "parent_archived";

/**
 * Refuses the pending wakes of archived parents with `parent_archived`: an
 * archived Session never runs again, so its wakes would wait forever.
 */
export const refuseArchivedParentWakes = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE session_child_wakes SET outcome = 'refused',
        refusal_code = ?, updated_at = ?
      WHERE outcome = 'pending' AND parent_session_id IN (
        SELECT session_id FROM sessions WHERE archived_at IS NOT NULL)`,
    )
    .run(PARENT_ARCHIVED_CODE, recordedAt);
};

const turnRowSchema = Schema.Struct({ turnId: Schema.String });
const decodeTurnRow = Schema.decodeUnknownSync(turnRowSchema);

/** The parent turn a wake's command already queued, if a send got that far. */
export const findChildWakeTurn = (
  database: DatabaseSync,
  input: { readonly commandId: string; readonly parentSessionId: string },
): string | undefined => {
  const row = database
    .prepare(
      `SELECT turn_id AS turnId FROM session_turns
      WHERE session_id = ? AND command_id = ?`,
    )
    .get(input.parentSessionId, input.commandId);
  return row === undefined ? undefined : decodeTurnRow(row).turnId;
};

/** Settles a pending wake: delivered with its parent turn, or refused with the code the queue gave. */
export const settleChildWake = (
  database: DatabaseSync,
  input: {
    readonly childTurnId: string;
    readonly recordedAt: string;
  } & ({ readonly refusalCode: string } | { readonly wakeTurnId: string }),
): void => {
  const delivered = "wakeTurnId" in input;
  database
    .prepare(
      `UPDATE session_child_wakes SET outcome = ?,
        wake_turn_id = NULLIF(?, ''), refusal_code = NULLIF(?, ''),
        updated_at = ?
      WHERE child_turn_id = ? AND outcome = 'pending'`,
    )
    .run(
      delivered ? "delivered" : "refused",
      delivered ? input.wakeTurnId : "",
      delivered ? "" : input.refusalCode.slice(0, 64),
      input.recordedAt,
      input.childTurnId,
    );
};
