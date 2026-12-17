import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import {
  type AuthorizationProjection,
  type AuthorizationRow,
  CODEX_INTEGRATION,
  type CodexPolicyRevisionSnapshot,
  type CommandInput,
  type IntegrationPolicyRevisionSnapshot,
  type PlanRow,
  type ReplayResult,
  type VendorIntegration,
} from "./contract.js";
import {
  activeAuthorization,
  countUnsettledPermits,
  latestAuthorization,
  maxPermitLifecycleTimestampMs,
  nextAuthorizationRevision,
  readPlan,
} from "./database.js";
import { compactTerminalPermits } from "./permit-compaction-store.js";
import {
  integrationLabel,
  parseNodeClockRecordedAtMs,
  requireBoundedIdentifier,
  requireBoundedRevision,
  requireMonotonicTimestamp,
  requireVendorIntegration,
} from "./policy.js";
import { projectAuthorization } from "./projection.js";
import {
  recordedTimeAfter,
  requireClockCaughtUp,
  withReplay,
} from "./replay-store.js";
import { carryUpdatePolicy } from "./update-policy.js";

type IntegrationScope<TIntegration extends VendorIntegration> = {
  readonly integration: TIntegration;
};

type ApplyInput<TIntegration extends VendorIntegration> = CommandInput &
  IntegrationScope<TIntegration> & {
    readonly onNewResult?: (
      result: ApplyAuthorizationResult<TIntegration>,
    ) => void;
    readonly planId: string;
    readonly policy: IntegrationPolicyRevisionSnapshot;
  };

type BeginRevocationInput<TIntegration extends VendorIntegration> =
  CommandInput &
    IntegrationScope<TIntegration> & {
      readonly onNewResult?: (
        result: BeginRevocationResult<TIntegration>,
      ) => void;
    };

type SettleRevocationInput<TIntegration extends VendorIntegration> =
  CommandInput &
    IntegrationScope<TIntegration> & {
      readonly outcome: "cleanup_unknown" | "revoked";
    };

type ApplyAuthorizationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly method: `integration.apply.${TIntegration}`;
  readonly recordedAt: string;
};

type BeginRevocationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: `integration.remove.${TIntegration}`;
  readonly recordedAt: string;
};

type SettleRevocationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly method: `integration.remove.settle.${TIntegration}`;
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

type CodexApplyInput = Omit<
  ApplyInput<typeof CODEX_INTEGRATION>,
  "integration" | "policy"
> & { readonly policy: CodexPolicyRevisionSnapshot };

type ShownIntegrationAuthorization =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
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
  readonly recordedAt: string;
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
  policy: IntegrationPolicyRevisionSnapshot,
  integration: VendorIntegration,
): IntegrationPolicyRevisionSnapshot => {
  const label = integrationLabel(integration);
  return {
    adapterVersion: requireBoundedRevision(
      policy.adapterVersion,
      `The ${label} adapter version`,
    ),
    sandboxPolicyRevision: requireBoundedRevision(
      policy.sandboxPolicyRevision,
      `The ${label} sandbox policy revision`,
    ),
    vouchPolicyRevision: requireBoundedRevision(
      policy.vouchPolicyRevision,
      `The ${label} vouch policy revision`,
    ),
  };
};

const readPlanForApply = (
  database: DatabaseSync,
  input: { readonly integration: VendorIntegration; readonly planId: string },
): PlanRow => {
  const plan = readPlan(database, input.planId);
  if (plan?.integration === input.integration) {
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
    false,
  );
};

