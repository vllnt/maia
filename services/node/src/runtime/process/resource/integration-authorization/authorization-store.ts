import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors.js";

import {
  activeAuthorization,
  countUnsettledPermits,
  latestAuthorization,
  maxPermitLifecycleTimestampMs,
  readPlan,
} from "./database.js";
import { compactTerminalPermits } from "./permit-compaction-store.js";
import {
  parseNodeClockRecordedAtMs,
  requireBoundedIdentifier,
  requireBoundedRevision,
  requireMonotonicTimestamp,
} from "./policy.js";
import { projectAuthorization } from "./projection.js";
import { withReplay } from "./replay-store.js";
import {
  type AuthorizationProjection,
  type AuthorizationRow,
  CODEX_INTEGRATION,
  type CodexPolicyRevisionSnapshot,
  type CommandInput,
  type PlanRow,
  type ReplayResult,
} from "./types.js";

type ApplyInput = CommandInput & {
  readonly onNewResult?: (result: ApplyAuthorizationResult) => void;
  readonly planId: string;
  readonly policy: CodexPolicyRevisionSnapshot;
};

type BeginRevocationInput = CommandInput & {
  readonly onNewResult?: (result: BeginRevocationResult) => void;
};

type SettleRevocationInput = CommandInput & {
  readonly outcome: "cleanup_unknown" | "revoked";
};

type ApplyAuthorizationResult = {
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.apply.codex";
  readonly recordedAt: string;
};

type BeginRevocationResult = {
  readonly authorization: AuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: "integration.remove.codex";
  readonly recordedAt: string;
};

type SettleRevocationResult = {
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.remove.settle.codex";
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

const replayOperation = <TResult extends Record<string, unknown>>(
  run: () => TResult,
  onNewResult?: (result: TResult) => void,
):
  | (() => TResult)
  | {
      readonly onNewResult: (result: TResult) => void;
      readonly run: () => TResult;
    } => (onNewResult === undefined ? run : { onNewResult, run });

type ApplyContext = {
  readonly latest?: AuthorizationRow;
  readonly nextRevision: number;
  readonly plan: PlanRow;
};

type BeginRevocationContext = {
  readonly active: AuthorizationRow;
  readonly recordedAtMs: number;
};

const requirePolicyMatch = (
  input: CodexPolicyRevisionSnapshot,
  expected: CodexPolicyRevisionSnapshot,
): void => {
  if (
    input.adapterVersion === expected.adapterVersion &&
    input.sandboxPolicyRevision === expected.sandboxPolicyRevision &&
    input.vouchPolicyRevision === expected.vouchPolicyRevision
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration authorization policy revision is stale.",
    true,
  );
};

const validatePolicy = (
  policy: CodexPolicyRevisionSnapshot,
): CodexPolicyRevisionSnapshot => ({
  adapterVersion: requireBoundedRevision(
    policy.adapterVersion,
    "The Codex adapter version",
  ),
  sandboxPolicyRevision: requireBoundedRevision(
    policy.sandboxPolicyRevision,
    "The Codex sandbox policy revision",
  ),
  vouchPolicyRevision: requireBoundedRevision(
    policy.vouchPolicyRevision,
    "The Codex vouch policy revision",
  ),
});

const readPlanForApply = (database: DatabaseSync, planId: string): PlanRow => {
  const plan = readPlan(database, planId);
  if (plan !== undefined) {
    return plan;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The integration plan was not found.",
  );
};

const assertApplyPlanTiming = (recordedAtMs: number, plan: PlanRow): void => {
  requireMonotonicTimestamp(
    recordedAtMs,
    plan.createdAtMs,
    "The integration apply timestamp",
  );
  if (recordedAtMs < plan.expiresAtMs) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration plan expired before apply.",
    true,
  );
};

const assertApplyAuthorizationGate = (
  database: DatabaseSync,
  latest: AuthorizationRow | undefined,
): void => {
  if (latest?.state === "cleanup_unknown" || latest?.state === "revoking") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The previous integration authorization is revoking or cleanup_unknown.",
      true,
    );
  }
  if (latest?.state !== "active") {
    return;
  }
  const unsettled = countUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  if (unsettled === 0) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The active integration authorization cannot be replaced while permits are unsettled.",
    true,
  );
};

