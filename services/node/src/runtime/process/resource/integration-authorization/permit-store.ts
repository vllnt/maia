import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import {
  CODEX_INTEGRATION,
  type CodexOwnerKind,
  type CommandInput,
  type IntegrationPolicyRevisionSnapshot,
  type OwnerKindOf,
  type PermitProjection,
  type PermitRow,
  type PermitTerminalReason,
  type ReplayResult,
  type VendorIntegration,
  vendorIntegrationDescriptor,
  type VendorOwnerKind,
} from "./contract.js";
import {
  activeAuthorization,
  countUnsettledPermits,
  readAuthorizationRevision,
  readPermit,
} from "./database.js";
import { compactTerminalPermits } from "./permit-compaction-store.js";
import {
  integrationLabel,
  MAX_UNSETTLED_PER_AUTHORIZATION,
  MAX_UNSETTLED_PER_OWNER_KIND,
  parseAuthorizationRevision,
  parseNodeClockRecordedAtMs,
  parseOwnerKindsJson,
  PERMIT_EXPIRY_MS,
  plusMilliseconds,
  requireBoundedIdentifier,
  requireBoundedRevision,
  requireMonotonicTimestamp,
} from "./policy.js";
import { projectPermit } from "./projection.js";
import {
  recordedTimeAfter,
  requireClockCaughtUp,
  withReplay,
} from "./replay-store.js";

const UPDATE_PERMIT_TERMINAL_SQL = `UPDATE integration_authorization_permits
  SET state = 'terminal',
      terminal_reason = ?,
      terminal_at = ?,
      terminal_at_ms = ?
  WHERE permit_id = ?`;

const INSERT_ISSUED_PERMIT_SQL = `INSERT INTO integration_authorization_permits(
    permit_id, integration, authorization_revision, owner_kind,
    scope_command_id, scope_session_id, executable_sha256,
    adapter_version, sandbox_policy_revision, vouch_policy_revision,
    fence_id, state, issued_at, issued_at_ms, expires_at, expires_at_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?)`;

const UPDATE_DISPATCHING_SQL = `UPDATE integration_authorization_permits
  SET state = 'dispatching',
      dispatching_at = ?,
      dispatching_at_ms = ?
  WHERE permit_id = ?`;

const UPDATE_STARTED_SQL = `UPDATE integration_authorization_permits
  SET state = 'started',
      started_at = ?,
      started_at_ms = ?,
      process_tree_id = ?,
      containment_json = ?
  WHERE permit_id = ?`;

const UPDATE_AUTHORIZATION_CLEANUP_UNKNOWN_SQL = `UPDATE integration_authorization_revisions
  SET state = 'cleanup_unknown',
      revocation_started_at = COALESCE(revocation_started_at, ?),
      cleanup_unknown_at = ?,
      updated_at = ?
  WHERE authorization_revision = ?
    AND state IN ('active', 'revoking')`;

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

const nullValue: null = JSON.parse("null");

type ActiveAuthorization = NonNullable<ReturnType<typeof activeAuthorization>>;

type TransitionInput = {
  readonly permit: PermitRow;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
};

type TransitionGuardInput = TransitionInput & {
  readonly expectedRevision: number;
  readonly integration: VendorIntegration;
  readonly policy: IntegrationPolicyRevisionSnapshot;
};

type IntegrationScope = { readonly integration: VendorIntegration };

type PermitIssueInput<TIntegration extends VendorIntegration> = CommandInput & {
  readonly fenceId: string;
  readonly integration: TIntegration;
  readonly ownerKind: OwnerKindOf<TIntegration>;
  readonly policy: IntegrationPolicyRevisionSnapshot;
  readonly scopeCommandId: string;
  readonly scopeSessionId?: string;
};

type PermitDispatchInput = CommandInput &
  IntegrationScope & {
    readonly permitId: string;
    readonly policy: IntegrationPolicyRevisionSnapshot;
    readonly revision: string;
  };

type PermitStartInput = CommandInput &
  IntegrationScope & {
    /** Where the host keeps the tree; absent, a crash leaves it fenced. */
    readonly containmentJson?: string;
    readonly permitId: string;
    readonly policy: IntegrationPolicyRevisionSnapshot;
    readonly processTreeId: string;
    readonly revision: string;
  };

type PermitSettleInput = CommandInput &
  IntegrationScope & {
    readonly permitId: string;
    readonly reason: PermitTerminalReason;
  };

