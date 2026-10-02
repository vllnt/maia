import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import type { SessionAttentionFacts } from "../session/index.js";

const factsRowSchema = Schema.Struct({
  openQuestion: Schema.Number,
  sessionId: Schema.String,
  settledUnreviewed: Schema.Number,
  state: Schema.Literals([
    "idle",
    "starting",
    "running",
    "waiting-approval",
    "interrupted",
    "recovering",
    "stopping",
    "stopped",
    "failed",
  ]),
});

/**
 * One query per Session: its state, an unanswered and unexpired interaction,
 * and an active dispatch whose turn settled while no later turn is pending.
 */
const factsSql = `
SELECT s.session_id AS sessionId, s.state AS state,
  EXISTS (
    SELECT 1 FROM interactions i
    WHERE i.session_id = s.session_id
      AND (i.expires_at IS NULL OR i.expires_at > ?)
      AND NOT EXISTS (
        SELECT 1 FROM interaction_resolutions r
        WHERE r.interaction_id = i.interaction_id
      )
  ) AS openQuestion,
  EXISTS (
    SELECT 1 FROM run_ledger_dispatches d
    JOIN session_turns t ON t.turn_id = d.turn_id
    WHERE d.session_id = s.session_id AND d.state = 'active'
      AND t.state NOT IN ('queued', 'dispatching', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM session_turns pending
        WHERE pending.session_id = s.session_id
          AND pending.state IN ('queued', 'dispatching', 'running')
      )
  ) AS settledUnreviewed
FROM sessions s WHERE s.session_id = ?`;

export const readSessionAttentionFacts = (
  database: DatabaseSync,
  sessionIds: readonly string[],
  now: string,
): ReadonlyMap<string, SessionAttentionFacts> => {
  const statement = database.prepare(factsSql);
  const decode = Schema.decodeUnknownSync(factsRowSchema);
  return new Map(
    sessionIds.flatMap((sessionId) => {
      const row = statement.get(now, sessionId);
      if (row === undefined) return [];
      const facts = decode(row);
      return [
        [
          facts.sessionId,
          {
            openQuestion: facts.openQuestion === 1,
            settledUnreviewed: facts.settledUnreviewed === 1,
            state: facts.state,
          },
        ] as const,
      ];
    }),
  );
};
