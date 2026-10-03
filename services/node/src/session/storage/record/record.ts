import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  agentDefinitionReferenceSchema,
  agentDefinitionSnapshotSchema,
} from "@maiaos/protocol/agent-definition";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  executorFromJson,
  sessionExecutorJsonColumn,
} from "../executor/index.js";
import {
  projectPersistedSession,
  requirePersistedSessionIdentity,
  type StoredSession,
} from "../projection/index.js";

import {
  sessionWorktreeJsonColumn,
  worktreeFromJson,
} from "./worktree-projection.js";

const executorProjection = (
  value: null | string,
): Pick<StoredSession, "executor"> => {
  const executor = executorFromJson(value);
  return executor === undefined ? {} : { executor };
};

const worktreeProjection = (
  value: null | string,
): Pick<StoredSession, "worktree"> => {
  const worktree = worktreeFromJson(value);
  return worktree === undefined ? {} : { worktree };
};

export const SESSION_AGGREGATE_TYPE = "session";

const decodeFailure = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ code: Schema.String, message: Schema.String }),
  ),
);

const failureProjection = (
  value: null | string,
): Pick<StoredSession, "failure"> =>
  value === null ? {} : { failure: decodeFailure(value) };

const sessionRowSchema = Schema.Struct({
  createdAt: Schema.String,
  definitionRefJson: Schema.NullOr(Schema.String),
  executorJson: Schema.NullOr(Schema.String),
  failureJson: Schema.NullOr(Schema.String),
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
  worktreeJson: Schema.NullOr(Schema.String),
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
  (SELECT json_extract(snapshot_json, '$.reference') FROM session_agent_definitions
    WHERE session_id = sessions.session_id) AS definitionRefJson,
  ${sessionExecutorJsonColumn},
  ${sessionWorktreeJsonColumn},
  (SELECT json_object('code', failure_code, 'message', failure_message)
    FROM session_runtime_activations
    WHERE session_id = sessions.session_id AND sessions.state = 'failed'
      AND failure_code IS NOT NULL) AS failureJson,
  sessions.state, sessions.revision, sessions.created_at AS createdAt,
  sessions.updated_at AS updatedAt, workspaces.project_id AS projectId
  FROM sessions
  JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id`;

export const decodeSessionRow = (row: unknown): SessionRow =>
  decodeSessionRowValue(row);

export const sessionFromRow = (row: SessionRow): StoredSession => {
  const identity = requirePersistedSessionIdentity(row);
  return {
    ...projectPersistedSession({
      createdAt: row.createdAt,
      id: row.id,
      ...identity,
      projectId: row.projectId,
      revision: row.revision.toString(),
      schemaVersion: 3,
      state: row.state,
      updatedAt: row.updatedAt,
      workspaceId: row.workspaceId,
      workspaceRevision: row.workspaceRevision.toString(),
    }),
    ...identity,
    ...(row.definitionRefJson === null
      ? {}
      : {
          agentDefinitionRef: agentDefinitionReferenceSchema.parse(
            JSON.parse(row.definitionRefJson),
          ),
        }),
    ...executorProjection(row.executorJson),
    ...failureProjection(row.failureJson),
    ...worktreeProjection(row.worktreeJson),
  };
};

// Node-private access; public Session projections contain the exact pin, not the snapshot.
export const readDefinitionSnapshot = (
  database: DatabaseSync,
  sessionId: string,
) => {
  const row = database
    .prepare(
      "SELECT snapshot_json AS snapshotJson FROM session_agent_definitions WHERE session_id = ?",
    )
    .get(sessionId);
  if (row === undefined) return;
  try {
    const decoded = Schema.decodeUnknownSync(
      Schema.Struct({ snapshotJson: Schema.String }),
    )(row);
    return agentDefinitionSnapshotSchema.parse(
      JSON.parse(decoded.snapshotJson),
    );
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Agent definition snapshot is invalid.",
    );
  }
};

export const readSession = (
  database: DatabaseSync,
  sessionId: string,
): StoredSession => {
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