type CodexScoped<TInput> = Omit<TInput, "integration">;

type PermitIssueResult = {
  readonly method: "integration.permit.issue";
  readonly permit: PermitProjection;
};

type PermitDispatchResult = {
  readonly method: "integration.permit.dispatch";
  readonly permit: PermitProjection;
};

type PermitStartResult = {
  readonly method: "integration.permit.start";
  readonly permit: PermitProjection;
};

type PermitSettleResult = {
  readonly method: "integration.permit.settle";
  readonly permit: PermitProjection;
};

type IssuedPermitInsertInput = {
  readonly active: ActiveAuthorization;
  readonly fenceId: string;
  readonly integration: VendorIntegration;
  readonly ownerKind: VendorOwnerKind;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
  readonly scopeCommandId: string;
  readonly scopeSessionId?: string;
};

const requirePolicyInput = (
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

/** A permit is visible to its own integration and hidden from every other. */
const requirePermitForTransition = (
  database: DatabaseSync,
  input: IntegrationScope & { readonly permitId: string },
): PermitRow => {
  const validatedPermitId = requireBoundedIdentifier(
    input.permitId,
    "The integration permit identifier",
  );
  const permit = readPermit(database, validatedPermitId);
  if (permit?.integration === input.integration) {
    return permit;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    "The integration permit was not found.",
  );
};

const readPermitOrCorrupt = (
  database: DatabaseSync,
  permitId: string,
): PermitRow => {
  const updated = readPermit(database, permitId);
  if (updated !== undefined) {
    return updated;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization permit disappeared during update.",
  );
};

const terminalizePermit = (
  database: DatabaseSync,
  input: TransitionInput & { readonly reason: PermitTerminalReason },
): PermitRow => {
  database
    .prepare(UPDATE_PERMIT_TERMINAL_SQL)
    .run(
      input.reason,
      input.recordedAt,
      input.recordedAtMs,
      input.permit.permitId,
    );
  return readPermitOrCorrupt(database, input.permit.permitId);
};

const latestPermitLifecycleTimestampMs = (permit: PermitRow): number => {
  if (permit.state === "started" && permit.startedAtMs !== null) {
    return permit.startedAtMs;
  }
  if (permit.state === "dispatching" && permit.dispatchingAtMs !== null) {
    return permit.dispatchingAtMs;
  }
  return permit.issuedAtMs;
};

const readActiveAuthorizationForIssue = (
  database: DatabaseSync,
  integration: VendorIntegration,
): ActiveAuthorization => {
  const active = activeAuthorization(database, integration);
  if (active !== undefined) {
    return active;
  }
  throw makeNodeRuntimeError(
    "resource_not_found",
    `No active ${integrationLabel(integration)} integration authorization exists.`,
  );
};

const assertOwnerKindIsKnown = (
  ownerKind: VendorOwnerKind,
  integration: VendorIntegration,
): void => {
  const known: readonly VendorOwnerKind[] =
    vendorIntegrationDescriptor(integration).ownerKinds;
  if (known.includes(ownerKind)) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_failed",
    "The requested permit owner kind is invalid.",
  );
};

const assertIssuePolicyMatchesAuthorization = (
  policy: IntegrationPolicyRevisionSnapshot,
  active: ActiveAuthorization,
): void => {
  if (
    policy.adapterVersion === active.adapterVersion &&
    policy.sandboxPolicyRevision === active.sandboxPolicyRevision &&
    policy.vouchPolicyRevision === active.vouchPolicyRevision
  ) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration authorization policy revision is stale.",
    true,
  );
};

const assertOwnerKindAllowlisted = (
  ownerKind: VendorOwnerKind,
  input: IntegrationScope & { readonly active: ActiveAuthorization },
): void => {
  const ownerKinds: readonly VendorOwnerKind[] = parseOwnerKindsJson(
    input.active.ownerKindsJson,
    input.integration,
  );
  if (ownerKinds.includes(ownerKind)) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The requested permit owner kind is not allowlisted by the active authorization.",
    true,
  );
};

/**
 * A permit competes with the unsettled permits of its own owner kind alone:
 * eight running Sessions leave a read's probe its eight, and eight probes
 * leave a Session its start.
 */
