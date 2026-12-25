import { makeNodeRuntimeError } from "../../../../errors/index.js";
import type { AuthorizationDatabase } from "../records/index.js";
import {
  CODEX_INTEGRATION,
  type CommandInput,
  type IntegrationPolicyRevisionSnapshot,
  parseAuthorizationRevision,
  parseNodeClockRecordedAtMs,
  type PermitProjection,
  type PermitRow,
  projectPermit,
  type ReplayResult,
  requireBoundedIdentifier,
  requireMonotonicTimestamp,
  withReplay,
} from "../records/index.js";

import {
  type CodexScoped,
  type IntegrationScope,
  nullValue,
  readPermitOrCorrupt,
  requirePermitForTransition,
  requirePermitState,
  requirePolicyInput,
  resolveTransitionGuardDenial,
} from "./transition.js";

const UPDATE_STARTED_SQL = `UPDATE integration_authorization_permits
  SET state = 'started',
      started_at = ?,
      started_at_ms = ?,
      process_tree_id = ?,
      containment_json = ?
  WHERE permit_id = ?`;

type PermitStartInput = CommandInput &
  IntegrationScope & {
    /** Where the host keeps the tree; absent, a crash leaves it fenced. */
    readonly containmentJson?: string;
    readonly permitId: string;
    readonly policy: IntegrationPolicyRevisionSnapshot;
    readonly processTreeId: string;
    readonly revision: string;
  };

type PermitStartResult = {
  readonly method: "integration.permit.start";
  readonly permit: PermitProjection;
};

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
  database: AuthorizationDatabase,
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
  return { parsed, permit };
};

const persistStartedPermit = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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

export const startIntegrationPermit = (
  database: AuthorizationDatabase,
  input: PermitStartInput,
): ReplayResult<PermitStartResult> =>
  withReplay(database, { ...input, method: "integration.permit.start" }, () =>
    runStartIntegrationPermit(database, input),
  );

export const startCodexIntegrationPermit = (
  database: AuthorizationDatabase,
  input: CodexScoped<PermitStartInput>,
): ReplayResult<{
  readonly method: "integration.permit.start";
  readonly permit: PermitProjection;
}> =>
  startIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });
