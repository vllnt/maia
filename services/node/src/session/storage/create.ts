import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  type Session,
  SESSION_SCHEMA_VERSION,
  type SessionCreateParameters,
  sessionCreateParametersSchema,
  type SessionCreateResult,
  sessionCreateResultSchema,
  sessionSchema,
} from "@maiaos/protocol";
import { Schema } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/codec.js";
import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  commitCommandWithMutation,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal.js";

import { createSessionMailbox } from "./mailbox.js";
import { sessionRuntimeProfile } from "./runtime-profile.js";
import {
  SESSION_AGGREGATE_TYPE,
  statementWithBigInts,
} from "./session-record.js";

type CreateSessionInput = {
  readonly actorId: string;
  readonly parameters: SessionCreateParameters;
  readonly requestDigest: string;
};

const workspaceSnapshotRowSchema = Schema.Struct({
  projectId: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
});
const decodeWorkspaceSnapshotRow = Schema.decodeUnknownSync(
  workspaceSnapshotRowSchema,
);

const newSessionId = (): string =>
  `session_${randomUUID().replaceAll("-", "")}`;

const readWorkspaceSnapshot = (
  database: DatabaseSync,
  workspaceId: string,
): typeof workspaceSnapshotRowSchema.Type => {
  const row = statementWithBigInts(
    database,
    `SELECT project_id AS projectId, revision, state
     FROM workspaces WHERE workspace_id = ?`,
  ).get(workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The workspace was not found.",
    );
  }
  const workspace = decodeWorkspaceSnapshotRow(row);
  if (workspace.state !== "ready") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace is not ready for a session.",
      true,
    );
  }
  return workspace;
};

const makeSession = (
  parameters: SessionCreateParameters,
  workspace: typeof workspaceSnapshotRowSchema.Type,
  recordedAt: string,
): Session =>
  sessionSchema.parse({
    createdAt: recordedAt,
    id: newSessionId(),
    profile: parameters.runtime === "pi" ? "pi-rpc" : "codex",
    projectId: workspace.projectId,
    revision: "1",
    runtime: parameters.runtime,
    schemaVersion: SESSION_SCHEMA_VERSION,
    state: "idle",
    updatedAt: recordedAt,
    workspaceId: parameters.workspaceId,
    workspaceRevision: workspace.revision.toString(),
  });

const makeSessionCreateCommand = (input: {
  readonly command: CreateSessionInput;
  readonly session: Session;
}): PersistedCommand => ({
  actorId: input.command.actorId,
  aggregateId: input.session.id,
  aggregateType: SESSION_AGGREGATE_TYPE,
  commandId: input.command.parameters.commandId,
  eventPayloadJson: JSON.stringify({
    projectId: input.session.projectId,
    ...sessionRuntimeProfile(input.session),
    workspaceId: input.session.workspaceId,
    workspaceRevision: input.session.workspaceRevision,
  }),
  eventType: "session.created",
  expectedRevision: 0n,
  method: "session.create",
  requestDigest: input.command.requestDigest,
  resultJson: JSON.stringify(input.session),
  targetId: input.session.id,
  targetType: SESSION_AGGREGATE_TYPE,
});

const requireUnchangedWorkspace = (
  database: DatabaseSync,
  session: Session,
): void => {
  const workspace = readWorkspaceSnapshot(database, session.workspaceId);
  if (
    workspace.projectId !== session.projectId ||
    workspace.revision.toString() !== session.workspaceRevision
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The workspace changed before the session was created.",
      true,
    );
  }
};

const insertSession = (database: DatabaseSync, session: Session): void => {
  database
    .prepare(
      `INSERT INTO sessions(
        session_id, workspace_id, workspace_revision, runtime, profile, state,
        revision, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      session.id,
      session.workspaceId,
      BigInt(session.workspaceRevision),
      session.runtime,
      sessionRuntimeProfile(session).profile,
      session.state,
      BigInt(session.revision),
      session.createdAt,
      session.updatedAt,
    );
};

const decodePersistedSessionCreate = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => {
  try {
    return sessionCreateResultSchema.parse({
      delivery: result.duplicate ? "duplicate" : "new",
      method: "session.create",
      receipt: commandReceiptFromPersisted(commandId, result),
      session: sessionSchema.parse(JSON.parse(result.resultJson)),
    });
  } catch (error) {
    if (error instanceof NodeRuntimeError) throw error;
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted session creation result is invalid.",
    );
  }
};

const persistSessionAndMailbox = (
  database: DatabaseSync,
  session: Session,
  recordedAt: string,
): void => {
  requireUnchangedWorkspace(database, session);
  insertSession(database, session);
  createSessionMailbox(database, {
    recordedAt,
    sessionId: session.id,
    workspaceId: session.workspaceId,
  });
};

export const createSession = (
  database: DatabaseSync,
  input: CreateSessionInput,
  recordedAt: string,
): SessionCreateResult => {
  const parameters = sessionCreateParametersSchema.parse(input.parameters);
  const existing = findPersistedCommand(database, {
    actorId: input.actorId,
    commandId: parameters.commandId,
    method: "session.create",
    requestDigest: input.requestDigest,
  });
  if (existing !== undefined) {
    return decodePersistedSessionCreate(parameters.commandId, existing);
  }
  const workspace = readWorkspaceSnapshot(database, parameters.workspaceId);
  const session = makeSession(parameters, workspace, recordedAt);
  const result = commitCommandWithMutation({
    database,
    input: makeSessionCreateCommand({ command: input, session }),
    mutate: () => {
      persistSessionAndMailbox(database, session, recordedAt);
    },
    recordedAt,
  });
  return decodePersistedSessionCreate(parameters.commandId, result);
};

export const sessionCreateResultFromCommand = (
  commandId: string,
  result: PersistedCommandResult,
): SessionCreateResult => decodePersistedSessionCreate(commandId, result);
