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

/** Where a turn list ends: through a turn, or before it. */
export type TurnListEnd =
  { readonly beforeTurnId: string } | { readonly throughTurnId: string };

const turnOf = (end: TurnListEnd): string =>
  "beforeTurnId" in end ? end.beforeTurnId : end.throughTurnId;

const endClause = (end: TurnListEnd | undefined): string =>
  end === undefined
    ? ""
    : `AND sequence ${"beforeTurnId" in end ? "<" : "<="} (SELECT sequence
        FROM session_turns WHERE turn_id = ? AND session_id = ?)`;

/**
 * A Session's newest completed turns, oldest first, as of `asOf` and, when
 * `end` names a turn of the Session, no later than it (or before it), so a
 * retried fork reads the turns it first read.
 */
export const listCompletedTurns = (
  database: DatabaseSync,
  input: {
    readonly asOf: string;
    readonly end?: TurnListEnd;
    readonly limit: number;
    readonly sessionId: string;
  },
): readonly TurnRow[] => {
  const { asOf, end, limit, sessionId } = input;
  const endTurnId = end === undefined ? [] : [turnOf(end), sessionId];
  return statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ? AND state = 'completed' AND updated_at <= ?
      ${endClause(end)} ORDER BY sequence DESC LIMIT ?`,
  )
    .all(sessionId, asOf, ...endTurnId, limit)
    .map(decodeTurnRow)
    .toReversed();
};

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

const resendTurnRowSchema = Schema.Struct({
  id: Schema.String,
  inputText: Schema.String,
  sentFiles: Schema.Number,
});
const decodeResendTurnRow = Schema.decodeUnknownSync(resendTurnRowSchema);

/**
 * The turn a fork resends: a turn of the Session that settled, whether it
 * completed, failed, stopped at an interrupt or ended with an unknown outcome, with
 * its prompt and whether it sent files; none when the Session has no such turn.
 */
export const readResendTurn = (
  database: DatabaseSync,
  input: { readonly sessionId: string; readonly turnId: string },
):
  | undefined
  | {
      readonly id: string;
      readonly inputText: string;
      readonly sentFiles: boolean;
    } => {
  const row = database
    .prepare(
      `SELECT turn_id AS id, input_text AS inputText,
        EXISTS (SELECT 1 FROM session_turn_attachments AS files
          WHERE files.turn_id = session_turns.turn_id) AS sentFiles
      FROM session_turns
      WHERE session_id = ? AND turn_id = ?
        AND state IN ('completed', 'failed', 'interrupted', 'outcome-unknown')`,
    )
    .get(input.sessionId, input.turnId);
  if (row === undefined) return undefined;
  const { sentFiles, ...turn } = decodeResendTurnRow(row);
  return { ...turn, sentFiles: sentFiles === 1 };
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
