import { makeNodeRuntimeError } from "../../../errors/index.js";

import type { AuthorizationDatabase } from "./records/index.js";
import {
  type AuthorizationProjection,
  type AuthorizationRow,
  CODEX_INTEGRATION,
  type CodexPolicyRevisionSnapshot,
  type CommandInput,
  countUnsettledPermits,
  integrationLabel,
  type IntegrationPolicyRevisionSnapshot,
  latestAuthorization,
  nextAuthorizationRevision,
  parseNodeClockRecordedAtMs,
  type PlanRow,
  projectAuthorization,
  readPlan,
  type ReplayResult,
  requireBoundedIdentifier,
  requireBoundedRevision,
  requireMonotonicTimestamp,
  type VendorIntegration,
  withReplay,
} from "./records/index.js";
import { carryUpdatePolicy } from "./update-policy.js";

export type IntegrationScope<TIntegration extends VendorIntegration> = {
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

type ApplyAuthorizationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly method: `integration.apply.${TIntegration}`;
  readonly recordedAt: string;
};

type CodexApplyInput = Omit<
  ApplyInput<typeof CODEX_INTEGRATION>,
  "integration" | "policy"
> & { readonly policy: CodexPolicyRevisionSnapshot };

export const replayOperation = <TResult extends Record<string, unknown>>(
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
  database: AuthorizationDatabase,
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
    true,
  );
};

const assertApplyAuthorizationGate = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: Omit<ApplyInput<VendorIntegration>, "onNewResult">,
): ApplyContext => {
  const policy = validatePolicy(input.policy, input.integration);
  const plan = readValidatedApplyPlan(database, input);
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
  const latest = latestAuthorization(database, input.integration);
  assertApplyAuthorizationGate(database, latest);
  return {
    latest,
    nextRevision: nextAuthorizationRevision(database),
    plan,
  };
};

const finalizeAppliedAuthorization = <TIntegration extends VendorIntegration>(
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: ApplyInput<TIntegration>,
): ApplyAuthorizationResult<TIntegration> =>
  finalizeAppliedAuthorization(
    database,
    input,
    resolveApplyContext(database, input),
  );

export const applyIntegrationAuthorization = <
  TIntegration extends VendorIntegration,
>(
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