const assertApplyAuthorizationGate = (
  database: DatabaseSync,
  latest: AuthorizationRow | undefined,
): void => {
  if (latest?.state === "cleanup_unknown" || latest?.state === "revoking") {
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The previous integration authorization is revoking or cleanup_unknown. End any leftover vendor or maia-process-host process, then run 'maia integration remove ${latest.integration}'. If it settles cleanup_unknown again, restart the Node and run it once more; then plan and apply.`,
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
      plan.integration,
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

/** The new active revision replaces the one before it and keeps its update policy. */
const insertReplacingActive = (
  database: DatabaseSync,
  input: { readonly recordedAt: string },
  context: ApplyContext,
): void => {
  const active =
    context.latest?.state === "active" ? context.latest : undefined;
  if (active !== undefined) {
    markAuthorizationReplaced(database, {
      latest: active,
      nextRevision: context.nextRevision,
      recordedAt: input.recordedAt,
    });
  }
  insertActiveAuthorization(
    database,
    { nextRevision: context.nextRevision, recordedAt: input.recordedAt },
    context.plan,
  );
  if (active !== undefined) {
    carryUpdatePolicy(database, {
      from: active.authorizationRevision,
      to: context.nextRevision,
    });
  }
};

const readLatestAuthorizationOrThrow = (
  database: DatabaseSync,
  expected: {
    readonly integration: VendorIntegration;
    readonly revision: number;
  },
): AuthorizationRow => {
  const inserted = latestAuthorization(database, expected.integration);
  if (inserted?.authorizationRevision === expected.revision) {
    return inserted;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revision could not be persisted.",
  );
};

const readValidatedApplyPlan = (
  database: DatabaseSync,
  input: Omit<ApplyInput<VendorIntegration>, "onNewResult">,
): PlanRow =>
  readPlanForApply(database, {
    integration: input.integration,
    planId: requireBoundedIdentifier(
      input.planId,
      "The integration plan identifier",
    ),
  });

const resolveApplyContext = (
  database: DatabaseSync,
  input: Omit<ApplyInput<VendorIntegration>, "onNewResult">,
): ApplyContext => {
  const policy = validatePolicy(input.policy, input.integration);
  const plan = readValidatedApplyPlan(database, input);
  const recordedAtMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration apply timestamp",
  );
  requireClockCaughtUp(database, recordedAtMs);
  assertApplyPlanTiming(recordedAtMs, plan);
  requirePolicyMatch(policy, {
    adapterVersion: plan.adapterVersion,
    sandboxPolicyRevision: plan.sandboxPolicyRevision,
    vouchPolicyRevision: plan.vouchPolicyRevision,
  });
  const latest = latestAuthorization(database, input.integration);
  assertApplyAuthorizationGate(database, latest);
  return {
    latest,
    nextRevision: nextAuthorizationRevision(database),
    plan,
  };
};

const finalizeAppliedAuthorization = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: ApplyInput<TIntegration>,
  context: ApplyContext,
): ApplyAuthorizationResult<TIntegration> => {
  insertReplacingActive(database, input, context);
  return {
    authorization: projectAuthorization(
      readLatestAuthorizationOrThrow(database, {
        integration: input.integration,
        revision: context.nextRevision,
      }),
    ),
    method: `integration.apply.${input.integration}`,
    recordedAt: input.recordedAt,
  };
};

const runApplyIntegrationAuthorization = <
  TIntegration extends VendorIntegration,
>(
  database: DatabaseSync,
  input: ApplyInput<TIntegration>,
): ApplyAuthorizationResult<TIntegration> =>
  finalizeAppliedAuthorization(
    database,
    input,
    resolveApplyContext(database, input),
  );

const parseBeginRevocationContext = (
  database: DatabaseSync,
  input: CommandInput & IntegrationScope<VendorIntegration>,
): BeginRevocationContext => {
  const active = readActiveAuthorizationForRevocation(
    database,
    input.integration,
  );
  const clock = {
    recordedAt: input.recordedAt,
    recordedAtMs: parseNodeClockRecordedAtMs(
      input.recordedAt,
      "The integration remove timestamp",
    ),
  };
  return {
    active,
    ...recordedTimeAfter(
      database,
      clock,
      latestRecordedMs(database, active, parseAuthorizationCreatedAtMs(active)),
    ),
  };
};

const prepareBeginRevocation = (
  database: DatabaseSync,
  input: CommandInput & IntegrationScope<VendorIntegration>,
): {
  readonly active: AuthorizationRow;
  readonly invalidatedIssuedPermits: number;
  readonly recordedAt: string;
} => {
  const context = parseBeginRevocationContext(database, input);
  markAuthorizationRevoking(
    database,
    context.active.authorizationRevision,
    context.recordedAt,
  );
  const invalidatedIssuedPermits = invalidateIssuedPermits(
    database,
    context.active.authorizationRevision,
    context,
  );
  compactTerminalPermits(database, {
    integration: input.integration,
    recordedAtMs: context.recordedAtMs,
  });
  return {
    active: context.active,
    invalidatedIssuedPermits,
    recordedAt: context.recordedAt,
  };
};

export const applyIntegrationAuthorization = <
  TIntegration extends VendorIntegration,
>(
  database: DatabaseSync,
  input: ApplyInput<TIntegration>,
): ReplayResult<ApplyAuthorizationResult<TIntegration>> =>
  withReplay(
    database,
    { ...input, method: `integration.apply.${input.integration}` },
    replayOperation(
      () => runApplyIntegrationAuthorization(database, input),
      input.onNewResult,
    ),
  );

export const applyCodexIntegrationAuthorization = (
  database: DatabaseSync,
  input: CodexApplyInput,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.apply.codex";
  readonly recordedAt: string;
}> =>
  applyIntegrationAuthorization(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

/**
 * Remove starts from the active authorization, or retires one fenced as
 * cleanup_unknown: the person asks again, and the process manager's answer
 * for the trees it still owns decides whether it ends revoked.
 */
const readActiveAuthorizationForRevocation = (
  database: DatabaseSync,
  integration: VendorIntegration,
): AuthorizationRow => {
  const active = activeAuthorization(database, integration);
  if (active !== undefined) {
    return active;
  }
  const latest = latestAuthorization(database, integration);
  if (latest?.state === "cleanup_unknown") {
    return latest;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    `The ${integrationLabel(integration)} integration authorization is not active.`,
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
             cleanup_unknown_at = NULL,
             updated_at = ?
         WHERE authorization_revision = ?`,
    )
    .run(recordedAt, recordedAt, authorizationRevision);
};

