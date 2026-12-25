import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import type {
  PiRpcAuthorizationProjection,
  PiRpcCommandInput,
  PiRpcPolicyRevisionSnapshot,
  PiRpcReplayResult,
} from "./records/index.js";
import {
  countPiRpcUnsettledPermits,
  type PiRpcAuthorizationRow,
  type PiRpcPlanRow,
  readActivePiRpcAuthorization,
  readLatestPiRpcAuthorization,
  readPiRpcAuthorizationRevision,
  readPiRpcPlanRow,
} from "./records/index.js";
import { compactPiRpcTerminalPermits } from "./records/index.js";
import {
  requirePiRpcIdentifier,
  requirePiRpcRevision,
  requirePiRpcTimestampMs,
} from "./records/index.js";
import {
  projectPiRpcAuthorization,
  projectPiRpcPlan,
} from "./records/index.js";
import { withPiRpcReplay } from "./records/index.js";

type ApplyResult = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly method: "integration.apply.pi-rpc";
  readonly recordedAt: string;
};

type BeginRemovalResult = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: "integration.remove.pi-rpc";
  readonly recordedAt: string;
};

type SettleRemovalResult = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly method: "integration.remove.settle.pi-rpc";
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

const validatePolicy = (
  policy: PiRpcPolicyRevisionSnapshot,
): PiRpcPolicyRevisionSnapshot => ({
  adapterVersion: requirePiRpcRevision(
    policy.adapterVersion,
    "The Pi RPC adapter version",
  ),
  conversationPolicyRevision: requirePiRpcRevision(
    policy.conversationPolicyRevision,
    "The Pi RPC conversation policy revision",
  ),
  vouchPolicyRevision: requirePiRpcRevision(
    policy.vouchPolicyRevision,
    "The Pi RPC vouch policy revision",
  ),
});

const assertPolicyMatchesPlan = (
  policy: PiRpcPolicyRevisionSnapshot,
  plan: PiRpcPlanRow,
): void => {
  if (
    policy.adapterVersion === plan.adapterVersion &&
    policy.conversationPolicyRevision === plan.conversationPolicyRevision &&
    policy.vouchPolicyRevision === plan.vouchPolicyRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC integration plan policy revision is stale.",
    true,
  );
};

const requireApplyPlan = (
  database: DatabaseSync,
  planId: string,
  recordedAtMs: number,
): PiRpcPlanRow => {
  const plan = readPiRpcPlanRow(
    database,
    requirePiRpcIdentifier(planId, "The Pi RPC plan identifier"),
  );
  if (plan === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Pi RPC integration plan was not found.",
    );
  if (recordedAtMs < plan.createdAtMs || recordedAtMs >= plan.expiresAtMs)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC integration plan is expired or temporally invalid.",
      true,
    );
  // A plan an earlier release stored names the Node.js it ran on; a plan
  // becomes an authorization when it names the Node.js this release runs on.
  if (plan.interpreterVersion !== "24.24.0")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC integration plan names another Node.js version; plan again.",
      true,
    );
  return plan;
};

const assertAuthorizationReplaceable = (
  database: DatabaseSync,
  latest: PiRpcAuthorizationRow | undefined,
): void => {
  if (latest?.state === "cleanup_unknown" || latest?.state === "revoking")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The previous Pi RPC authorization is revoking or cleanup_unknown.",
      true,
    );
  if (
    latest?.state === "active" &&
    countPiRpcUnsettledPermits(database, latest.authorizationRevision) > 0
  )
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC authorization has unsettled process permits.",
      true,
    );
};

const replaceAuthorization = (
  database: DatabaseSync,
  latest: PiRpcAuthorizationRow,
  context: { readonly nextRevision: number; readonly recordedAt: string },
): void => {
  database
    .prepare(
      `UPDATE pi_rpc_authorization_revisions
       SET state = 'replaced', replaced_by_revision = ?, updated_at = ?
       WHERE authorization_revision = ?`,
    )
    .run(
      context.nextRevision,
      context.recordedAt,
      latest.authorizationRevision,
    );
};

type InsertAuthorizationContext = {
  readonly plan: PiRpcPlanRow;
  readonly recordedAt: string;
  readonly revision: number;
};

const authorizationInsertValues = ({
  plan,
  recordedAt,
  revision,
}: InsertAuthorizationContext): readonly (number | string)[] => [
  revision,
  plan.planId,
  plan.planDigest,
  plan.interpreterPath,
  plan.interpreterDevice,
  plan.interpreterInode,
  plan.interpreterSizeBytes,
  plan.interpreterSha256,
  plan.interpreterArchitecture,
  plan.entryPath,
  plan.entryDevice,
  plan.entryInode,
  plan.entrySizeBytes,
  plan.entrySha256,
  plan.packageRootPath,
  plan.packageRootDevice,
  plan.packageRootInode,
  plan.closureSha256,
  plan.adapterVersion,
  plan.ownerKindsJson,
  plan.conversationPolicyRevision,
  plan.vouchPolicyRevision,
  recordedAt,
  recordedAt,
];

const insertAuthorization = (
  database: DatabaseSync,
  context: InsertAuthorizationContext,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_revisions(
        authorization_revision, integration, state, plan_id, plan_digest,
        interpreter_path, interpreter_device, interpreter_inode,
        interpreter_size_bytes, interpreter_sha256, interpreter_architecture,
        entry_path, entry_device, entry_inode, entry_size_bytes, entry_sha256,
        package_root_path, package_root_device,
        package_root_inode, closure_sha256, adapter_version, owner_kinds_json,
        conversation_policy_revision, vouch_policy_revision, created_at,
        updated_at
      ) VALUES (?, 'pi-rpc', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(...authorizationInsertValues(context));
};

const projectAuthorizationRevision = (
  database: DatabaseSync,
  revision: number,
): PiRpcAuthorizationProjection => {
  const inserted = readPiRpcAuthorizationRevision(database, revision);
  if (inserted !== undefined)
    return projectPiRpcAuthorization(database, inserted);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC authorization revision was not persisted.",
  );
};

type AppliedAuthorizationContext = {
  readonly latest?: PiRpcAuthorizationRow;
  readonly plan: PiRpcPlanRow;
  readonly recordedAt: string;
};

const persistAppliedAuthorization = (
  database: DatabaseSync,
  context: AppliedAuthorizationContext,
): number => {
  const { latest, plan, recordedAt } = context;
  const revision = (latest?.authorizationRevision ?? 0) + 1;
  if (latest?.state === "active")
    replaceAuthorization(database, latest, {
      nextRevision: revision,
      recordedAt,
    });
  insertAuthorization(database, { plan, recordedAt, revision });
  return revision;
};

const applyAuthorization = (
  database: DatabaseSync,
  input: PiRpcCommandInput & {
    readonly planId: string;
    readonly policy: PiRpcPolicyRevisionSnapshot;
  },
): ApplyResult => {
  const recordedAtMs = requirePiRpcTimestampMs(
    input.recordedAt,
    "The Pi RPC apply timestamp",
  );
  const plan = requireApplyPlan(database, input.planId, recordedAtMs);
  projectPiRpcPlan(database, plan);
  assertPolicyMatchesPlan(validatePolicy(input.policy), plan);
  const latest = readLatestPiRpcAuthorization(database);
  assertAuthorizationReplaceable(database, latest);
  const nextRevision = persistAppliedAuthorization(database, {
    plan,
    recordedAt: input.recordedAt,
    ...(latest === undefined ? {} : { latest }),
  });
  return {
    authorization: projectAuthorizationRevision(database, nextRevision),
    method: "integration.apply.pi-rpc",
    recordedAt: input.recordedAt,
  };
};

