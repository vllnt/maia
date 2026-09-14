import type { DatabaseSync } from "node:sqlite";

import {
  type SessionListParameters,
  sessionListParametersSchema,
  type SessionListResult,
  sessionListResultSchema,
  type SessionShowResult,
  sessionShowResultSchema,
} from "@maiaos/protocol";

import { projectStoredSession } from "./persisted-session.js";
import {
  decodeSessionRow,
  readSession,
  sessionFromRow,
  sessionSelect,
  statementWithBigInts,
} from "./session-record.js";

export const listSessions = (
  database: DatabaseSync,
  rawParameters: SessionListParameters,
): SessionListResult => {
  const parameters = sessionListParametersSchema.parse(rawParameters);
  const rows = statementWithBigInts(
    database,
    `${sessionSelect}
     WHERE workspaces.project_id = ? AND sessions.sequence > ?
     ORDER BY sessions.sequence LIMIT ?`,
  )
    .all(
      parameters.projectId,
      BigInt(parameters.afterCursor),
      parameters.limit + 1,
    )
    .map(decodeSessionRow);
  const visible = rows.slice(0, parameters.limit);
  const last = visible.at(-1);
  return sessionListResultSchema.parse({
    items: visible.map((row) => projectStoredSession(sessionFromRow(row))),
    method: "session.list",
    ...(rows.length > parameters.limit && last !== undefined
      ? { nextCursor: last.sequence.toString() }
      : {}),
  });
};

export const showSession = (
  database: DatabaseSync,
  sessionId: string,
): SessionShowResult =>
  sessionShowResultSchema.parse({
    method: "session.show",
    session: projectStoredSession(readSession(database, sessionId)),
  });