const assertPermitCapacity = (
  database: DatabaseSync,
  active: ActiveAuthorization,
  ownerKind: VendorOwnerKind,
): void => {
  const unsettled = countUnsettledPermits(
    database,
    active.authorizationRevision,
    ownerKind,
  );
  if (unsettled < MAX_UNSETTLED_PER_OWNER_KIND) {
    return;
  }
  throw makeNodeRuntimeError(
    "saturated",
    "The integration authorization reached its maximum unsettled permits.",
    true,
  );
};

const parseIssueInput = (input: PermitIssueInput<VendorIntegration>) => ({
  fenceId: requireBoundedIdentifier(
    input.fenceId,
    "The permit fence identifier",
  ),
  policy: requirePolicyInput(input.policy, input.integration),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit issue timestamp",
  ),
  scopeCommandId: requireBoundedIdentifier(
    input.scopeCommandId,
    "The permit scope command identifier",
  ),
  scopeSessionId:
    input.scopeSessionId === undefined
      ? undefined
      : requireBoundedIdentifier(
          input.scopeSessionId,
          "The permit scope session identifier",
        ),
});

const assertAuthorizationCreationPrecedesIssue = (
  recordedAtMs: number,
  active: ActiveAuthorization,
): void => {
  const authorizationCreatedAtMs = parseNodeClockRecordedAtMs(
    active.createdAt,
    "The authorization creation timestamp",
  );
  requireMonotonicTimestamp(
    recordedAtMs,
    authorizationCreatedAtMs,
    "The permit issue timestamp",
  );
};

const toNullableSqliteText = (value?: string): null | string =>
  value ?? nullValue;

const buildIssuedPermitRecord = (
  input: IssuedPermitInsertInput,
): {
  readonly expiresAt: string;
  readonly permitId: string;
  readonly scopeSessionId: null | string;
} => ({
  expiresAt: plusMilliseconds(input.recordedAt, PERMIT_EXPIRY_MS),
  permitId: `permit_${randomUUID().replaceAll("-", "")}`,
  scopeSessionId: toNullableSqliteText(input.scopeSessionId),
});

const buildIssuedPermitInsertParameters = (
  input: IssuedPermitInsertInput,
  record: {
    readonly expiresAt: string;
    readonly permitId: string;
    readonly scopeSessionId: null | string;
  },
) =>
  [
    record.permitId,
    input.integration,
    input.active.authorizationRevision,
    input.ownerKind,
    input.scopeCommandId,
    record.scopeSessionId,
    input.active.executableSha256,
    input.active.adapterVersion,
    input.active.sandboxPolicyRevision,
    input.active.vouchPolicyRevision,
    input.fenceId,
    input.recordedAt,
    input.recordedAtMs,
    record.expiresAt,
    input.recordedAtMs + PERMIT_EXPIRY_MS,
  ] as const;

const insertIssuedPermit = (
  database: DatabaseSync,
  input: IssuedPermitInsertInput,
): string => {
  const record = buildIssuedPermitRecord(input);
  const parameters = buildIssuedPermitInsertParameters(input, record);
  database.prepare(INSERT_ISSUED_PERMIT_SQL).run(...parameters);
  return record.permitId;
};

const readIssuableAuthorization = (
  database: DatabaseSync,
  input: PermitIssueInput<VendorIntegration>,
  parsed: ReturnType<typeof parseIssueInput>,
): ActiveAuthorization => {
  const active = readActiveAuthorizationForIssue(database, input.integration);
  assertAuthorizationCreationPrecedesIssue(parsed.recordedAtMs, active);
  requireClockCaughtUp(database, parsed.recordedAtMs);
  assertIssuePolicyMatchesAuthorization(parsed.policy, active);
  assertOwnerKindAllowlisted(input.ownerKind, {
    active,
    integration: input.integration,
  });
  assertPermitCapacity(database, active, input.ownerKind);
  return active;
};

const runIssueIntegrationPermit = (
  database: DatabaseSync,
  input: PermitIssueInput<VendorIntegration>,
): PermitIssueResult => {
  assertOwnerKindIsKnown(input.ownerKind, input.integration);
  const parsed = parseIssueInput(input);
  compactTerminalPermits(database, {
    integration: input.integration,
    recordedAtMs: parsed.recordedAtMs,
  });
  const active = readIssuableAuthorization(database, input, parsed);
  const permitId = insertIssuedPermit(database, {
    active,
    fenceId: parsed.fenceId,
    integration: input.integration,
    ownerKind: input.ownerKind,
    recordedAt: input.recordedAt,
    recordedAtMs: parsed.recordedAtMs,
    scopeCommandId: parsed.scopeCommandId,
    scopeSessionId: parsed.scopeSessionId,
  });
  return {
    method: "integration.permit.issue",
    permit: projectPermit(readPermitOrCorrupt(database, permitId)),
  };
};