type ApplyInput = PiRpcCommandInput & {
  readonly onNewResult?: (result: ApplyResult) => void;
  readonly planId: string;
  readonly policy: PiRpcPolicyRevisionSnapshot;
};

export const applyPiRpcIntegrationAuthorization = (
  database: DatabaseSync,
  input: ApplyInput,
): PiRpcReplayResult<ApplyResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.apply.pi-rpc" },
    input.onNewResult === undefined
      ? () => applyAuthorization(database, input)
      : {
          onNewResult: input.onNewResult,
          run: () => applyAuthorization(database, input),
        },
  );

const requireActiveAuthorization = (
  database: DatabaseSync,
): PiRpcAuthorizationRow => {
  const active = readActivePiRpcAuthorization(database);
  if (active !== undefined) return active;
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Pi RPC integration authorization is not active.",
  );
};

const invalidateIssuedPermits = (
  database: DatabaseSync,
  context: {
    readonly recordedAt: string;
    readonly recordedAtMs: number;
    readonly revision: number;
  },
): number =>
  Number(
    database
      .prepare(
        `UPDATE pi_rpc_authorization_permits
         SET state = 'terminal', terminal_at = ?, terminal_at_ms = ?,
           terminal_reason = 'revoked_before_start'
         WHERE authorization_revision = ? AND state = 'issued'`,
      )
      .run(context.recordedAt, context.recordedAtMs, context.revision).changes,
  );

const requireRemovalTiming = (
  active: PiRpcAuthorizationRow,
  recordedAt: string,
): number => {
  const recordedAtMs = requirePiRpcTimestampMs(
    recordedAt,
    "The Pi RPC remove timestamp",
  );
  const authorizationAtMs = requirePiRpcTimestampMs(
    active.createdAt,
    "The Pi RPC authorization timestamp",
  );
  if (recordedAtMs >= authorizationAtMs) return recordedAtMs;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC remove timestamp is not monotonic.",
  );
};