const markAuthorizationReplaced = (
  database: DatabaseSync,
  input: {
    readonly latest: AuthorizationRow;
    readonly nextRevision: number;
    readonly recordedAt: string;
  },
): void => {
  database
    .prepare(
      `UPDATE integration_authorization_revisions
         SET state = 'replaced',
             replaced_by_revision = ?,
             updated_at = ?
         WHERE authorization_revision = ?`,
    )
    .run(
      input.nextRevision,
      input.recordedAt,
      input.latest.authorizationRevision,
    );
};

const insertActiveAuthorization = (
  database: DatabaseSync,
  input: { readonly nextRevision: number; readonly recordedAt: string },
  plan: PlanRow,
): void => {
  database
    .prepare(
      `INSERT INTO integration_authorization_revisions(
          authorization_revision, integration, state, plan_id, plan_digest,
          executable_path, executable_sha256, adapter_version, owner_kinds_json,
          sandbox_policy_revision, vouch_policy_revision, created_at, updated_at
        ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.nextRevision,
      CODEX_INTEGRATION,
      plan.planId,
      plan.planDigest,
      plan.executablePath,
      plan.executableSha256,
      plan.adapterVersion,
      plan.ownerKindsJson,
      plan.sandboxPolicyRevision,
      plan.vouchPolicyRevision,
      input.recordedAt,
      input.recordedAt,
    );
};

const readLatestAuthorizationOrThrow = (
  database: DatabaseSync,
  expectedRevision: number,
): AuthorizationRow => {
  const inserted = latestAuthorization(database);
  if (inserted?.authorizationRevision === expectedRevision) {
    return inserted;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revision could not be persisted.",
  );
};

const resolveApplyContext = (
  database: DatabaseSync,
  input: ApplyInput,
): ApplyContext => {
  const planId = requireBoundedIdentifier(
    input.planId,
    "The integration plan identifier",
  );
  const policy = validatePolicy(input.policy);
  const plan = readPlanForApply(database, planId);
  const recordedAtMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration apply timestamp",
  );
  assertApplyPlanTiming(recordedAtMs, plan);
  requirePolicyMatch(policy, {
    adapterVersion: plan.adapterVersion,
    sandboxPolicyRevision: plan.sandboxPolicyRevision,
    vouchPolicyRevision: plan.vouchPolicyRevision,
  });
  const latest = latestAuthorization(database);
  assertApplyAuthorizationGate(database, latest);
  return {
    latest,
    nextRevision: (latest?.authorizationRevision ?? 0) + 1,
    plan,
  };
};

const finalizeAppliedAuthorization = (
  database: DatabaseSync,
  input: ApplyInput,
  context: ApplyContext,
): ApplyAuthorizationResult => {
  if (context.latest?.state === "active") {
    markAuthorizationReplaced(database, {
      latest: context.latest,
      nextRevision: context.nextRevision,
      recordedAt: input.recordedAt,
    });
  }
  insertActiveAuthorization(
    database,
    { nextRevision: context.nextRevision, recordedAt: input.recordedAt },
    context.plan,
  );
  return {
    authorization: projectAuthorization(
      readLatestAuthorizationOrThrow(database, context.nextRevision),
    ),
    method: "integration.apply.codex",
    recordedAt: input.recordedAt,
  };
};

const runApplyCodexIntegrationAuthorization = (
  database: DatabaseSync,
  input: ApplyInput,
): ApplyAuthorizationResult =>
  finalizeAppliedAuthorization(
    database,
    input,
    resolveApplyContext(database, input),
  );

const parseBeginRevocationContext = (
  database: DatabaseSync,
  input: CommandInput,
): BeginRevocationContext => ({
  active: readActiveAuthorizationForRevocation(database),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration remove timestamp",
  ),
});

const assertBeginRevocationMonotonicity = (
  database: DatabaseSync,
  context: BeginRevocationContext,
): void => {
  requireMonotonicTimestamp(
    context.recordedAtMs,
    parseAuthorizationCreatedAtMs(context.active),
    "The integration remove timestamp",
  );
  requireRevocationTimestampNotBeforePermitLifecycle({
    authorizationRevision: context.active.authorizationRevision,
    database,
    label: "The integration remove timestamp",
    recordedAtMs: context.recordedAtMs,
  });
};

const prepareBeginRevocation = (
  database: DatabaseSync,
  input: CommandInput,
): {
  readonly active: AuthorizationRow;
  readonly invalidatedIssuedPermits: number;
} => {
  const context = parseBeginRevocationContext(database, input);
  assertBeginRevocationMonotonicity(database, context);
  markAuthorizationRevoking(
    database,
    context.active.authorizationRevision,
    input.recordedAt,
  );
  const invalidatedIssuedPermits = invalidateIssuedPermits(
    database,
    context.active.authorizationRevision,
    { recordedAt: input.recordedAt, recordedAtMs: context.recordedAtMs },
  );
  compactTerminalPermits(database, context.recordedAtMs);
  return { active: context.active, invalidatedIssuedPermits };
};

export const applyCodexIntegrationAuthorization = (
  database: DatabaseSync,
  input: ApplyInput,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.apply.codex";
  readonly recordedAt: string;
}> =>
  withReplay(
    database,
    { ...input, method: "integration.apply.codex" },
    replayOperation(
      () => runApplyCodexIntegrationAuthorization(database, input),
      input.onNewResult,
    ),
  );

const readActiveAuthorizationForRevocation = (
  database: DatabaseSync,
): AuthorizationRow => {
  const active = activeAuthorization(database);
  if (active !== undefined) {
    return active;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The Codex integration authorization is not active.",
  );
};

const parseAuthorizationCreatedAtMs = (
  authorization: AuthorizationRow,
): number =>
  parseNodeClockRecordedAtMs(
    authorization.createdAt,
    "The authorization creation timestamp",
  );

const markAuthorizationRevoking = (
  database: DatabaseSync,
  authorizationRevision: number,
  recordedAt: string,
): void => {
  database
    .prepare(
      `UPDATE integration_authorization_revisions
         SET state = 'revoking',
             revocation_started_at = ?,
             updated_at = ?
         WHERE authorization_revision = ?`,
    )
    .run(recordedAt, recordedAt, authorizationRevision);
};

const requireRevocationTimestampNotBeforePermitLifecycle = (input: {
  readonly authorizationRevision: number;
  readonly database: DatabaseSync;
  readonly label: string;
  readonly recordedAtMs: number;
}): void => {
  const latestPermitTimestampMs = maxPermitLifecycleTimestampMs(
    input.database,
    input.authorizationRevision,
  );
  if (latestPermitTimestampMs === undefined) {
    return;
  }
  requireMonotonicTimestamp(
    input.recordedAtMs,
    latestPermitTimestampMs,
    input.label,
  );
};

const invalidateIssuedPermits = (
  database: DatabaseSync,
  authorizationRevision: number,
  input: { readonly recordedAt: string; readonly recordedAtMs: number },
): number =>
  Number(
    database
      .prepare(
        `UPDATE integration_authorization_permits
           SET state = 'terminal',
               terminal_reason = 'revoked_before_start',
               terminal_at = ?,
               terminal_at_ms = ?
           WHERE authorization_revision = ? AND state = 'issued'`,
      )
      .run(input.recordedAt, input.recordedAtMs, authorizationRevision).changes,
  );

const readRevokingAuthorizationOrCorrupt = (
  database: DatabaseSync,
  authorizationRevision: number,
): AuthorizationRow => {
  const revision = latestAuthorization(database);
  if (
    revision?.authorizationRevision === authorizationRevision &&
    revision.state === "revoking"
  ) {
    return revision;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revocation state was not persisted.",
  );
};

const runBeginCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: CommandInput,
): BeginRevocationResult => {
  const prepared = prepareBeginRevocation(database, input);
  const authorization = projectAuthorization(
    readRevokingAuthorizationOrCorrupt(
      database,
      prepared.active.authorizationRevision,
    ),
  );
  return {
    authorization,
    invalidatedIssuedPermits: prepared.invalidatedIssuedPermits,
    method: "integration.remove.codex",
    recordedAt: input.recordedAt,
  };
};

export const beginCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: BeginRevocationInput,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: "integration.remove.codex";
  readonly recordedAt: string;
}> =>
  withReplay(
    database,
    { ...input, method: "integration.remove.codex" },
    replayOperation(
      () => runBeginCodexIntegrationRevocation(database, input),
      input.onNewResult,
    ),
  );

const readLatestRevokingAuthorization = (
  database: DatabaseSync,
): AuthorizationRow => {
  const latest = latestAuthorization(database);
  if (latest?.state === "revoking") {
    return latest;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration authorization is not in revoking state.",
    true,
  );
};

const parseRevocationStartedAtMs = (
  authorization: AuthorizationRow,
): number => {
  if (authorization.revocationStartedAt !== null) {
    return parseNodeClockRecordedAtMs(
      authorization.revocationStartedAt,
      "The integration revocation start timestamp",
    );
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The revoking authorization is missing revocation_started_at.",
  );
};

const assertRevocationOutcomeAllowed = (
  outcome: "cleanup_unknown" | "revoked",
  remainingUnsettledPermits: number,
): void => {
  if (outcome !== "revoked" || remainingUnsettledPermits === 0) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "Revocation cannot complete while dispatching or started permits remain.",
    true,
  );
};

const persistRevocationOutcome = (
  database: DatabaseSync,
  authorizationRevision: number,
  input: {
    readonly outcome: "cleanup_unknown" | "revoked";
    readonly recordedAt: string;
  },
): void => {
  if (input.outcome === "revoked") {
    database
      .prepare(
        `UPDATE integration_authorization_revisions
         SET state = 'revoked',
             terminalized_at = ?,
             updated_at = ?
         WHERE authorization_revision = ?`,
      )
      .run(input.recordedAt, input.recordedAt, authorizationRevision);
    return;
  }
  database
    .prepare(
      `UPDATE integration_authorization_revisions
       SET state = 'cleanup_unknown',
           cleanup_unknown_at = ?,
           updated_at = ?
       WHERE authorization_revision = ?`,
    )
    .run(input.recordedAt, input.recordedAt, authorizationRevision);
};

const readUpdatedAuthorizationOrCorrupt = (
  database: DatabaseSync,
): AuthorizationRow => {
  const updated = latestAuthorization(database);
  if (updated !== undefined) {
    return updated;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revision disappeared after revocation settlement.",
  );
};

const runSettleCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: SettleRevocationInput,
): SettleRevocationResult => {
  const latest = readLatestRevokingAuthorization(database);
  const remaining = settleRevocationTimeline(database, input, latest);
  persistRevocationOutcome(database, latest.authorizationRevision, {
    outcome: input.outcome,
    recordedAt: input.recordedAt,
  });
  const authorization = projectAuthorization(
    readUpdatedAuthorizationOrCorrupt(database),
  );
  return {
    authorization,
    method: "integration.remove.settle.codex",
    recordedAt: input.recordedAt,
    remainingUnsettledPermits: remaining,
  };
};

const settleRevocationTimeline = (
  database: DatabaseSync,
  input: SettleRevocationInput,
  latest: AuthorizationRow,
): number => {
  const recordedAtMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration remove settlement timestamp",
  );
  requireMonotonicTimestamp(
    recordedAtMs,
    parseRevocationStartedAtMs(latest),
    "The integration remove settlement timestamp",
  );
  requireRevocationTimestampNotBeforePermitLifecycle({
    authorizationRevision: latest.authorizationRevision,
    database,
    label: "The integration remove settlement timestamp",
    recordedAtMs,
  });
  const remaining = countUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  assertRevocationOutcomeAllowed(input.outcome, remaining);
  return remaining;
};

export const settleCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: SettleRevocationInput,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.remove.settle.codex";
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
}> =>
  withReplay(
    database,
    { ...input, method: "integration.remove.settle.codex" },
    () => runSettleCodexIntegrationRevocation(database, input),
  );

export const showCodexIntegrationAuthorization = (
  database: DatabaseSync,
):
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    } => {
  const latest = latestAuthorization(database);
  if (latest === undefined) return undefined;
  const unsettled = countUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  return {
    activeUnsettledPermits: latest.state === "active" ? unsettled : 0,
    authorization: projectAuthorization(latest),
    revokingUnsettledPermits:
      latest.state === "revoking" || latest.state === "cleanup_unknown"
        ? unsettled
        : 0,
  };
};
