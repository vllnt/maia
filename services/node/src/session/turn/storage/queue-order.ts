import type { DatabaseSync, StatementSync } from "node:sqlite";

import { Schema } from "effect";

const decodeSequence = Schema.decodeUnknownSync(
  Schema.Struct({ sequence: Schema.BigInt }),
);
const decodePlace = Schema.decodeUnknownSync(
  Schema.Struct({ sequence: Schema.BigInt, sessionId: Schema.String }),
);
const decodeTurnId = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.String }),
);

/** A sequence reads as BigInt, as every other reader of the column takes it. */
const sequenceStatement = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

/**
 * Puts one queued turn first in its Session's queue, inside the caller's open
 * transaction. Every reader takes queued turns in `sequence` order, so the
 * turn takes the lowest sequence the queue holds and each turn that stood
 * ahead takes the next one up. The queue keeps the same set of sequences, so
 * no turn outside it changes place and the order the others had stays. The
 * turn first steps aside to a negative sequence, each turn ahead then takes
 * the place freed behind it, from the last one forward, and the turn takes
 * the first place.
 */
export const moveTurnToQueueFront = (
  database: DatabaseSync,
  turnId: string,
): void => {
  const row = decodePlace(
    sequenceStatement(
      database,
      `SELECT sequence, session_id AS sessionId FROM session_turns
       WHERE turn_id = ?`,
    ).get(turnId),
  );
  const ahead = sequenceStatement(
    database,
    `SELECT sequence FROM session_turns
     WHERE session_id = ? AND state = 'queued' AND sequence < ?
     ORDER BY sequence`,
  )
    .all(row.sessionId, row.sequence)
    .map((found) => decodeSequence(found).sequence);
  const place = database.prepare(
    "UPDATE session_turns SET sequence = ? WHERE sequence = ?",
  );
  place.run(-row.sequence, row.sequence);
  const first = ahead.reduceRight((freed, sequence) => {
    place.run(freed, sequence);
    return sequence;
  }, row.sequence);
  place.run(first, -row.sequence);
};

/** The Session's running turn. A dispatching turn is not running yet, so it takes no steer and no interrupt. */
export const readRunningTurnId = (
  database: DatabaseSync,
  sessionId: string,
): string | undefined => {
  const found = database
    .prepare(
      `SELECT turn_id AS id FROM session_turns
       WHERE session_id = ? AND state = 'running'`,
    )
    .get(sessionId);
  return found === undefined ? undefined : decodeTurnId(found).id;
};