const markAuthorizationRevoking = (
  database: DatabaseSync,
  active: PiRpcAuthorizationRow,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE pi_rpc_authorization_revisions
       SET state = 'revoking', revocation_started_at = ?, updated_at = ?
       WHERE authorization_revision = ?`,
    )
    .run(recordedAt, recordedAt, active.authorizationRevision);
};

const readProjectedAuthorization = (
  database: DatabaseSync,
  revision: number,
): PiRpcAuthorizationProjection => {
  const row = readPiRpcAuthorizationRevision(database, revision);
  if (row !== undefined) return projectPiRpcAuthorization(database, row);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC authorization revision could not be read.",
  );
};

const beginRemoval = (
  database: DatabaseSync,
  input: PiRpcCommandInput,
): BeginRemovalResult => {
  const active = requireActiveAuthorization(database);
  const recordedAtMs = requireRemovalTiming(active, input.recordedAt);
  markAuthorizationRevoking(database, active, input.recordedAt);
  const invalidatedIssuedPermits = invalidateIssuedPermits(database, {
    recordedAt: input.recordedAt,
    recordedAtMs,
    revision: active.authorizationRevision,
  });
  compactPiRpcTerminalPermits(database, recordedAtMs);
  return {
    authorization: readProjectedAuthorization(
      database,
      active.authorizationRevision,
    ),
    invalidatedIssuedPermits,
    method: "integration.remove.pi-rpc",
    recordedAt: input.recordedAt,
  };
};

type BeginRemovalInput = PiRpcCommandInput & {
  readonly onNewResult?: (result: BeginRemovalResult) => void;
};

export const beginPiRpcIntegrationRevocation = (
  database: DatabaseSync,
  input: BeginRemovalInput,
): PiRpcReplayResult<BeginRemovalResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.remove.pi-rpc" },
    input.onNewResult === undefined
      ? () => beginRemoval(database, input)
      : {
          onNewResult: input.onNewResult,
          run: () => beginRemoval(database, input),
        },
  );

const readRevokingAuthorization = (
  database: DatabaseSync,
): PiRpcAuthorizationRow => {
  const latest = readLatestPiRpcAuthorization(database);
  if (latest?.state === "revoking") return latest;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC authorization is not revoking.",
  );
};

type RemovalOutcome = "cleanup_unknown" | "revoked";

const requireRevocablePermits = (
  database: DatabaseSync,
  authorization: PiRpcAuthorizationRow,
  outcome: RemovalOutcome,
): number => {
  const remaining = countPiRpcUnsettledPermits(
    database,
    authorization.authorizationRevision,
  );
  if (outcome !== "revoked" || remaining === 0) return remaining;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC authorization still has unsettled permits.",
    true,
  );
};

const requireRemovalSettlement = (
  database: DatabaseSync,
  authorization: PiRpcAuthorizationRow,
  input: PiRpcCommandInput & { readonly outcome: RemovalOutcome },
): number => {
  const remaining = requireRevocablePermits(
    database,
    authorization,
    input.outcome,
  );
  const recordedAtMs = requirePiRpcTimestampMs(
    input.recordedAt,
    "The Pi RPC revocation settlement timestamp",
  );
  const startedAt = authorization.revocationStartedAt;
  if (
    startedAt !== null &&
    recordedAtMs >=
      requirePiRpcTimestampMs(startedAt, "The Pi RPC revocation timestamp")
  )
    return remaining;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC revocation settlement timestamp is not monotonic.",
  );
};

const updateRemovalOutcome = (
  database: DatabaseSync,
  authorization: PiRpcAuthorizationRow,
  input: PiRpcCommandInput & { readonly outcome: RemovalOutcome },
): void => {
  const assignments =
    input.outcome === "revoked"
      ? "state = 'revoked', terminalized_at = ?, cleanup_unknown_at = NULL"
      : "state = 'cleanup_unknown', terminalized_at = NULL, cleanup_unknown_at = ?";
  database
    .prepare(
      `UPDATE pi_rpc_authorization_revisions SET ${assignments}, updated_at = ?
       WHERE authorization_revision = ?`,
    )
    .run(
      input.recordedAt,
      input.recordedAt,
      authorization.authorizationRevision,
    );
};

const settleRemoval = (
  database: DatabaseSync,
  input: PiRpcCommandInput & {
    readonly outcome: RemovalOutcome;
  },
): SettleRemovalResult => {
  const authorization = readRevokingAuthorization(database);
  const remaining = requireRemovalSettlement(database, authorization, input);
  updateRemovalOutcome(database, authorization, input);
  const projection = readProjectedAuthorization(
    database,
    authorization.authorizationRevision,
  );
  return {
    authorization: projection,
    method: "integration.remove.settle.pi-rpc",
    recordedAt: input.recordedAt,
    remainingUnsettledPermits: remaining,
  };
};

export const settlePiRpcIntegrationRevocation = (
  database: DatabaseSync,
  input: PiRpcCommandInput & {
    readonly outcome: RemovalOutcome;
  },
): PiRpcReplayResult<SettleRemovalResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.remove.settle.pi-rpc" },
    () => settleRemoval(database, input),
  );

export type ShownPiRpcIntegration =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: PiRpcAuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    };

export const showPiRpcIntegrationAuthorization = (
  database: DatabaseSync,
): ShownPiRpcIntegration => {
  const latest = readLatestPiRpcAuthorization(database);
  if (latest === undefined) return undefined;
  const unsettled = countPiRpcUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  return {
    activeUnsettledPermits: latest.state === "active" ? unsettled : 0,
    authorization: projectPiRpcAuthorization(database, latest),
    revokingUnsettledPermits:
      latest.state === "revoking" || latest.state === "cleanup_unknown"
        ? unsettled
        : 0,
  };
};
