import type { DatabaseSync } from "node:sqlite";

import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { storedRowDecoder } from "../../../storage/row/index.js";

import type {
  PiRpcCommandInput,
  PiRpcOwnerKind,
  PiRpcPermitProjection,
  PiRpcPermitTerminalReason,
  PiRpcPolicyRevisionSnapshot,
  PiRpcReplayResult,
} from "./records/index.js";
import {
  countPiRpcUnsettledPermits,
  type PiRpcAuthorizationRow,
  type PiRpcPermitRow,
  readActivePiRpcAuthorization,
  readPiRpcAuthorizationRevision,
  readPiRpcPermitRow,
} from "./records/index.js";
import { compactPiRpcTerminalPermits } from "./records/index.js";
import {
  PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION,
  PI_RPC_PERMIT_TTL_MS,
  plusPiRpcMilliseconds,
  requirePiRpcDigest,
  requirePiRpcIdentifier,
  requirePiRpcRevision,
  requirePiRpcTimestampMs,
} from "./records/index.js";
import {
  projectPiRpcAuthorization,
  projectPiRpcPermit,
} from "./records/index.js";
import { withPiRpcReplay } from "./records/index.js";

const unsettledPermitRowSchema = Schema.Struct({ permitId: Schema.String });
const decodeUnsettledPermitRow = storedRowDecoder(unsettledPermitRowSchema, {
  key: "sequence",
  table: "pi_rpc_authorization_permits",
});

type PermitIdentity = {
  readonly authorizationRevision: string;
  readonly closureSha256: string;
  readonly entrySha256: string;
  readonly interpreterSha256: string;
  readonly policy: PiRpcPolicyRevisionSnapshot;
};

type IssueInput = PiRpcCommandInput &
  PermitIdentity & {
    readonly fenceId: string;
    readonly ownerKind: PiRpcOwnerKind;
    readonly permitId: string;
    readonly runtimeSessionId: string;
    readonly scopeCommandId: string;
  };

type PermitMutationResult = {
  readonly method:
    | "integration.permit.dispatch.pi-rpc"
    | "integration.permit.issue.pi-rpc"
    | "integration.permit.settle.pi-rpc"
    | "integration.permit.start.pi-rpc";
  readonly permit: PiRpcPermitProjection;
  readonly recordedAt: string;
};

type PermitResultContext = {
  readonly method: PermitMutationResult["method"];
  readonly permitId: string;
  readonly recordedAt: string;
};

const UPDATE_AUTHORIZATION_CLEANUP_UNKNOWN_SQL = `UPDATE pi_rpc_authorization_revisions
  SET state = 'cleanup_unknown',
      revocation_started_at = COALESCE(revocation_started_at, ?),
      terminalized_at = NULL,
      cleanup_unknown_at = ?,
      updated_at = ?
  WHERE authorization_revision = ?
    AND state IN ('active', 'revoking')`;

const permitMutationResult = (
  database: DatabaseSync,
  context: PermitResultContext,
): PermitMutationResult => ({
  method: context.method,
  permit: projectPiRpcPermit(readPermitOrThrow(database, context.permitId)),
  recordedAt: context.recordedAt,
});

const parseRevision = (value: string): number => {
  if (!/^[1-9][0-9]{0,15}$/u.test(value))
    throw makeNodeRuntimeError(
      "storage_failed",
      "The Pi RPC authorization revision is invalid.",
    );
  const parsed = Number(value);
  if (Number.isSafeInteger(parsed)) return parsed;
  throw makeNodeRuntimeError(
    "storage_failed",
    "The Pi RPC authorization revision is invalid.",
  );
};

const requirePolicyMatch = (
  policy: PiRpcPolicyRevisionSnapshot,
  authorization: PiRpcAuthorizationRow,
): void => {
  if (
    requirePiRpcRevision(
      policy.adapterVersion,
      "The Pi RPC adapter version",
    ) === authorization.adapterVersion &&
    requirePiRpcRevision(
      policy.conversationPolicyRevision,
      "The Pi RPC conversation policy revision",
    ) === authorization.conversationPolicyRevision &&
    requirePiRpcRevision(
      policy.vouchPolicyRevision,
      "The Pi RPC vouch policy revision",
    ) === authorization.vouchPolicyRevision
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit policy revision is stale.",
    true,
  );
};

