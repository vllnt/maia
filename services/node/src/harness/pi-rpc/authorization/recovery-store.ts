import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";

import {
  listPiRpcUnsettledPermits,
  settlePiRpcIntegrationPermit,
} from "./permit-store.js";
import type {
  PiRpcPermitProjection,
  PiRpcPermitTerminalReason,
} from "./records/index.js";
import {
  countPiRpcUnsettledPermits,
  readLatestPiRpcAuthorization,
} from "./records/index.js";
import { PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION } from "./records/index.js";

const digest = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const issuedRecoveryReason = (
  permit: PiRpcPermitProjection,
  recordedAtMs: number,
): "expired" | "failed" =>
  recordedAtMs >= Date.parse(permit.expiresAt) ? "expired" : "failed";

const recoveryReason = (
  permit: PiRpcPermitProjection,
  recordedAtMs: number,
): PiRpcPermitTerminalReason =>
  permit.state === "issued"
    ? issuedRecoveryReason(permit, recordedAtMs)
    : "cleanup_unknown";

const recoveryIdentity = (
  authorizationRevision: string,
  permit: PiRpcPermitProjection,
  reason: PiRpcPermitTerminalReason,
) => {
  const identity = {
    authorizationRevision,
    permitId: permit.id,
    phase: "startup-recovery",
    reason,
    state: permit.state,
  } as const;
  const identityDigest = digest(identity);
  return {
    commandId: `pi.recover.${identityDigest.slice(0, 48)}`,
    requestDigest: identityDigest,
  };
};

const requireRecoveryPermits = (
  database: DatabaseSync,
  revision: string,
  unsettledCount: number,
): readonly PiRpcPermitProjection[] => {
  if (unsettledCount > PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Pi RPC startup recovery set exceeds its hard bound.",
    );
  }
  const permits = listPiRpcUnsettledPermits(
    database,
    revision,
    PI_RPC_MAX_UNSETTLED_PER_AUTHORIZATION + 1,
  );
  if (permits.length === unsettledCount) return permits;
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The Pi RPC startup recovery set is inconsistent.",
  );
};

const settleRecoveredPermit = (input: {
  readonly database: DatabaseSync;
  readonly permit: PiRpcPermitProjection;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
  readonly revision: string;
}): void => {
  const reason = recoveryReason(input.permit, input.recordedAtMs);
  settlePiRpcIntegrationPermit(input.database, {
    ...recoveryIdentity(input.revision, input.permit, reason),
    permitId: input.permit.id,
    reason,
    recordedAt: input.recordedAt,
  });
};

export const recoverPiRpcAuthorizationStorage = (
  database: DatabaseSync,
  recordedAt: string,
): void => {
  const latest = readLatestPiRpcAuthorization(database);
  if (latest === undefined) return;
  const revision = latest.authorizationRevision.toString();
  const unsettledCount = countPiRpcUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  if (unsettledCount === 0) return;
  const permits = requireRecoveryPermits(database, revision, unsettledCount);
  const recordedAtMs = Date.parse(recordedAt);
  permits.forEach((permit) => {
    settleRecoveredPermit({
      database,
      permit,
      recordedAt,
      recordedAtMs,
      revision,
    });
  });
};