export const issueIntegrationPermit = <TIntegration extends VendorIntegration>(
  database: DatabaseSync,
  input: PermitIssueInput<TIntegration>,
): ReplayResult<PermitIssueResult> =>
  withReplay(database, { ...input, method: "integration.permit.issue" }, () =>
    runIssueIntegrationPermit(database, input),
  );

export const issueCodexIntegrationPermit = (
  database: DatabaseSync,
  input: CodexScoped<PermitIssueInput<typeof CODEX_INTEGRATION>> & {
    readonly ownerKind: CodexOwnerKind;
  },
): ReplayResult<{
  readonly method: "integration.permit.issue";
  readonly permit: PermitProjection;
}> =>
  issueIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

const maybeTerminalizeExpiredPermit = (
  input: TransitionInput,
): "expired" | undefined => {
  if (input.recordedAtMs < input.permit.expiresAtMs) {
    return undefined;
  }
  return "expired";
};

const staleRevisionReason = (
  input: TransitionGuardInput,
): "stale_revision" | undefined => {
  if (input.permit.authorizationRevision === input.expectedRevision) {
    return undefined;
  }
  return "stale_revision";
};

const staleActiveRevisionReason = (
  database: DatabaseSync,
  input: TransitionGuardInput,
): "stale_revision" | undefined => {
  const active = activeAuthorization(database, input.integration);
  if (active?.authorizationRevision === input.permit.authorizationRevision) {
    return undefined;
  }
  return "stale_revision";
};

const stalePolicyReason = (
  input: TransitionGuardInput,
): "stale_policy" | undefined => {
  if (
    input.policy.adapterVersion === input.permit.adapterVersion &&
    input.policy.sandboxPolicyRevision === input.permit.sandboxPolicyRevision &&
    input.policy.vouchPolicyRevision === input.permit.vouchPolicyRevision
  ) {
    return undefined;
  }
  return "stale_policy";
};

const resolveTransitionGuardDenial = (
  database: DatabaseSync,
  input: TransitionGuardInput,
): "expired" | "stale_policy" | "stale_revision" | undefined => {
  const expired = maybeTerminalizeExpiredPermit(input);
  if (expired !== undefined) return expired;
  const staleRevision = staleRevisionReason(input);
  if (staleRevision !== undefined) return staleRevision;
  const staleActive = staleActiveRevisionReason(database, input);
  if (staleActive !== undefined) return staleActive;
  const stalePolicy = stalePolicyReason(input);
  if (stalePolicy !== undefined) return stalePolicy;
  return undefined;
};

const maybeTerminalizeBeforeDispatch = (
  database: DatabaseSync,
  input: TransitionGuardInput,
): PermitProjection | undefined => {
  const denial = resolveTransitionGuardDenial(database, input);
  if (denial === undefined) {
    return undefined;
  }
  return projectPermit(
    terminalizePermit(database, { ...input, reason: denial }),
  );
};

const requirePermitState = (
  permit: PermitRow,
  expected: PermitRow["state"],
  message: string,
): void => {
  if (permit.state === expected) {
    return;
  }
  throw makeNodeRuntimeError("storage_conflict", message, true);
};

const parseDispatchInput = (input: PermitDispatchInput) => ({
  expectedRevision: parseAuthorizationRevision(input.revision),
  policy: requirePolicyInput(input.policy, input.integration),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit dispatch timestamp",
  ),
});

const persistDispatchingPermit = (
  database: DatabaseSync,
  input: {
    readonly permitId: string;
    readonly recordedAt: string;
    readonly recordedAtMs: number;
  },
): PermitProjection => {
  database
    .prepare(UPDATE_DISPATCHING_SQL)
    .run(input.recordedAt, input.recordedAtMs, input.permitId);
  return projectPermit(readPermitOrCorrupt(database, input.permitId));
};