const requireIdentityMatch = (
  identity: PermitIdentity,
  authorization: PiRpcAuthorizationRow,
): void => {
  if (
    requirePiRpcDigest(identity.closureSha256, "The Pi RPC closure digest") ===
      authorization.closureSha256 &&
    requirePiRpcDigest(identity.entrySha256, "The Pi RPC entry digest") ===
      authorization.entrySha256 &&
    requirePiRpcDigest(
      identity.interpreterSha256,
      "The Pi RPC interpreter digest",
    ) === authorization.interpreterSha256
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit artifact identity is stale.",
    true,
  );
};

const requireActiveIdentity = (
  database: DatabaseSync,
  identity: PermitIdentity,
): PiRpcAuthorizationRow => {
  const revision = parseRevision(identity.authorizationRevision);
  const authorization = readActivePiRpcAuthorization(database);
  if (authorization?.authorizationRevision !== revision)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC authorization revision is not active.",
      true,
    );
  projectPiRpcAuthorization(database, authorization);
  requirePolicyMatch(identity.policy, authorization);
  requireIdentityMatch(identity, authorization);
  return authorization;
};

const permitIdentity = (permit: PiRpcPermitRow): PermitIdentity => ({
  authorizationRevision: permit.authorizationRevision.toString(),
  closureSha256: permit.closureSha256,
  entrySha256: permit.entrySha256,
  interpreterSha256: permit.interpreterSha256,
  policy: {
    adapterVersion: permit.adapterVersion,
    conversationPolicyRevision: permit.conversationPolicyRevision,
    vouchPolicyRevision: permit.vouchPolicyRevision,
  },
});

const requirePermitAuthorization = (
  database: DatabaseSync,
  permit: PiRpcPermitRow,
): PiRpcAuthorizationRow => {
  const authorization = readPiRpcAuthorizationRevision(
    database,
    permit.authorizationRevision,
  );
  if (authorization === undefined)
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Pi RPC permit authorization is missing.",
    );
  projectPiRpcAuthorization(database, authorization);
  const identity = permitIdentity(permit);
  try {
    requirePolicyMatch(identity.policy, authorization);
    requireIdentityMatch(identity, authorization);
  } catch {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted Pi RPC permit identity is invalid.",
    );
  }
  return authorization;
};

const readPermitOrThrow = (
  database: DatabaseSync,
  permitId: string,
): PiRpcPermitRow => {
  const permit = readPiRpcPermitRow(
    database,
    requirePiRpcIdentifier(permitId, "The Pi RPC permit identifier"),
  );
  if (permit !== undefined) {
    requirePermitAuthorization(database, permit);
    return permit;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Pi RPC process permit was not found.",
  );
};

type IssuePersistence = {
  readonly authorizationRevision: number;
  readonly input: IssueInput;
  readonly issuedAtMs: number;
};

const issuePermitValues = (
  context: IssuePersistence,
): readonly (number | string)[] => {
  const { authorizationRevision, input, issuedAtMs } = context;
  return [
    requirePiRpcIdentifier(input.permitId, "The Pi RPC permit identifier"),
    authorizationRevision,
    input.ownerKind,
    requirePiRpcIdentifier(input.scopeCommandId, "The Pi RPC permit scope"),
    requirePiRpcIdentifier(
      input.runtimeSessionId,
      "The Pi RPC runtime session identifier",
    ),
    input.interpreterSha256,
    input.entrySha256,
    input.closureSha256,
    input.policy.adapterVersion,
    input.policy.conversationPolicyRevision,
    input.policy.vouchPolicyRevision,
    requirePiRpcIdentifier(input.fenceId, "The Pi RPC permit fence"),
    input.recordedAt,
    issuedAtMs,
    plusPiRpcMilliseconds(input.recordedAt, PI_RPC_PERMIT_TTL_MS),
    issuedAtMs + PI_RPC_PERMIT_TTL_MS,
  ];
};

