import { randomUUID } from "node:crypto";

import { makeNodeRuntimeError } from "../../../../errors/index.js";
import type { AuthorizationDatabase } from "../records/index.js";
import {
  activeAuthorization,
  CODEX_INTEGRATION,
  type CodexOwnerKind,
  type CommandInput,
  compactTerminalPermits,
  countUnsettledPermits,
  integrationLabel,
  type IntegrationPolicyRevisionSnapshot,
  MAX_UNSETTLED_PER_OWNER_KIND,
  type OwnerKindOf,
  parseNodeClockRecordedAtMs,
  parseOwnerKindsJson,
  PERMIT_EXPIRY_MS,
  type PermitProjection,
  plusMilliseconds,
  projectPermit,
  type ReplayResult,
  requireBoundedIdentifier,
  requireMonotonicTimestamp,
  type VendorIntegration,
  vendorIntegrationDescriptor,
  type VendorOwnerKind,
  withReplay,
} from "../records/index.js";

import {
  type CodexScoped,
  type IntegrationScope,
  nullValue,
  readPermitOrCorrupt,
  requirePolicyInput,
} from "./transition.js";

const INSERT_ISSUED_PERMIT_SQL = `INSERT INTO integration_authorization_permits(
    permit_id, integration, authorization_revision, owner_kind,
    scope_command_id, scope_session_id, executable_sha256,
    adapter_version, sandbox_policy_revision, vouch_policy_revision,
    fence_id, state, issued_at, issued_at_ms, expires_at, expires_at_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?)`;

type ActiveAuthorization = NonNullable<ReturnType<typeof activeAuthorization>>;

type PermitIssueInput<TIntegration extends VendorIntegration> = CommandInput & {
  readonly fenceId: string;
  readonly integration: TIntegration;
  readonly ownerKind: OwnerKindOf<TIntegration>;
  readonly policy: IntegrationPolicyRevisionSnapshot;
  readonly scopeCommandId: string;
  readonly scopeSessionId?: string;
};

type PermitIssueResult = {
  readonly method: "integration.permit.issue";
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

const readActiveAuthorizationForIssue = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: IssuedPermitInsertInput,
): string => {
  const record = buildIssuedPermitRecord(input);
  const parameters = buildIssuedPermitInsertParameters(input, record);
  database.prepare(INSERT_ISSUED_PERMIT_SQL).run(...parameters);
  return record.permitId;
};

const readIssuableAuthorization = (
  database: AuthorizationDatabase,
  input: PermitIssueInput<VendorIntegration>,
  parsed: ReturnType<typeof parseIssueInput>,
): ActiveAuthorization => {
  const active = readActiveAuthorizationForIssue(database, input.integration);
  assertAuthorizationCreationPrecedesIssue(parsed.recordedAtMs, active);
  assertIssuePolicyMatchesAuthorization(parsed.policy, active);
  assertOwnerKindAllowlisted(input.ownerKind, {
    active,
    integration: input.integration,
  });
  assertPermitCapacity(database, active, input.ownerKind);
  return active;
};

const runIssueIntegrationPermit = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: PermitIssueInput<TIntegration>,
): ReplayResult<PermitIssueResult> =>
  withReplay(database, { ...input, method: "integration.permit.issue" }, () =>
    runIssueIntegrationPermit(database, input),
  );

export const issueCodexIntegrationPermit = (
  database: AuthorizationDatabase,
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
