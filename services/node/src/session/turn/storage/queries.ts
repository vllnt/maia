import type { DatabaseSync } from "node:sqlite";

import {
  MANAGED_PI_WORKER_MAX_HISTORY_BYTES,
  MANAGED_PI_WORKER_MAX_HISTORY_INPUT_BYTES,
  MANAGED_PI_WORKER_MAX_HISTORY_TURNS,
  MANAGED_PI_WORKER_MAX_RESPONSE_BYTES,
  type ManagedPiHistoryTurn,
} from "@maiaos/agent/managed-worker/protocol";
import { type TurnShowResult, turnShowResultSchema } from "@maiaos/protocol";

import {
  decodeTurnRow,
  readTurn,
  statementWithBigInts,
  type TurnRow,
  turnSelect,
} from "./record.js";

export const showTurn = (
  database: DatabaseSync,
  turnId: string,
): TurnShowResult =>
  turnShowResultSchema.parse({
    method: "turn.show",
    turn: readTurn(database, turnId),
  });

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

/** A Session's newest completed turns, oldest first, as of `asOf`, so a retried fork reads the turns it first read. */
export const listCompletedTurns = (
  database: DatabaseSync,
  input: {
    readonly asOf: string;
    readonly limit: number;
    readonly sessionId: string;
  },
): readonly TurnRow[] =>
  statementWithBigInts(
    database,
    `${turnSelect} WHERE session_id = ? AND state = 'completed' AND updated_at <= ?
      ORDER BY sequence DESC LIMIT ?`,
  )
    .all(input.sessionId, input.asOf, input.limit)
    .map(decodeTurnRow)
    .toReversed();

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
