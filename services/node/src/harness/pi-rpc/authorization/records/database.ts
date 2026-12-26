import type { DatabaseSync } from "node:sqlite";

import { Option, Schema } from "effect";

import { makeNodeRuntimeError } from "../../../../runtime/errors/index.js";

import type {
  PiRpcAuthorizationState,
  PiRpcOwnerKind,
  PiRpcPermitState,
  PiRpcPermitTerminalReason,
  PiRpcStoredInterpreterVersion,
} from "./contract.js";

export type PiRpcPlanRow = {
  readonly adapterVersion: string;
  readonly closureSha256: string;
  readonly conversationPolicyRevision: string;
  readonly createdAt: string;
  readonly createdAtMs: number;
  readonly entryDevice: number;
  readonly entryInode: number;
  readonly entryPath: string;
  readonly entrySha256: string;
  readonly entrySizeBytes: number;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly integration: "pi-rpc";
  readonly interpreterArchitecture: "arm64" | "x64";
  readonly interpreterDevice: number;
  readonly interpreterInode: number;
  readonly interpreterPath: string;
  readonly interpreterSha256: string;
  readonly interpreterSizeBytes: number;
  readonly interpreterVersion: PiRpcStoredInterpreterVersion;
  readonly ownerKindsJson: string;
  readonly packageRootDevice: number;
  readonly packageRootInode: number;
  readonly packageRootPath: string;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly planJson: string;
  readonly targetAdapter: "pi-rpc";
  readonly vouchPolicyRevision: string;
};

export type PiRpcManifestRow = {
  readonly closureSha256: string;
  readonly excludedBinEntryCount: number;
  readonly fileCount: number;
  readonly manifestBytes: number;
  readonly packageManifestSha256: string;
  readonly packageName: string;
  readonly packageRootDevice: number;
  readonly packageRootInode: number;
  readonly packageRootPath: string;
  readonly packageVersion: string;
  readonly totalBytes: number;
};

const manifestEntryRowSchema = Schema.Struct({
  byteCount: Schema.Number,
  executable: Schema.Number,
  ordinal: Schema.Number,
  relativePath: Schema.String,
  sha256: Schema.String,
});
export type PiRpcManifestEntryRow = typeof manifestEntryRowSchema.Type;

/** A manifest entry of the wrong shape is corrupt storage, as every other persisted manifest fault is. */
const decodeManifestEntryRow = (row: unknown): PiRpcManifestEntryRow =>
  Option.getOrThrowWith(
    Schema.decodeUnknownOption(manifestEntryRowSchema)(row),
    () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted Pi RPC artifact manifest is invalid.",
      ),
  );

export type PiRpcAuthorizationRow = Omit<
  PiRpcPlanRow,
  | "createdAtMs"
  | "expiresAt"
  | "expiresAtMs"
  | "integration"
  | "interpreterVersion"
  | "planBytes"
  | "planJson"
  | "targetAdapter"
> & {
  readonly authorizationRevision: number;
  readonly cleanupUnknownAt: null | string;
  readonly createdAt: string;
  readonly revocationStartedAt: null | string;
  readonly state: PiRpcAuthorizationState;
  readonly terminalizedAt: null | string;
  readonly updatedAt: string;
};

export type PiRpcPermitRow = {
  readonly adapterVersion: string;
  readonly authorizationRevision: number;
  readonly closureSha256: string;
  readonly conversationPolicyRevision: string;
  readonly dispatchingAt: null | string;
  readonly dispatchingAtMs: null | number;
  readonly entrySha256: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly fenceId: string;
  readonly interpreterSha256: string;
  readonly issuedAt: string;
  readonly issuedAtMs: number;
  readonly ownerKind: PiRpcOwnerKind;
  readonly permitId: string;
  readonly processTreeId: null | string;
  readonly runtimeSessionId: string;
  readonly scopeCommandId: string;
  readonly startedAt: null | string;
  readonly startedAtMs: null | number;
  readonly state: PiRpcPermitState;
  readonly terminalAt: null | string;
  readonly terminalAtMs: null | number;
  readonly terminalReason: null | PiRpcPermitTerminalReason;
  readonly vouchPolicyRevision: string;
};

const PLAN_SELECT = `SELECT
  adapter_version AS adapterVersion, closure_sha256 AS closureSha256,
  conversation_policy_revision AS conversationPolicyRevision,
  created_at AS createdAt, created_at_ms AS createdAtMs,
  entry_device AS entryDevice, entry_inode AS entryInode,
  entry_size_bytes AS entrySizeBytes,
  entry_path AS entryPath, entry_sha256 AS entrySha256,
  expires_at AS expiresAt, expires_at_ms AS expiresAtMs,
  integration AS integration,
  interpreter_architecture AS interpreterArchitecture,
  interpreter_device AS interpreterDevice,
  interpreter_inode AS interpreterInode, interpreter_path AS interpreterPath,
  interpreter_sha256 AS interpreterSha256,
  interpreter_size_bytes AS interpreterSizeBytes,
  interpreter_version AS interpreterVersion,
  owner_kinds_json AS ownerKindsJson,
  package_root_device AS packageRootDevice,
  package_root_inode AS packageRootInode,
  package_root_path AS packageRootPath, plan_bytes AS planBytes,
  plan_digest AS planDigest, plan_id AS planId, plan_json AS planJson,
  target_adapter AS targetAdapter, vouch_policy_revision AS vouchPolicyRevision
 FROM pi_rpc_authorization_plans WHERE plan_id = ?`;