/** The latest time recorded for an authorization: `startMs`, or a later lifecycle time of one of its permits. */
const latestRecordedMs = (
  database: DatabaseSync,
  authorization: AuthorizationRow,
  startMs: number,
): number =>
  Math.max(
    startMs,
    maxPermitLifecycleTimestampMs(
      database,
      authorization.authorizationRevision,
    ) ?? startMs,
  );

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
  active: AuthorizationRow,
): AuthorizationRow => {
  const revision = latestAuthorization(
    database,
    requireVendorIntegration(active.integration, "storage_corrupt"),
  );
  if (
    revision?.authorizationRevision === active.authorizationRevision &&
    revision.state === "revoking"
  ) {
    return revision;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revocation state was not persisted.",
  );
};

const runBeginIntegrationRevocation = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: CommandInput & IntegrationScope<TIntegration>,
): BeginRevocationResult<TIntegration> => {
  const prepared = prepareBeginRevocation(database, input);
  const authorization = projectAuthorization(
    readRevokingAuthorizationOrCorrupt(database, prepared.active),
  );
  return {
    authorization,
    invalidatedIssuedPermits: prepared.invalidatedIssuedPermits,
    method: `integration.remove.${input.integration}`,
    recordedAt: prepared.recordedAt,
  };
};

export const beginIntegrationRevocation = <
  TIntegration extends VendorIntegration,
>(
  database: DatabaseSync,
  input: BeginRevocationInput<TIntegration>,
): ReplayResult<BeginRevocationResult<TIntegration>> =>
  withReplay(
    database,
    { ...input, method: `integration.remove.${input.integration}` },
    replayOperation(
      () => runBeginIntegrationRevocation(database, input),
      input.onNewResult,
    ),
  );

export const beginCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: Omit<BeginRevocationInput<typeof CODEX_INTEGRATION>, "integration">,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: "integration.remove.codex";
  readonly recordedAt: string;
}> =>
  beginIntegrationRevocation(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

const readLatestRevokingAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
): AuthorizationRow => {
  const latest = latestAuthorization(database, integration);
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
  integration: VendorIntegration,
): AuthorizationRow => {
  const updated = latestAuthorization(database, integration);
  if (updated !== undefined) {
    return updated;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization revision disappeared after revocation settlement.",
  );
};

const runSettleIntegrationRevocation = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: SettleRevocationInput<TIntegration>,
): SettleRevocationResult<TIntegration> => {
  const latest = readLatestRevokingAuthorization(database, input.integration);
  const { recordedAt, remaining } = settleRevocationTimeline(
    database,
    input,
    latest,
  );
  persistRevocationOutcome(database, latest.authorizationRevision, {
    outcome: input.outcome,
    recordedAt,
  });
  const authorization = projectAuthorization(
    readUpdatedAuthorizationOrCorrupt(database, input.integration),
  );
  return {
    authorization,
    method: `integration.remove.settle.${input.integration}`,
    recordedAt,
    remainingUnsettledPermits: remaining,
  };
};

const settleRevocationTimeline = (
  database: DatabaseSync,
  input: SettleRevocationInput<VendorIntegration>,
  latest: AuthorizationRow,
): { readonly recordedAt: string; readonly remaining: number } => {
  const { recordedAt } = recordedTimeAfter(
    database,
    {
      recordedAt: input.recordedAt,
      recordedAtMs: parseNodeClockRecordedAtMs(
        input.recordedAt,
        "The integration remove settlement timestamp",
      ),
    },
    latestRecordedMs(database, latest, parseRevocationStartedAtMs(latest)),
  );
  const remaining = countUnsettledPermits(
    database,
    latest.authorizationRevision,
  );
  assertRevocationOutcomeAllowed(input.outcome, remaining);
  return { recordedAt, remaining };
};

export const settleIntegrationRevocation = <
  TIntegration extends VendorIntegration,
>(
  database: DatabaseSync,
  input: SettleRevocationInput<TIntegration>,
): ReplayResult<SettleRevocationResult<TIntegration>> =>
  withReplay(
    database,
    { ...input, method: `integration.remove.settle.${input.integration}` },
    () => runSettleIntegrationRevocation(database, input),
  );

export const settleCodexIntegrationRevocation = (
  database: DatabaseSync,
  input: Omit<SettleRevocationInput<typeof CODEX_INTEGRATION>, "integration">,
): ReplayResult<{
  readonly authorization: AuthorizationProjection;
  readonly method: "integration.remove.settle.codex";
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
}> =>
  settleIntegrationRevocation(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

export const showIntegrationAuthorization = (
  database: DatabaseSync,
  integration: VendorIntegration,
): ShownIntegrationAuthorization => {
  const latest = latestAuthorization(database, integration);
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

export const showCodexIntegrationAuthorization = (
  database: DatabaseSync,
): ShownIntegrationAuthorization =>
  showIntegrationAuthorization(database, CODEX_INTEGRATION);