const parseDispatchContext = (
  database: DatabaseSync,
  input: PermitDispatchInput,
): {
  readonly parsed: ReturnType<typeof parseDispatchInput>;
  readonly permit: PermitRow;
} => {
  const parsed = parseDispatchInput(input);
  const permit = requirePermitForTransition(database, input);
  requirePermitState(
    permit,
    "issued",
    "The integration permit is not in issued state.",
  );
  requireMonotonicTimestamp(
    parsed.recordedAtMs,
    permit.issuedAtMs,
    "The permit dispatch timestamp",
  );
  requireClockCaughtUp(database, parsed.recordedAtMs);
  return { parsed, permit };
};

const runDispatchIntegrationPermit = (
  database: DatabaseSync,
  input: PermitDispatchInput,
): PermitDispatchResult => {
  const context = parseDispatchContext(database, input);
  const terminal = maybeTerminalizeBeforeDispatch(database, {
    expectedRevision: context.parsed.expectedRevision,
    integration: input.integration,
    permit: context.permit,
    policy: context.parsed.policy,
    recordedAt: input.recordedAt,
    recordedAtMs: context.parsed.recordedAtMs,
  });
  if (terminal !== undefined) {
    return { method: "integration.permit.dispatch", permit: terminal };
  }
  return {
    method: "integration.permit.dispatch",
    permit: persistDispatchingPermit(database, {
      permitId: context.permit.permitId,
      recordedAt: input.recordedAt,
      recordedAtMs: context.parsed.recordedAtMs,
    }),
  };
};

export const dispatchIntegrationPermit = (
  database: DatabaseSync,
  input: PermitDispatchInput,
): ReplayResult<PermitDispatchResult> =>
  withReplay(
    database,
    { ...input, method: "integration.permit.dispatch" },
    () => runDispatchIntegrationPermit(database, input),
  );

export const dispatchCodexIntegrationPermit = (
  database: DatabaseSync,
  input: CodexScoped<PermitDispatchInput>,
): ReplayResult<{
  readonly method: "integration.permit.dispatch";
  readonly permit: PermitProjection;
}> =>
  dispatchIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

const parseStartInput = (input: PermitStartInput) => ({
  expectedRevision: parseAuthorizationRevision(input.revision),
  policy: requirePolicyInput(input.policy, input.integration),
  processTreeId: requireBoundedIdentifier(
    input.processTreeId,
    "The permit process-tree identifier",
  ),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit start timestamp",
  ),
});

const requireDispatchingTimestamp = (permit: PermitRow): number => {
  if (permit.dispatchingAtMs !== null) {
    return permit.dispatchingAtMs;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The dispatching permit is missing dispatching_at_ms.",
  );
};

const parseStartContext = (
  database: DatabaseSync,
  input: PermitStartInput,
): {
  readonly parsed: ReturnType<typeof parseStartInput>;
  readonly permit: PermitRow;
} => {
  const parsed = parseStartInput(input);
  const permit = requirePermitForTransition(database, input);
  requirePermitState(
    permit,
    "dispatching",
    "The integration permit is not dispatching.",
  );
  requireMonotonicTimestamp(
    parsed.recordedAtMs,
    requireDispatchingTimestamp(permit),
    "The permit start timestamp",
  );
  requireClockCaughtUp(database, parsed.recordedAtMs);
  return { parsed, permit };
};

const persistStartedPermit = (
  database: DatabaseSync,
  context: ReturnType<typeof parseStartContext>,
  input: PermitStartInput,
): PermitProjection => {
  database
    .prepare(UPDATE_STARTED_SQL)
    .run(
      input.recordedAt,
      context.parsed.recordedAtMs,
      context.parsed.processTreeId,
      input.containmentJson ?? nullValue,
      context.permit.permitId,
    );
  return projectPermit(readPermitOrCorrupt(database, context.permit.permitId));
};

const runStartIntegrationPermit = (
  database: DatabaseSync,
  input: PermitStartInput,
): PermitStartResult => {
  const context = parseStartContext(database, input);
  const denied = resolveTransitionGuardDenial(database, {
    expectedRevision: context.parsed.expectedRevision,
    integration: input.integration,
    permit: context.permit,
    policy: context.parsed.policy,
    recordedAt: input.recordedAt,
    recordedAtMs: context.parsed.recordedAtMs,
  });
  if (denied !== undefined) {
    return {
      method: "integration.permit.start",
      permit: projectPermit(context.permit),
    };
  }
  return {
    method: "integration.permit.start",
    permit: persistStartedPermit(database, context, input),
  };
};