const AUTHORIZATION_SELECT = `SELECT
  adapter_version AS adapterVersion,
  authorization_revision AS authorizationRevision,
  cleanup_unknown_at AS cleanupUnknownAt,
  closure_sha256 AS closureSha256,
  conversation_policy_revision AS conversationPolicyRevision,
  created_at AS createdAt, entry_device AS entryDevice,
  entry_inode AS entryInode, entry_path AS entryPath,
  entry_sha256 AS entrySha256, entry_size_bytes AS entrySizeBytes,
  interpreter_architecture AS interpreterArchitecture,
  interpreter_device AS interpreterDevice,
  interpreter_inode AS interpreterInode, interpreter_path AS interpreterPath,
  interpreter_sha256 AS interpreterSha256,
  interpreter_size_bytes AS interpreterSizeBytes,
  owner_kinds_json AS ownerKindsJson,
  package_root_device AS packageRootDevice,
  package_root_inode AS packageRootInode,
  package_root_path AS packageRootPath, plan_digest AS planDigest,
  plan_id AS planId, revocation_started_at AS revocationStartedAt,
  state AS state, terminalized_at AS terminalizedAt,
  updated_at AS updatedAt, vouch_policy_revision AS vouchPolicyRevision
 FROM pi_rpc_authorization_revisions WHERE integration = 'pi-rpc'`;

const PERMIT_SELECT = `SELECT
  adapter_version AS adapterVersion,
  authorization_revision AS authorizationRevision,
  closure_sha256 AS closureSha256,
  conversation_policy_revision AS conversationPolicyRevision,
  dispatching_at AS dispatchingAt, dispatching_at_ms AS dispatchingAtMs,
  entry_sha256 AS entrySha256, expires_at AS expiresAt,
  expires_at_ms AS expiresAtMs, fence_id AS fenceId,
  interpreter_sha256 AS interpreterSha256, issued_at AS issuedAt,
  issued_at_ms AS issuedAtMs, owner_kind AS ownerKind,
  permit_id AS permitId, process_tree_id AS processTreeId,
  runtime_session_id AS runtimeSessionId, scope_command_id AS scopeCommandId,
  started_at AS startedAt, started_at_ms AS startedAtMs, state AS state,
  terminal_at AS terminalAt, terminal_at_ms AS terminalAtMs,
  terminal_reason AS terminalReason,
  vouch_policy_revision AS vouchPolicyRevision
 FROM pi_rpc_authorization_permits WHERE permit_id = ?`;

export const readPiRpcPlanRow = (
  database: DatabaseSync,
  planId: string,
): PiRpcPlanRow | undefined =>
  database.prepare(PLAN_SELECT).get(planId) as PiRpcPlanRow | undefined;

export const readPiRpcManifestRow = (
  database: DatabaseSync,
  closureSha256: string,
): PiRpcManifestRow | undefined =>
  database
    .prepare(
      `SELECT closure_sha256 AS closureSha256,
        excluded_bin_entry_count AS excludedBinEntryCount,
        file_count AS fileCount,
        manifest_bytes AS manifestBytes,
        package_manifest_sha256 AS packageManifestSha256,
        package_name AS packageName,
        package_root_device AS packageRootDevice,
        package_root_inode AS packageRootInode,
        package_root_path AS packageRootPath, package_version AS packageVersion,
        total_bytes AS totalBytes
       FROM pi_rpc_artifact_manifests WHERE closure_sha256 = ?`,
    )
    .get(closureSha256) as PiRpcManifestRow | undefined;

export const readPiRpcManifestEntryRows = (
  database: DatabaseSync,
  closureSha256: string,
): readonly PiRpcManifestEntryRow[] =>
  database
    .prepare(
      `SELECT byte_count AS byteCount, executable AS executable,
        ordinal AS ordinal, relative_path AS relativePath, sha256 AS sha256
       FROM pi_rpc_artifact_manifest_entries WHERE closure_sha256 = ?
       ORDER BY ordinal ASC`,
    )
    .all(closureSha256)
    .map((row) => decodeManifestEntryRow(row));

const readAuthorization = (
  database: DatabaseSync,
  suffix: string,
): PiRpcAuthorizationRow | undefined =>
  database.prepare(`${AUTHORIZATION_SELECT} ${suffix}`).get() as
    PiRpcAuthorizationRow | undefined;

export const readLatestPiRpcAuthorization = (
  database: DatabaseSync,
): PiRpcAuthorizationRow | undefined =>
  readAuthorization(database, "ORDER BY authorization_revision DESC LIMIT 1");

export const readActivePiRpcAuthorization = (
  database: DatabaseSync,
): PiRpcAuthorizationRow | undefined =>
  readAuthorization(database, "AND state = 'active' LIMIT 1");

export const readPiRpcAuthorizationRevision = (
  database: DatabaseSync,
  revision: number,
): PiRpcAuthorizationRow | undefined =>
  database
    .prepare(`${AUTHORIZATION_SELECT} AND authorization_revision = ? LIMIT 1`)
    .get(revision) as PiRpcAuthorizationRow | undefined;

export const readPiRpcPermitRow = (
  database: DatabaseSync,
  permitId: string,
): PiRpcPermitRow | undefined =>
  database.prepare(PERMIT_SELECT).get(permitId) as PiRpcPermitRow | undefined;

export const countPiRpcUnsettledPermits = (
  database: DatabaseSync,
  revision: number,
): number =>
  (
    database
      .prepare(
        `SELECT COUNT(*) AS value FROM pi_rpc_authorization_permits
         WHERE authorization_revision = ?
           AND state IN ('issued', 'dispatching', 'started')`,
      )
      .get(revision) as { readonly value: number }
  ).value;