const insertIssuedPermit = (
  database: DatabaseSync,
  context: IssuePersistence,
): void => {
  database
    .prepare(
      `INSERT INTO pi_rpc_authorization_permits(
        permit_id, integration, authorization_revision, owner_kind,
        scope_command_id, runtime_session_id, interpreter_sha256,
        entry_sha256, closure_sha256, adapter_version,
        conversation_policy_revision, vouch_policy_revision, fence_id, state,
        issued_at, issued_at_ms, expires_at, expires_at_ms
      ) VALUES (?, 'pi-rpc', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        'issued', ?, ?, ?, ?)`,
    )
    .run(...issuePermitValues(context));
};

const requireIssueTiming = (
  authorization: PiRpcAuthorizationRow,
  recordedAt: string,
): number => {
  const issuedAtMs = requirePiRpcTimestampMs(
    recordedAt,
    "The Pi RPC permit timestamp",
  );
  const authorizedAtMs = requirePiRpcTimestampMs(
    authorization.createdAt,
    "The Pi RPC authorization timestamp",
  );
  if (issuedAtMs >= authorizedAtMs) return issuedAtMs;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit timestamp precedes its authorization.",
    true,
  );
};

const requireIssueCapacity = (
  database: DatabaseSync,
  authorization: PiRpcAuthorizationRow,
): void => {
  if (
    countPiRpcUnsettledPermits(database, authorization.authorizationRevision) <
    PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC authorization has reached its unsettled permit limit.",
    true,
  );
};

const requireAuthorizedOwner = (
  database: DatabaseSync,
  authorization: PiRpcAuthorizationRow,
  ownerKind: PiRpcOwnerKind,
): void => {
  if (
    projectPiRpcAuthorization(database, authorization).ownerKinds.includes(
      ownerKind,
    )
  )
    return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit owner is not authorized.",
    true,
  );
};

const issuePermit = (
  database: DatabaseSync,
  input: IssueInput,
): PermitMutationResult => {
  const authorization = requireActiveIdentity(database, input);
  requireIssueCapacity(database, authorization);
  requireAuthorizedOwner(database, authorization, input.ownerKind);
  const issuedAtMs = requireIssueTiming(authorization, input.recordedAt);
  compactPiRpcTerminalPermits(database, issuedAtMs);
  insertIssuedPermit(database, {
    authorizationRevision: authorization.authorizationRevision,
    input,
    issuedAtMs,
  });
  return permitMutationResult(database, {
    method: "integration.permit.issue.pi-rpc",
    permitId: input.permitId,
    recordedAt: input.recordedAt,
  });
};

export const issuePiRpcIntegrationPermit = (
  database: DatabaseSync,
  input: IssueInput,
): PiRpcReplayResult<PermitMutationResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.permit.issue.pi-rpc" },
    () => issuePermit(database, input),
  );

type PermitCommand = PiRpcCommandInput & {
  readonly permitId: string;
};

const requirePermitTiming = (
  permit: PiRpcPermitRow,
  recordedAt: string,
): number => {
  const recordedAtMs = requirePiRpcTimestampMs(
    recordedAt,
    "The Pi RPC permit lifecycle timestamp",
  );
  if (recordedAtMs >= permit.issuedAtMs && recordedAtMs < permit.expiresAtMs)
    return recordedAtMs;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC process permit expired or its timestamp is invalid.",
    true,
  );
};

const dispatchPermit = (
  database: DatabaseSync,
  input: PermitCommand,
): PermitMutationResult => {
  const permit = readPermitOrThrow(database, input.permitId);
  if (permit.state !== "issued")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC process permit is not issued.",
      true,
    );
  requireActiveIdentity(database, permitIdentity(permit));
  const recordedAtMs = requirePermitTiming(permit, input.recordedAt);
  database
    .prepare(
      `UPDATE pi_rpc_authorization_permits
       SET state = 'dispatching', dispatching_at = ?, dispatching_at_ms = ?
       WHERE permit_id = ?`,
    )
    .run(input.recordedAt, recordedAtMs, permit.permitId);
  return permitMutationResult(database, {
    method: "integration.permit.dispatch.pi-rpc",
    permitId: permit.permitId,
    recordedAt: input.recordedAt,
  });
};

