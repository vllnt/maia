import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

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

const completedTurnSchema = Schema.Struct({
  inputText: Schema.String,
  responseText: Schema.NullOr(Schema.String),
});
const decodeCompletedTurn = Schema.decodeUnknownSync(completedTurnSchema);

/**
 * A Session's newest completed turns, oldest first, as of `asOf` and, when
 * `end` names a turn of the Session, no later than it (or before it), so a
 * retried fork reads the turns it first read. It reads the text a fork hands
 * off and no more, so a turn send reads it without the turn record.
 */
export const listCompletedTurns = (
  database: DatabaseSync,
  input: {
    readonly asOf: string;
    readonly end?: TurnListEnd;
    readonly limit: number;
    readonly sessionId: string;
  },
): readonly (typeof completedTurnSchema.Type)[] => {
  const { asOf, end, limit, sessionId } = input;
  const endTurnId = end === undefined ? [] : [turnOf(end), sessionId];
  return database
    .prepare(
      `SELECT input_text AS inputText, response_text AS responseText
      FROM session_turns
      WHERE session_id = ? AND state = 'completed' AND updated_at <= ?
      ${endClause(end)} ORDER BY sequence DESC LIMIT ?`,
    )
    .all(sessionId, asOf, ...endTurnId, limit)
    .map((row) => decodeCompletedTurn(row))
    .toReversed();
};