const readSettlePermit = (
  database: DatabaseSync,
  input: IntegrationScope & { readonly permitId: string },
): PermitRow => {
  const permit = requirePermitForTransition(database, input);
  if (permit.state !== "terminal") {
    return permit;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration permit is already terminal.",
    true,
  );
};

export const startIntegrationPermit = (
  database: DatabaseSync,
  input: PermitStartInput,
): ReplayResult<PermitStartResult> =>
  withReplay(database, { ...input, method: "integration.permit.start" }, () =>
    runStartIntegrationPermit(database, input),
  );

export const startCodexIntegrationPermit = (
  database: DatabaseSync,
  input: CodexScoped<PermitStartInput>,
): ReplayResult<{
  readonly method: "integration.permit.start";
  readonly permit: PermitProjection;
}> =>
  startIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

/**
 * A permit still dispatching never reached START: the process host keeps the
 * prepared process suspended until START and kills it otherwise, so the
 * vendor executable never ran and leaves nothing to clean up.
 */
const settledReason = (
  reason: PermitTerminalReason,
  context: { readonly clockMs: number; readonly permit: PermitRow },
): PermitTerminalReason => {
  if (reason !== "cleanup_unknown" || context.permit.state !== "dispatching")
    return reason;
  return context.clockMs >= context.permit.expiresAtMs ? "expired" : "failed";
};

const runSettleIntegrationPermit = (
  database: DatabaseSync,
  input: PermitSettleInput,
): PermitSettleResult => {
  const context = readSettleContext(database, input);
  const reason = settledReason(input.reason, context);
  const updated = terminalizePermit(database, {
    permit: context.permit,
    reason,
    recordedAt: context.recordedAt,
    recordedAtMs: context.recordedAtMs,
  });
  if (reason === "cleanup_unknown") {
    fenceAuthorizationCleanupUnknown(database, {
      authorizationRevision: context.permit.authorizationRevision,
      integration: input.integration,
      recordedAt: context.recordedAt,
      recordedAtMs: context.recordedAtMs,
    });
  }
  compactTerminalPermits(database, {
    integration: input.integration,
    recordedAtMs: context.recordedAtMs,
  });
  return {
    method: "integration.permit.settle",
    permit: projectPermit(updated),
  };
};

const requireRevocationStartedAtMs = (
  revocationStartedAt: null | string,
): number => {
  if (revocationStartedAt !== null) {
    return parseNodeClockRecordedAtMs(
      revocationStartedAt,
      "The authorization revocation start timestamp",
    );
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The revoking authorization is missing revocation_started_at.",
  );
};

/**
 * A `cleanup_unknown` that fences its authorization never records before the
 * authorization's creation, or its revocation's start while it revokes. A
 * dispatching permit never fences, so it has no such floor.
 */
const cleanupUnknownFloorMs = (
  database: DatabaseSync,
  input: PermitSettleInput,
  permit: PermitRow,
): number => {
  if (input.reason !== "cleanup_unknown" || permit.state === "dispatching")
    return 0;
  const authorization = readAuthorizationRevision(
    database,
    input.integration,
    permit.authorizationRevision,
  );
  if (authorization?.state === "revoking")
    return requireRevocationStartedAtMs(authorization.revocationStartedAt);
  return authorization?.state === "active"
    ? parseNodeClockRecordedAtMs(
        authorization.createdAt,
        "The authorization creation timestamp",
      )
    : 0;
};

/**
 * The time a settlement records. A permit settles because its process
 * ended, which no refusal can undo, so a wall clock that stepped back never
 * refuses it: the settlement records the latest time the store or this
 * permit already recorded instead (see `replay-store.ts`). The clock's own
 * time decides whether a permit that never started had expired.
 */
const readSettleContext = (
  database: DatabaseSync,
  input: PermitSettleInput,
): {
  readonly clockMs: number;
  readonly permit: PermitRow;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
} => {
  const clockMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit settlement timestamp",
  );
  const permit = readSettlePermit(database, input);
  const recorded = recordedTimeAfter(
    database,
    { recordedAt: input.recordedAt, recordedAtMs: clockMs },
    Math.max(
      latestPermitLifecycleTimestampMs(permit),
      cleanupUnknownFloorMs(database, input, permit),
    ),
  );
  return { clockMs, permit, ...recorded };
};

