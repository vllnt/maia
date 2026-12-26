import { makeNodeRuntimeError } from "../../../../errors/index.js";
import type { AuthorizationDatabase } from "../records/index.js";
import {
  CODEX_INTEGRATION,
  type CommandInput,
  compactTerminalPermits,
  parseNodeClockRecordedAtMs,
  type PermitProjection,
  type PermitRow,
  type PermitTerminalReason,
  projectPermit,
  readAuthorizationRevision,
  type ReplayResult,
  requireMonotonicTimestamp,
  withReplay,
} from "../records/index.js";

import {
  type CodexScoped,
  type IntegrationScope,
  requirePermitForTransition,
  terminalizePermit,
} from "./transition.js";

const UPDATE_AUTHORIZATION_CLEANUP_UNKNOWN_SQL = `UPDATE integration_authorization_revisions
  SET state = 'cleanup_unknown',
      revocation_started_at = COALESCE(revocation_started_at, ?),
      cleanup_unknown_at = ?,
      updated_at = ?
  WHERE authorization_revision = ?
    AND state IN ('active', 'revoking')`;

type PermitSettleInput = CommandInput &
  IntegrationScope & {
    readonly permitId: string;
    readonly reason: PermitTerminalReason;
  };

type PermitSettleResult = {
  readonly method: "integration.permit.settle";
  readonly permit: PermitProjection;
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

const readSettlePermit = (
  database: AuthorizationDatabase,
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

/**
 * A permit still dispatching never reached START: the process host keeps the
 * prepared process suspended until START and kills it otherwise, so the
 * vendor executable never ran and leaves nothing to clean up.
 */
const settledReason = (
  reason: PermitTerminalReason,
  context: { readonly permit: PermitRow; readonly recordedAtMs: number },
): PermitTerminalReason => {
  if (reason !== "cleanup_unknown" || context.permit.state !== "dispatching")
    return reason;
  return context.recordedAtMs >= context.permit.expiresAtMs
    ? "expired"
    : "failed";
};

const runSettleIntegrationPermit = (
  database: AuthorizationDatabase,
  input: PermitSettleInput,
): PermitSettleResult => {
  const context = readSettleContext(database, input);
  const reason = settledReason(input.reason, context);
  const updated = terminalizePermit(database, {
    permit: context.permit,
    reason,
    recordedAt: input.recordedAt,
    recordedAtMs: context.recordedAtMs,
  });
  if (reason === "cleanup_unknown") {
    fenceAuthorizationCleanupUnknown(database, {
      authorizationRevision: context.permit.authorizationRevision,
      integration: input.integration,
      recordedAt: input.recordedAt,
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

const readSettleContext = (
  database: AuthorizationDatabase,
  input: PermitSettleInput,
): {
  readonly permit: PermitRow;
  readonly recordedAtMs: number;
} => {
  const recordedAtMs = parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The permit settlement timestamp",
  );
  const permit = readSettlePermit(database, input);
  requireMonotonicTimestamp(
    recordedAtMs,
    latestPermitLifecycleTimestampMs(permit),
    "The permit settlement timestamp",
  );
  return { permit, recordedAtMs };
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

const readAuthorizationForCleanupUnknown = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: PermitSettleInput,
): ReplayResult<PermitSettleResult> =>
  withReplay(database, { ...input, method: "integration.permit.settle" }, () =>
    runSettleIntegrationPermit(database, input),
  );

export const settleCodexIntegrationPermit = (
  database: AuthorizationDatabase,
  input: CodexScoped<PermitSettleInput>,
): ReplayResult<{
  readonly method: "integration.permit.settle";
  readonly permit: PermitProjection;
}> =>
  settleIntegrationPermit(database, {
    ...input,
    integration: CODEX_INTEGRATION,
  });
