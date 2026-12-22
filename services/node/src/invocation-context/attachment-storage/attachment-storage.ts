import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import {
  type InvocationSessionAttachment,
  type InvocationSessionAttachmentIssue,
  invocationSessionAttachmentIssueSchema,
  invocationSessionAttachmentSchema,
} from "@maiaos/protocol/invocation-context-candidate";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

const attachmentRowSchema = Schema.Struct({
  allowedActionsJson: Schema.String,
  attachmentId: Schema.String,
  expiresAt: Schema.String,
  issuedAt: Schema.String,
  processOwnerId: Schema.String,
  revision: Schema.BigInt,
  sessionId: Schema.String,
  state: Schema.String,
  workspaceId: Schema.String,
});
const decodeAttachmentRow = Schema.decodeUnknownSync(attachmentRowSchema);
const actionsSchema = Schema.Array(Schema.String);
const decodeActions = Schema.decodeUnknownSync(actionsSchema);

const attachmentProjection = (row: unknown): InvocationSessionAttachment => {
  const value = decodeAttachmentRow(row);
  return invocationSessionAttachmentSchema.parse({
    allowedActions: decodeActions(JSON.parse(value.allowedActionsJson)),
    attachmentId: value.attachmentId,
    expiresAt: value.expiresAt,
    issuedAt: value.issuedAt,
    processOwnerId: value.processOwnerId,
    revision: value.revision.toString(),
    schemaVersion: "maia.invocation-context/v1",
    sessionId: value.sessionId,
    state: value.state,
    workspaceId: value.workspaceId,
  });
};

const selectAttachment = (
  database: DatabaseSync,
  where: string,
  value: string,
): unknown =>
  statementWithBigInts(
    database,
    `SELECT attachment_id AS attachmentId, session_id AS sessionId,
      workspace_id AS workspaceId, process_owner_id AS processOwnerId,
      allowed_actions_json AS allowedActionsJson, state, revision,
      issued_at AS issuedAt, expires_at AS expiresAt
     FROM invocation_session_attachments WHERE ${where}`,
  ).get(value);

const requireSessionWorkspace = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId: string,
): void => {
  const row = database
    .prepare(
      `SELECT session_id FROM sessions
       WHERE session_id = ? AND workspace_id = ?
         AND state IN ('starting', 'running', 'waiting-approval', 'recovering')`,
    )
    .get(sessionId, workspaceId);
  if (row !== undefined) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Session is not active in the requested Workspace.",
    true,
  );
};

const requireResolvedSessionWorkspace = (
  database: DatabaseSync,
  sessionId: string,
  workspaceId: string,
): void => {
  try {
    requireSessionWorkspace(database, sessionId, workspaceId);
  } catch {
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Invocation attachment is invalid or unavailable.",
    );
  }
};

const insertAttachment = (input: {
  readonly attachmentId: string;
  readonly database: DatabaseSync;
  readonly issue: InvocationSessionAttachmentIssue;
  readonly recordedAt: string;
}): void => {
  input.database
    .prepare(
      `INSERT INTO invocation_session_attachments(
        attachment_id, session_id, workspace_id, process_owner_id,
        credential_digest, allowed_actions_json, state, revision, issued_at,
        expires_at, revoked_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, NULL, ?, ?)`,
    )
    .run(
      input.attachmentId,
      input.issue.sessionId,
      input.issue.workspaceId,
      input.issue.processOwnerId,
      input.issue.credentialDigest,
      JSON.stringify(input.issue.allowedActions),
      input.recordedAt,
      input.issue.expiresAt,
      input.recordedAt,
      input.recordedAt,
    );
};

export const issueInvocationSessionAttachment = (
  database: DatabaseSync,
  rawIssue: InvocationSessionAttachmentIssue,
  recordedAt: string,
): InvocationSessionAttachment => {
  const issue = invocationSessionAttachmentIssueSchema.parse(rawIssue);
  requireSessionWorkspace(database, issue.sessionId, issue.workspaceId);
  const attachmentId = `attachment_${randomUUID().replaceAll("-", "")}`;
  try {
    insertAttachment({ attachmentId, database, issue, recordedAt });
  } catch {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Session or process owner already has an active attachment.",
      true,
    );
  }
  const row = selectAttachment(database, "attachment_id = ?", attachmentId);
  if (row !== undefined) return attachmentProjection(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The issued Invocation attachment is missing.",
  );
};

export const resolveInvocationSessionAttachment = (
  database: DatabaseSync,
  credentialDigest: string,
  recordedAt: string,
): InvocationSessionAttachment => {
  expireInvocationSessionAttachments(database, recordedAt);
  const row = selectAttachment(
    database,
    "credential_digest = ? AND state = 'active'",
    credentialDigest,
  );
  if (row !== undefined) {
    const attachment = attachmentProjection(row);
    requireResolvedSessionWorkspace(
      database,
      attachment.sessionId,
      attachment.workspaceId,
    );
    return attachment;
  }
  throw makeNodeRuntimeError(
    "authentication_failed",
    "The Invocation attachment is invalid or unavailable.",
  );
};

type RevokeAttachmentInput = {
  readonly attachmentId: string;
  readonly database: DatabaseSync;
  readonly expectedRevision: string;
  readonly recordedAt: string;
};

const writeRevocation = (input: RevokeAttachmentInput): number =>
  Number(
    input.database
      .prepare(
        `UPDATE invocation_session_attachments
         SET state = 'revoked', revision = revision + 1, revoked_at = ?,
           updated_at = ?
         WHERE attachment_id = ? AND revision = ? AND state = 'active'`,
      )
      .run(
        input.recordedAt,
        input.recordedAt,
        input.attachmentId,
        BigInt(input.expectedRevision),
      ).changes,
  );

export const revokeInvocationSessionAttachment = (
  input: RevokeAttachmentInput,
): InvocationSessionAttachment => {
  const result = writeRevocation(input);
  if (result !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Invocation attachment changed before revocation.",
      true,
    );
  }
  const row = selectAttachment(
    input.database,
    "attachment_id = ?",
    input.attachmentId,
  );
  if (row !== undefined) return attachmentProjection(row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The revoked Invocation attachment is missing.",
  );
};

export const expireInvocationSessionAttachments = (
  database: DatabaseSync,
  recordedAt: string,
): number =>
  Number(
    database
      .prepare(
        `UPDATE invocation_session_attachments
         SET state = 'expired', revision = revision + 1, revoked_at = ?,
           updated_at = ?
         WHERE state = 'active' AND expires_at <= ?`,
      )
      .run(recordedAt, recordedAt, recordedAt).changes,
  );

export const revokeActiveInvocationSessionAttachments = (
  database: DatabaseSync,
  recordedAt: string,
): number =>
  Number(
    database
      .prepare(
        `UPDATE invocation_session_attachments
         SET state = 'revoked', revision = revision + 1, revoked_at = ?,
           updated_at = ?
         WHERE state = 'active'`,
      )
      .run(recordedAt, recordedAt).changes,
  );
