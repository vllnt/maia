import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type Session,
  SESSION_SCHEMA_VERSION,
  sessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors.js";

export const SESSION_AGGREGATE_TYPE = "session";

const sessionRowSchema = Schema.Struct({
  createdAt: Schema.String,
  id: Schema.String,
  profile: Schema.String,
  projectId: Schema.String,
  revision: Schema.BigInt,
  runtime: Schema.String,
  sequence: Schema.BigInt,
  state: Schema.String,
  updatedAt: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});

export type SessionRow = typeof sessionRowSchema.Type;

const decodeSessionRowValue = Schema.decodeUnknownSync(sessionRowSchema);

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export const sessionSelect = `SELECT sessions.sequence,
  sessions.session_id AS id, sessions.workspace_id AS workspaceId,
  sessions.workspace_revision AS workspaceRevision, sessions.runtime,
  sessions.profile,
  sessions.state, sessions.revision, sessions.created_at AS createdAt,
  sessions.updated_at AS updatedAt, workspaces.project_id AS projectId
  FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id`;

export const decodeSessionRow = (row: unknown): SessionRow =>
  decodeSessionRowValue(row);

export const sessionFromRow = (row: SessionRow): Session =>
  sessionSchema.parse({
    createdAt: row.createdAt,
    id: row.id,
    profile: row.profile,
    projectId: row.projectId,
    revision: row.revision.toString(),
    runtime: row.runtime,
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: row.state,
    updatedAt: row.updatedAt,
    workspaceId: row.workspaceId,
    workspaceRevision: row.workspaceRevision.toString(),
  });

export const readSession = (
  database: DatabaseSync,
  sessionId: string,
): Session => {
  const row = statementWithBigInts(
    database,
    `${sessionSelect} WHERE sessions.session_id = ?`,
  ).get(sessionId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The session was not found.",
    );
  }
  return sessionFromRow(decodeSessionRow(row));
};
