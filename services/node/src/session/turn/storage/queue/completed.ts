import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { HANDOFF_FROM_SQL } from "../../../handoff/index.js";

/** Where a turn list ends: through a turn, or before it. */
export type TurnListEnd =
  { readonly beforeTurnId: string } | { readonly throughTurnId: string };

const turnOf = (end: TurnListEnd): string =>
  "beforeTurnId" in end ? end.beforeTurnId : end.throughTurnId;

const endClause = (end: TurnListEnd | undefined): string =>
  end === undefined
    ? ""
    : `AND t.sequence ${"beforeTurnId" in end ? "<" : "<="} (SELECT sequence
        FROM session_turns WHERE turn_id = ? AND session_id = ?)`;

const completedTurnSchema = Schema.Struct({
  handoffFrom: Schema.NullOr(Schema.String),
  inputText: Schema.String,
  responseText: Schema.NullOr(Schema.String),
});
const decodeCompletedTurn = Schema.decodeUnknownSync(completedTurnSchema);

type CompletedTurnsInput = {
  readonly asOf: string;
  /** Excludes turns completed at or after a runtime's start, including timestamp ties. */
  readonly beforeSessionRevision?: string;
  readonly end?: TurnListEnd;
  readonly limit: number;
  readonly sessionId: string;
};

/**
 * A Session's newest completed turns, oldest first, as of `asOf` and, when
 * `end` names a turn of the Session, no later than it (or before it), so a
 * retried fork reads the turns it first read. It reads the text a fork hands
 * off and no more, so a turn send reads it without the turn record.
 */
export const listCompletedTurns = (
  database: DatabaseSync,
  input: CompletedTurnsInput,
): readonly (typeof completedTurnSchema.Type)[] => {
  const { asOf, beforeSessionRevision, end, limit, sessionId } = input;
  const endTurnId = end === undefined ? [] : [turnOf(end), sessionId];
  return database
    .prepare(
      `SELECT t.input_text AS inputText, t.response_text AS responseText,
        ${HANDOFF_FROM_SQL} AS handoffFrom
      FROM session_turns AS t LEFT JOIN sessions AS s USING (session_id)
      WHERE t.session_id = ? AND t.state = 'completed' AND t.updated_at <= ?
      ${beforeSessionRevision === undefined ? "" : "AND t.session_revision < ?"}
      ${endClause(end)} ORDER BY t.sequence DESC LIMIT ?`,
    )
    .all(
      sessionId,
      asOf,
      ...(beforeSessionRevision === undefined ? [] : [beforeSessionRevision]),
      ...endTurnId,
      limit,
    )
    .map((row) => decodeCompletedTurn(row))
    .toReversed();
};
