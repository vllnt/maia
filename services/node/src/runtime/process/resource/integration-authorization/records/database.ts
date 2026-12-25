import type { DatabaseSync } from "node:sqlite";

import type {
  AuthorizationRow,
  PermitRow,
  PlanRow,
  VendorIntegration,
} from "./contract.js";
import { requirePlanRowIntegrity } from "./plan-integrity.js";

/** The connection the files of the authorization store take. */
export type AuthorizationDatabase = DatabaseSync;

const PLAN_SELECT_SQL = `SELECT
  adapter_version AS adapterVersion,
  created_at AS createdAt,
  created_at_ms AS createdAtMs,
  executable_path AS executablePath,
  executable_sha256 AS executableSha256,
  expires_at AS expiresAt,
  expires_at_ms AS expiresAtMs,
  integration AS integration,
  owner_kinds_json AS ownerKindsJson,
  plan_bytes AS planBytes,
  plan_digest AS planDigest,
  plan_id AS planId,
  plan_json AS planJson,
  sandbox_policy_revision AS sandboxPolicyRevision,
  target_adapter AS targetAdapter,
  target_count AS targetCount,
  vouch_policy_revision AS vouchPolicyRevision
 FROM integration_authorization_plans
 WHERE plan_id = ?`;

const AUTHORIZATION_SELECT_BASE_SQL = `SELECT
  adapter_version AS adapterVersion,
  authorization_revision AS authorizationRevision,
  created_at AS createdAt,
  executable_path AS executablePath,
  executable_sha256 AS executableSha256,
  integration AS integration,
  owner_kinds_json AS ownerKindsJson,
  plan_digest AS planDigest,
  plan_id AS planId,
  revocation_started_at AS revocationStartedAt,
  sandbox_policy_revision AS sandboxPolicyRevision,
  state AS state,
  vouch_policy_revision AS vouchPolicyRevision
 FROM integration_authorization_revisions
 WHERE integration = ?`;

const PERMIT_SELECT_SQL = `SELECT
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
 WHERE permit_id = ?`;

const UNSETTLED_PERMIT_COUNT_SQL = `SELECT COUNT(*) AS value
  FROM integration_authorization_permits
  WHERE authorization_revision = ?
    AND state IN ('issued', 'dispatching', 'started')`;

const UNSETTLED_OWNER_KIND_PERMIT_COUNT_SQL = `${UNSETTLED_PERMIT_COUNT_SQL}
    AND owner_kind = ?`;

/**
 * Revisions stay unique across integrations so a process-tree revocation by
 * revision never reaches another vendor's trees.
 */
const NEXT_AUTHORIZATION_REVISION_SQL = `SELECT
  COALESCE(MAX(authorization_revision), 0) + 1 AS value
FROM integration_authorization_revisions`;

const MAX_PERMIT_LIFECYCLE_TIMESTAMP_SQL = `SELECT
  MAX(COALESCE(terminal_at_ms, started_at_ms, dispatching_at_ms, issued_at_ms)) AS value
FROM integration_authorization_permits
WHERE authorization_revision = ?`;

const readAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
  conditionSql: string,
): AuthorizationRow | undefined =>
  database
    .prepare(`${AUTHORIZATION_SELECT_BASE_SQL} ${conditionSql}`)
    .get(integration) as AuthorizationRow | undefined;

export const readPlan = (
  database: DatabaseSync,
  planId: string,
): PlanRow | undefined => {
  const row = database.prepare(PLAN_SELECT_SQL).get(planId) as
    PlanRow | undefined;
  if (row === undefined) {
    return undefined;
  }
  return requirePlanRowIntegrity(row);
};

export const latestAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
): AuthorizationRow | undefined =>
  readAuthorization(
    database,
    integration,
    "ORDER BY authorization_revision DESC LIMIT 1",
  );

export const readAuthorizationRevision = (
  database: DatabaseSync,
  integration: VendorIntegration,
  authorizationRevision: number,
): AuthorizationRow | undefined =>
  database
    .prepare(
      `${AUTHORIZATION_SELECT_BASE_SQL}
       AND authorization_revision = ?
       LIMIT 1`,
    )
    .get(integration, authorizationRevision) as AuthorizationRow | undefined;

export const activeAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
): AuthorizationRow | undefined =>
  readAuthorization(database, integration, "AND state = 'active' LIMIT 1");

export const nextAuthorizationRevision = (database: DatabaseSync): number =>
  (
    database.prepare(NEXT_AUTHORIZATION_REVISION_SQL).get() as {
      readonly value: number;
    }
  ).value;

export const readPermit = (
  database: DatabaseSync,
  permitId: string,
): PermitRow | undefined =>
  database.prepare(PERMIT_SELECT_SQL).get(permitId) as PermitRow | undefined;

/** The unsettled permits of a revision; with an owner kind, those a new permit of that kind competes with. */
export const countUnsettledPermits = (
  database: DatabaseSync,
  authorizationRevision: number,
  ownerKind?: string,
): number =>
  (
    database
      .prepare(
        ownerKind === undefined
          ? UNSETTLED_PERMIT_COUNT_SQL
          : UNSETTLED_OWNER_KIND_PERMIT_COUNT_SQL,
      )
      .get(
        authorizationRevision,
        ...(ownerKind === undefined ? [] : [ownerKind]),
      ) as { readonly value: number }
  ).value;

export const maxPermitLifecycleTimestampMs = (
  database: DatabaseSync,
  authorizationRevision: number,
): number | undefined => {
  const row = database
    .prepare(MAX_PERMIT_LIFECYCLE_TIMESTAMP_SQL)
    .get(authorizationRevision) as { readonly value: null | number };
  return row.value ?? undefined;
};