export const dispatchPiRpcIntegrationPermit = (
  database: DatabaseSync,
  input: PermitCommand,
): PiRpcReplayResult<PermitMutationResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.permit.dispatch.pi-rpc" },
    () => dispatchPermit(database, input),
  );

type StartInput = PermitCommand & {
  readonly identity: PermitIdentity;
  readonly processTreeId: string;
};

const requireStartAuthorization = (
  database: DatabaseSync,
  permit: PiRpcPermitRow,
  identity: PermitIdentity,
): void => {
  const active = requireActiveIdentity(database, identity);
  if (active.authorizationRevision === permit.authorizationRevision) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit authorization revision is stale.",
    true,
  );
};

const markPermitStarted = (
  database: DatabaseSync,
  permit: PiRpcPermitRow,
  input: StartInput,
): void => {
  const recordedAtMs = requirePermitTiming(permit, input.recordedAt);
  database
    .prepare(
      `UPDATE pi_rpc_authorization_permits
       SET state = 'started', started_at = ?, started_at_ms = ?,
         process_tree_id = ? WHERE permit_id = ?`,
    )
    .run(
      input.recordedAt,
      recordedAtMs,
      requirePiRpcIdentifier(input.processTreeId, "The Pi RPC process tree"),
      permit.permitId,
    );
};

const startPermit = (
  database: DatabaseSync,
  input: StartInput,
): PermitMutationResult => {
  const permit = readPermitOrThrow(database, input.permitId);
  if (permit.state !== "dispatching")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC process permit is not dispatching.",
      true,
    );
  requireStartAuthorization(database, permit, input.identity);
  markPermitStarted(database, permit, input);
  return permitMutationResult(database, {
    method: "integration.permit.start.pi-rpc",
    permitId: permit.permitId,
    recordedAt: input.recordedAt,
  });
};

export const startPiRpcIntegrationPermit = (
  database: DatabaseSync,
  input: StartInput,
): PiRpcReplayResult<PermitMutationResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.permit.start.pi-rpc" },
    () => startPermit(database, input),
  );

type SettleInput = PermitCommand & {
  readonly reason: PiRpcPermitTerminalReason;
};

const terminalReasons = new Set<PiRpcPermitTerminalReason>([
  "cleanup_unknown",
  "completed",
  "expired",
  "failed",
  "revoked_after_start",
  "revoked_before_start",
  "stale_policy",
  "stale_revision",
]);

const requireTerminalReason = (
  reason: PiRpcPermitTerminalReason,
): PiRpcPermitTerminalReason => {
  if (terminalReasons.has(reason)) return reason;
  throw makeNodeRuntimeError(
    "storage_failed",
    "The Pi RPC permit terminal reason is invalid.",
  );
};

const requireSettlementTiming = (
  permit: PiRpcPermitRow,
  recordedAt: string,
): number => {
  const recordedAtMs = requirePiRpcTimestampMs(
    recordedAt,
    "The Pi RPC permit settlement timestamp",
  );
  const latestAtMs =
    permit.startedAtMs ?? permit.dispatchingAtMs ?? permit.issuedAtMs;
  if (recordedAtMs >= latestAtMs) return recordedAtMs;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC permit settlement timestamp is not monotonic.",
  );
};

const markPermitTerminal = (
  database: DatabaseSync,
  permit: PiRpcPermitRow,
  input: SettleInput,
): number => {
  const recordedAtMs = requireSettlementTiming(permit, input.recordedAt);
  database
    .prepare(
      `UPDATE pi_rpc_authorization_permits
       SET state = 'terminal', terminal_at = ?, terminal_at_ms = ?,
         terminal_reason = ? WHERE permit_id = ?`,
    )
    .run(
      input.recordedAt,
      recordedAtMs,
      requireTerminalReason(input.reason),
      permit.permitId,
    );
  return recordedAtMs;
};

