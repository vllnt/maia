import { storedRowDecoder } from "../../../../storage/row/index.js";
import { makeNodeRuntimeError } from "../../../errors/index.js";

import type { AuthorizationDatabase } from "./records/index.js";
import { type PermitProjection, permitRowSchema } from "./records/index.js";
import {
  MAX_UNSETTLED_PER_AUTHORIZATION,
  parseAuthorizationRevision,
} from "./records/index.js";
import { projectPermit } from "./records/index.js";

const decodePermitRow = storedRowDecoder(permitRowSchema, {
  key: "sequence",
  table: "integration_authorization_permits",
});

const LIST_REVOKING_WORK_SQL = `SELECT
  adapter_version AS adapterVersion,
  authorization_revision AS authorizationRevision,
  dispatching_at AS dispatchingAt,
  dispatching_at_ms AS dispatchingAtMs,
  executable_sha256 AS executableSha256,
  expires_at AS expiresAt,
  expires_at_ms AS expiresAtMs,
  fence_id AS fenceId,
  integration AS integration,
  issued_at AS issuedAt,
  issued_at_ms AS issuedAtMs,
  owner_kind AS ownerKind,
  permit_id AS permitId,
  containment_json AS containmentJson,
  process_tree_id AS processTreeId,
  sandbox_policy_revision AS sandboxPolicyRevision,
  scope_command_id AS scopeCommandId,
  scope_session_id AS scopeSessionId,
  started_at AS startedAt,
  started_at_ms AS startedAtMs,
  state AS state,
  terminal_at AS terminalAt,
  terminal_at_ms AS terminalAtMs,
  terminal_reason AS terminalReason,
  vouch_policy_revision AS vouchPolicyRevision
 FROM integration_authorization_permits
 WHERE authorization_revision = ?
   AND state IN ('dispatching', 'started')
 ORDER BY sequence ASC`;

const LIST_UNSETTLED_PERMITS_SQL = `SELECT
  adapter_version AS adapterVersion,
  authorization_revision AS authorizationRevision,
  dispatching_at AS dispatchingAt,
  dispatching_at_ms AS dispatchingAtMs,
  executable_sha256 AS executableSha256,
  expires_at AS expiresAt,
  expires_at_ms AS expiresAtMs,
  fence_id AS fenceId,
  integration AS integration,
  issued_at AS issuedAt,
  issued_at_ms AS issuedAtMs,
  owner_kind AS ownerKind,
  permit_id AS permitId,
  containment_json AS containmentJson,
  process_tree_id AS processTreeId,
  sandbox_policy_revision AS sandboxPolicyRevision,
  scope_command_id AS scopeCommandId,
  scope_session_id AS scopeSessionId,
  started_at AS startedAt,
  started_at_ms AS startedAtMs,
  state AS state,
  terminal_at AS terminalAt,
  terminal_at_ms AS terminalAtMs,
  terminal_reason AS terminalReason,
  vouch_policy_revision AS vouchPolicyRevision
 FROM integration_authorization_permits
 WHERE authorization_revision = ?
   AND state IN ('issued', 'dispatching', 'started')
 ORDER BY sequence ASC
 LIMIT ?`;

/** Revisions stay unique across integrations, so this read serves every vendor. */
export const listCodexRevokingPermitWork = (
  database: AuthorizationDatabase,
  authorizationRevision: string,
): readonly PermitProjection[] => {
  const parsedRevision = parseAuthorizationRevision(authorizationRevision);
  const rows = database.prepare(LIST_REVOKING_WORK_SQL).all(parsedRevision);
  return rows.map((row) => projectPermit(decodePermitRow(row)));
};

export const listUnsettledPermits = (
  database: AuthorizationDatabase,
  authorizationRevision: string,
  limit: number = MAX_UNSETTLED_PER_AUTHORIZATION,
): readonly PermitProjection[] => {
  const parsedRevision = parseAuthorizationRevision(authorizationRevision);
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw makeNodeRuntimeError(
      "storage_failed",
      "The unsettled permit query limit is invalid.",
    );
  }
  const boundedLimit = Math.min(limit, MAX_UNSETTLED_PER_AUTHORIZATION);
  const rows = database
    .prepare(LIST_UNSETTLED_PERMITS_SQL)
    .all(parsedRevision, boundedLimit);
  return rows.map((row) => projectPermit(decodePermitRow(row)));
};

export const listCodexUnsettledPermits = listUnsettledPermits;
