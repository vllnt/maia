import type { DatabaseSync } from "node:sqlite";

import type { SessionRole } from "@maiaos/protocol";
import { Schema } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import { readSessionLineage } from "../session-guard/index.js";

/**
 * Sessions whose runtime may act with a credential. A Session that is idle,
 * stopping or ended has none that resolves.
 */
const LIVE_STATES = `('interrupted', 'recovering', 'running', 'starting', 'waiting-approval')`;

export type SessionCredentialEndReason =
  "node_restarted" | "replaced" | "runtime_ended";

/** The principal a Session credential resolves to; the Node stamps every field. */
export type SessionPrincipal = {
  readonly credentialId: string;
  readonly depth: number;
  readonly expiresAt: string;
  readonly issuedAt: string;
  readonly projectId: string;
  readonly role: SessionRole;
  readonly sessionId: string;
  readonly workspaceId: string;
};

export type SessionCredentialIssue = {
  readonly credentialDigest: string;
  readonly credentialId: string;
  readonly expiresAt: string;
  readonly sessionId: string;
};

const unavailable = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The Session credential is invalid or unavailable.",
  );

const transact = <TValue>(database: DatabaseSync, write: () => TValue) => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = write();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const revokeSessionActive = (
  database: DatabaseSync,
  input: {
    readonly reason: SessionCredentialEndReason;
    readonly recordedAt: string;
    readonly sessionId: string;
  },
): number =>
  Number(
    database
      .prepare(
        `UPDATE session_credentials
         SET state = 'revoked', end_reason = ?, revoked_at = ?
         WHERE state = 'active' AND session_id = ?`,
      )
      .run(input.reason, input.recordedAt, input.sessionId).changes,
  );

const sessionStateSchema = Schema.Struct({ state: Schema.String });

const requireLaunchableSession = (
  database: DatabaseSync,
  sessionId: string,
): void => {
  const row = database
    .prepare("SELECT state FROM sessions WHERE session_id = ?")
    .get(sessionId);
  if (row === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Session was not found.",
    );
  const { state } = Schema.decodeUnknownSync(sessionStateSchema)(row);
  if (state === "failed" || state === "stopped")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "A Session that has ended gets no credential.",
    );
};

/**
 * Records the digest of a launch's new credential with the Session's role,
 * ending any credential an earlier launch left active. Never stores the
 * credential itself.
 */
export const issueSessionCredential = (
  database: DatabaseSync,
  issue: SessionCredentialIssue,
  recordedAt: string,
): SessionRole =>
  transact(database, () => {
    requireLaunchableSession(database, issue.sessionId);
    revokeSessionActive(database, {
      reason: "replaced",
      recordedAt,
      sessionId: issue.sessionId,
    });
    const { role } = readSessionLineage(database, issue.sessionId);
    database
      .prepare(
        `INSERT INTO session_credentials(
           credential_id, session_id, role, credential_digest, state,
           end_reason, issued_at, expires_at, revoked_at
         ) VALUES (?, ?, ?, ?, 'active', NULL, ?, ?, NULL)`,
      )
      .run(
        issue.credentialId,
        issue.sessionId,
        role,
        issue.credentialDigest,
        recordedAt,
        issue.expiresAt,
      );
    return role;
  });

/** Ends the one credential a closed launch scope minted, if still active. */
export const revokeSessionCredential = (
  database: DatabaseSync,
  credentialId: string,
  recordedAt: string,
): number =>
  Number(
    database
      .prepare(
        `UPDATE session_credentials
         SET state = 'revoked', end_reason = 'runtime_ended', revoked_at = ?
         WHERE state = 'active' AND credential_id = ?`,
      )
      .run(recordedAt, credentialId).changes,
  );

/** Node start: no runtime survived the previous Node, so no credential does. */
export const revokeAllSessionCredentials = (
  database: DatabaseSync,
  recordedAt: string,
): number =>
  Number(
    database
      .prepare(
        `UPDATE session_credentials
         SET state = 'revoked', end_reason = 'node_restarted', revoked_at = ?
         WHERE state = 'active'`,
      )
      .run(recordedAt).changes,
  );

const principalRowSchema = Schema.Struct({
  credentialId: Schema.String,
  depth: Schema.NullOr(Schema.Number),
  expiresAt: Schema.String,
  issuedAt: Schema.String,
  projectId: Schema.String,
  role: Schema.Literals(["orchestrator", "worker"]),
  sessionId: Schema.String,
  workspaceId: Schema.String,
});
const decodePrincipalRow = Schema.decodeUnknownSync(principalRowSchema);

/**
 * The Session principal of an active, unexpired credential whose Session is
 * live. Every other case is the same `authentication_failed`, so a caller
 * learns nothing about why.
 */
export const resolveSessionCredential = (
  database: DatabaseSync,
  credentialDigest: string,
  now: string,
): SessionPrincipal => {
  const row = database
    .prepare(
      `SELECT credentials.credential_id AS credentialId,
         credentials.session_id AS sessionId, credentials.role AS role,
         credentials.issued_at AS issuedAt, credentials.expires_at AS expiresAt,
         sessions.workspace_id AS workspaceId,
         workspaces.project_id AS projectId, lineage.depth AS depth
       FROM session_credentials AS credentials
       JOIN sessions ON sessions.session_id = credentials.session_id
       JOIN workspaces ON workspaces.workspace_id = sessions.workspace_id
       LEFT JOIN session_lineage AS lineage
         ON lineage.session_id = credentials.session_id
       WHERE credentials.credential_digest = ?
         AND credentials.state = 'active'
         AND credentials.expires_at > ?
         AND sessions.state IN ${LIVE_STATES}`,
    )
    .get(credentialDigest, now);
  if (row === undefined) throw unavailable();
  const value = decodePrincipalRow(row);
  return { ...value, depth: value.depth ?? 1 };
};
