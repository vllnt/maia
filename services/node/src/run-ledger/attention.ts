import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import {
  openQuestionSql,
  pendingApprovalSql,
  type SessionAttentionFacts,
  settledUnreviewedSql,
} from "../session/index.js";

const factsRowSchema = Schema.Struct({
  openQuestion: Schema.Number,
  pendingApproval: Schema.Number,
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
 * One query per Session: its state, an unanswered and unexpired interaction
 * or worker question, a pending worker approval, and an active dispatch whose
 * turn settled while no later turn is pending.
 */
const factsSql = `
SELECT s.session_id AS sessionId, s.state AS state,
  ${openQuestionSql("s.session_id")} AS openQuestion,
  ${pendingApprovalSql("s.session_id")} AS pendingApproval,
  ${settledUnreviewedSql("s.session_id")} AS settledUnreviewed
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
      const row = statement.get(now, now, now, sessionId);
      if (row === undefined) return [];
      const facts = decode(row);
      return [
        [
          facts.sessionId,
          {
            openQuestion: facts.openQuestion === 1,
            pendingApproval: facts.pendingApproval === 1,
            settledUnreviewed: facts.settledUnreviewed === 1,
            state: facts.state,
          },
        ] as const,
      ];
    }),
  );
};
