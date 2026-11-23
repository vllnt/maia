import type { DatabaseSync } from "node:sqlite";

import {
  MANAGED_PI_WORKER_MAX_HISTORY_BYTES,
  MANAGED_PI_WORKER_MAX_HISTORY_INPUT_BYTES,
  MANAGED_PI_WORKER_MAX_HISTORY_TURNS,
  MANAGED_PI_WORKER_MAX_RESPONSE_BYTES,
  type ManagedPiHistoryTurn,
} from "@maiaos/agent/managed-worker/protocol";
import { type TurnShowResult, turnShowResultSchema } from "@maiaos/protocol";
import { Schema } from "effect";

import { readTurnAttachmentRecords } from "./attachments.js";
import {
  decodeTurnRow,
  readTurn,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "./record.js";

/** The turn with the files it carried, when it carried some. A show reads them, so a lifecycle read never touches their table. */
export const showTurn = (
  database: DatabaseSync,
  turnId: string,
): TurnShowResult => {
  const turn = readTurn(database, turnId);
  const attachments = readTurnAttachmentRecords(database, turnId);
  return turnShowResultSchema.parse({
    method: "turn.show",
    turn: attachments.length === 0 ? turn : { ...turn, attachments },
  });
};

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");
const representableHistoryTurn = (
  inputText: string,
  responseText: null | string,
): ManagedPiHistoryTurn | undefined =>
  inputText.length > 0 &&
  responseText !== null &&
  responseText.length > 0 &&
  utf8Bytes(inputText) <= MANAGED_PI_WORKER_MAX_HISTORY_INPUT_BYTES &&
  utf8Bytes(responseText) <= MANAGED_PI_WORKER_MAX_RESPONSE_BYTES
    ? { inputText, responseText }
    : undefined;

/**
 * A Session's newest completed turns, oldest first, as of `asOf` and, when
 * `throughTurnId` names a turn of the Session, no later than it, so a retried
 * fork reads the turns it first read.
 */
export const listCompletedTurns = (
  database: DatabaseSync,
  input: {
    readonly asOf: string;
    readonly limit: number;
    readonly sessionId: string;
    readonly throughTurnId?: string;
  },
): readonly TurnRow[] =>
  statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ? AND state = 'completed' AND updated_at <= ?
      ${
        input.throughTurnId === undefined
          ? ""
          : `AND sequence <= (SELECT sequence FROM session_turns
              WHERE turn_id = ? AND session_id = ?)`
      }
      ORDER BY sequence DESC LIMIT ?`,
  )
    .all(
      input.sessionId,
      input.asOf,
      ...(input.throughTurnId === undefined
        ? []
        : [input.throughTurnId, input.sessionId]),
      input.limit,
    )
    .map(decodeTurnRow)
    .toReversed();

const forkTurnRowSchema = Schema.Struct({
  id: Schema.String,
  newest: Schema.Number,
});
const decodeForkTurnRow = Schema.decodeUnknownSync(forkTurnRowSchema);

/**
 * The completed turn a fork stops at: the one named, else the Session's newest
 * completed one; none when the Session has no such turn. `newest` says that no
 * turn of any state follows it.
 */
export const readForkTurn = (
  database: DatabaseSync,
  input: { readonly sessionId: string; readonly turnId?: string },
): undefined | { readonly id: string; readonly newest: boolean } => {
  const row = database
    .prepare(
      `SELECT turn.turn_id AS id,
        NOT EXISTS (SELECT 1 FROM session_turns AS later
          WHERE later.session_id = turn.session_id AND later.sequence > turn.sequence) AS newest
      FROM session_turns AS turn
      WHERE turn.session_id = ? AND turn.state = 'completed'
        ${input.turnId === undefined ? "" : "AND turn.turn_id = ?"}
      ORDER BY turn.sequence DESC LIMIT 1`,
    )
    .get(
      input.sessionId,
      ...(input.turnId === undefined ? [] : [input.turnId]),
    );
  if (row === undefined) return undefined;
  const { id, newest } = decodeForkTurnRow(row);
  return { id, newest: newest === 1 };
};

export const listManagedPiHistory = (
  database: DatabaseSync,
  sessionId: string,
): readonly ManagedPiHistoryTurn[] => {
  const rows = statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ? AND state = 'completed'
      ORDER BY sequence DESC LIMIT ?`,
  ).all(sessionId, MANAGED_PI_WORKER_MAX_HISTORY_TURNS);
  return rows.reduce<{
    readonly history: readonly ManagedPiHistoryTurn[];
    readonly stopped: boolean;
  }>(
    (state, value) => {
      if (state.stopped) return state;
      const row = decodeTurnRow(value);
      const turn = representableHistoryTurn(row.inputText, row.responseText);
      if (turn === undefined) return { ...state, stopped: true };
      const history = [turn, ...state.history];
      return utf8Bytes(JSON.stringify(history)) <=
        MANAGED_PI_WORKER_MAX_HISTORY_BYTES
        ? { history, stopped: false }
        : { ...state, stopped: true };
    },
    { history: [], stopped: false },
  ).history;
};