const cleanupFenceBaseline = (authorization: PiRpcAuthorizationRow): string => {
  if (authorization.state === "active") return authorization.createdAt;
  if (authorization.state === "revoking") {
    if (authorization.revocationStartedAt !== null) {
      return authorization.revocationStartedAt;
    }
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The revoking Pi RPC authorization has no revocation timestamp.",
    );
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC authorization is no longer valid for cleanup_unknown fencing.",
    true,
  );
};

const requireCleanupFenceTiming = (
  baseline: string,
  recordedAtMs: number,
): void => {
  const baselineMs = requirePiRpcTimestampMs(
    baseline,
    "The Pi RPC authorization cleanup fence baseline",
  );
  if (recordedAtMs >= baselineMs) return;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC authorization cleanup fence timestamp is not monotonic.",
    true,
  );
};

const persistCleanupUnknown = (
  database: DatabaseSync,
  permit: PiRpcPermitRow,
  recordedAt: string,
): void => {
  const changes = Number(
    database
      .prepare(UPDATE_AUTHORIZATION_CLEANUP_UNKNOWN_SQL)
      .run(recordedAt, recordedAt, recordedAt, permit.authorizationRevision)
      .changes,
  );
  if (changes === 1) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC authorization cleanup_unknown fence was not persisted.",
  );
};

const cleanupUnknownAuthorization = (context: {
  readonly database: DatabaseSync;
  readonly input: SettleInput;
  readonly permit: PiRpcPermitRow;
  readonly recordedAtMs: number;
}): void => {
  const authorization = readPiRpcAuthorizationRevision(
    context.database,
    context.permit.authorizationRevision,
  );
  if (authorization === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The Pi RPC permit authorization revision no longer exists.",
    );
  }
  if (authorization.state === "cleanup_unknown") return;
  const baseline = cleanupFenceBaseline(authorization);
  requireCleanupFenceTiming(baseline, context.recordedAtMs);
  persistCleanupUnknown(
    context.database,
    context.permit,
    context.input.recordedAt,
  );
};

const settlePermit = (
  database: DatabaseSync,
  input: SettleInput,
): PermitMutationResult => {
  const permit = readPermitOrThrow(database, input.permitId);
  if (permit.state === "terminal")
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC process permit is already terminal.",
      true,
    );
  const recordedAtMs = markPermitTerminal(database, permit, input);
  if (input.reason === "cleanup_unknown") {
    cleanupUnknownAuthorization({ database, input, permit, recordedAtMs });
  }
  compactPiRpcTerminalPermits(database, recordedAtMs);
  return permitMutationResult(database, {
    method: "integration.permit.settle.pi-rpc",
    permitId: permit.permitId,
    recordedAt: input.recordedAt,
  });
};

export const settlePiRpcIntegrationPermit = (
  database: DatabaseSync,
  input: SettleInput,
): PiRpcReplayResult<PermitMutationResult> =>
  withPiRpcReplay(
    database,
    { ...input, method: "integration.permit.settle.pi-rpc" },
    () => settlePermit(database, input),
  );

const boundedUnsettledPermitLimit = (limit: number): number => {
  if (Number.isSafeInteger(limit) && limit > 0) {
    return Math.min(limit, PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION + 1);
  }
  throw makeNodeRuntimeError(
    "storage_failed",
    "The Pi RPC unsettled permit query limit is invalid.",
  );
};

export const listPiRpcUnsettledPermits = (
  database: DatabaseSync,
  authorizationRevision: string,
  limit: number = PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION,
): readonly PiRpcPermitProjection[] => {
  const revision = parseRevision(authorizationRevision);
  const boundedLimit = boundedUnsettledPermitLimit(limit);
  const rows = database
    .prepare(
      `SELECT permit_id AS permitId
       FROM pi_rpc_authorization_permits
       WHERE authorization_revision = ?
         AND state IN ('issued', 'dispatching', 'started')
       ORDER BY sequence LIMIT ?`,
    )
    .all(revision, boundedLimit)
    .map((row) => decodeUnsettledPermitRow(row));
  return rows.map((row) =>
    projectPiRpcPermit(readPermitOrThrow(database, row.permitId)),
  );
};