const readAuthorizationForCleanupUnknown = (
  database: DatabaseSync,
  input: IntegrationScope & { readonly authorizationRevision: number },
) => {
  const authorization = readAuthorizationRevision(
    database,
    input.integration,
    input.authorizationRevision,
  );
  if (authorization !== undefined) {
    return authorization;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The permit authorization revision no longer exists.",
  );
};

const assertCleanupUnknownFromActiveMonotonic = (
  authorization: ReturnType<typeof readAuthorizationForCleanupUnknown>,
  recordedAtMs: number,
): void => {
  requireMonotonicTimestamp(
    recordedAtMs,
    parseNodeClockRecordedAtMs(
      authorization.createdAt,
      "The authorization creation timestamp",
    ),
    "The permit settlement timestamp",
  );
};

const assertCleanupUnknownFromRevokingMonotonic = (
  authorization: ReturnType<typeof readAuthorizationForCleanupUnknown>,
  recordedAtMs: number,
): void => {
  requireMonotonicTimestamp(
    recordedAtMs,
    requireRevocationStartedAtMs(authorization.revocationStartedAt),
    "The permit settlement timestamp",
  );
};

const assertCleanupUnknownAuthorizationState = (
  authorization: ReturnType<typeof readAuthorizationForCleanupUnknown>,
  recordedAtMs: number,
): boolean => {
  if (authorization.state === "cleanup_unknown") {
    return false;
  }
  if (authorization.state === "active") {
    assertCleanupUnknownFromActiveMonotonic(authorization, recordedAtMs);
    return true;
  }
  if (authorization.state === "revoking") {
    assertCleanupUnknownFromRevokingMonotonic(authorization, recordedAtMs);
    return true;
  }
  throw makeNodeRuntimeError(
    "storage_conflict",
    "The integration authorization revision is no longer valid for cleanup_unknown fencing.",
    true,
  );
};

const persistCleanupUnknownAuthorization = (
  database: DatabaseSync,
  input: {
    readonly authorizationRevision: number;
    readonly recordedAt: string;
  },
): void => {
  const changes = Number(
    database
      .prepare(UPDATE_AUTHORIZATION_CLEANUP_UNKNOWN_SQL)
      .run(
        input.recordedAt,
        input.recordedAt,
        input.recordedAt,
        input.authorizationRevision,
      ).changes,
  );
  if (changes === 1) {
    return;
  }
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The integration authorization cleanup_unknown fence was not persisted.",
  );
};

const fenceAuthorizationCleanupUnknown = (
  database: DatabaseSync,
  input: IntegrationScope & {
    readonly authorizationRevision: number;
    readonly recordedAt: string;
    readonly recordedAtMs: number;
  },
): void => {
  const authorization = readAuthorizationForCleanupUnknown(database, input);
  if (
    !assertCleanupUnknownAuthorizationState(authorization, input.recordedAtMs)
  ) {
    return;
  }
  persistCleanupUnknownAuthorization(database, {
    authorizationRevision: input.authorizationRevision,
    recordedAt: input.recordedAt,
  });
};

export const settleIntegrationPermit = (
  database: DatabaseSync,
  input: PermitSettleInput,
): ReplayResult<PermitSettleResult> =>
  withReplay(database, { ...input, method: "integration.permit.settle" }, () =>
    runSettleIntegrationPermit(database, input),
  );

export const settleCodexIntegrationPermit = (
  database: DatabaseSync,
  input: CodexScoped<PermitSettleInput>,
): ReplayResult<{
  readonly method: "integration.permit.settle";
  readonly permit: PermitProjection;
}> =>
  settleIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });

/** Revisions stay unique across integrations, so this read serves every vendor. */
export const listCodexRevokingPermitWork = (
  database: DatabaseSync,
  authorizationRevision: string,
): readonly PermitProjection[] => {
  const parsedRevision = parseAuthorizationRevision(authorizationRevision);
  const rows = database
    .prepare(LIST_REVOKING_WORK_SQL)
    .all(parsedRevision) as unknown as readonly PermitRow[];
  return rows.map((row) => projectPermit(row));
};

export const listUnsettledPermits = (
  database: DatabaseSync,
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
    .all(parsedRevision, boundedLimit) as unknown as readonly PermitRow[];
  return rows.map((row) => projectPermit(row));
};

export const listCodexUnsettledPermits = listUnsettledPermits;
