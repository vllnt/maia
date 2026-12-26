import type { Session, Turn } from "@maiaos/protocol";

import { requirePersonWhilePaused } from "../../../../../goal/index.js";
import { makeNodeRuntimeError } from "../../../../../runtime/errors/index.js";
import type { PersistedCommand } from "../../../../../storage/journal/index.js";
import { markSessionActivity } from "../../../../activity/index.js";
import type { StoredSession } from "../../../../storage/projection/index.js";
import { defaultSessionTitle } from "../../../../storage/record/index.js";
import { consumeUsageLimit } from "../../../../usage-limit/index.js";
import {
  moveTurnToQueueFront,
  readRunningTurnId,
} from "../../lifecycle/index.js";
import {
  insertTurnAttachments,
  type PreparedTurnAttachment,
} from "../../record/index.js";

import { requirePendingCapacity, requireReadySession } from "./admission.js";
import type { SendDatabase } from "./database.js";
import type { SendTurnInput } from "./input.js";

/** An untitled Session takes its title from its first turn; this runs before the turn row exists. */
const titleFromFirstTurn = (database: SendDatabase, turn: Turn): void => {
  const title = defaultSessionTitle(turn.input.text);
  if (title === undefined) return;
  database
    .prepare(
      `UPDATE sessions SET title = ?1 WHERE session_id = ?2 AND title IS NULL
       AND NOT EXISTS (SELECT 1 FROM session_turns WHERE session_id = ?2)`,
    )
    .run(title, turn.sessionId);
};

/** Every turn's one insert; a pause a person confirmed admits that person's turns alone (D-364). */
export const insertTurn = (
  database: SendDatabase,
  turn: Turn,
  command: { readonly actorId: string; readonly commandId: string },
): void => {
  requirePersonWhilePaused(database, {
    actorId: command.actorId,
    sessionId: turn.sessionId,
  });
  titleFromFirstTurn(database, turn);
  database
    .prepare(
      `INSERT INTO session_turns(
        turn_id, session_id, command_id, state, input_text, revision,
        session_revision, created_at, updated_at
      ) VALUES (?, ?, ?, 'queued', ?, 1, ?, ?, ?)`,
    )
    .run(
      turn.id,
      turn.sessionId,
      command.commandId,
      turn.input.text,
      BigInt(turn.sessionRevision),
      turn.createdAt,
      turn.updatedAt,
    );
  markSessionActivity(database, turn.sessionId, turn.createdAt);
};

export const advanceSessionRevision = (
  database: SendDatabase,
  session: Session,
  turn: Turn,
): void => {
  const result = database
    .prepare(
      `UPDATE sessions SET revision = ?, updated_at = ?
       WHERE session_id = ? AND state IN ('recovering', 'running', 'starting')
         AND revision = ?`,
    )
    .run(
      BigInt(turn.sessionRevision),
      turn.updatedAt,
      session.id,
      BigInt(session.revision),
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The session changed before the turn was accepted.",
      true,
    );
  }
};

export type CommitTurnSendContext = {
  readonly authorize?: (command: PersistedCommand) => void;
  readonly database: SendDatabase;
  readonly files: readonly PreparedTurnAttachment[];
  readonly input: SendTurnInput;
  readonly recordedAt: string;
  readonly session: StoredSession;
  readonly turn: Turn;
};

/**
 * Rechecks every precondition inside the transaction that inserts the turn.
 * A turn sent with `delivery: "now"` then goes first in the queue.
 */
export const insertQueuedTurn = (context: CommitTurnSendContext): void => {
  const sourceTurnId = context.input.usageLimitTurnId;
  requireReadySession(context.database, context.input, context.recordedAt);
  requirePendingCapacity(context.database, context.session.id, sourceTurnId);
  insertTurn(context.database, context.turn, {
    actorId: context.input.actorId,
    commandId: context.input.parameters.commandId,
  });
  insertTurnAttachments(context.database, context.turn, context.files);
  if (sourceTurnId === undefined) {
    context.database
      .prepare(
        "DELETE FROM session_usage_limits WHERE session_id = ? AND retry_at IS NULL",
      )
      .run(context.session.id);
  } else {
    consumeUsageLimit(context.database, {
      now: context.recordedAt,
      sessionId: context.session.id,
      sourceTurnId,
      turnId: context.turn.id,
    });
  }
  advanceSessionRevision(context.database, context.session, context.turn);
  if (context.input.parameters.delivery === "now" || sourceTurnId !== undefined)
    moveTurnToQueueFront(context.database, context.turn.id);
};

/**
 * The running turn a `delivery: "now"` send interrupts, read under the write
 * permit that also commits the send, so no turn starts or ends between the two.
 */
export const interruptedTurnId = (
  database: SendDatabase,
  input: SendTurnInput,
): string | undefined =>
  input.parameters.delivery === "now" && input.interruptRunning === true
    ? readRunningTurnId(database, input.parameters.sessionId)
    : undefined;
