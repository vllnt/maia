import { makeNodeRuntimeError } from "../../../errors/index.js";

import type { IntegrationScope } from "./apply-authorization.js";
import { requireRevocationTimestampNotBeforePermitLifecycle } from "./begin-revocation.js";
import type { AuthorizationDatabase } from "./records/index.js";
import {
  type AuthorizationProjection,
  type AuthorizationRow,
  CODEX_INTEGRATION,
  type CommandInput,
  type ReplayResult,
  type VendorIntegration,
} from "./records/index.js";
import { countUnsettledPermits, latestAuthorization } from "./records/index.js";
import {
  parseNodeClockRecordedAtMs,
  requireMonotonicTimestamp,
} from "./records/index.js";
import { projectAuthorization } from "./records/index.js";
import { withReplay } from "./records/index.js";

type SettleRevocationInput<TIntegration extends VendorIntegration> =
  CommandInput &
    IntegrationScope<TIntegration> & {
      readonly outcome: "cleanup_unknown" | "revoked";
    };

type SettleRevocationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly method: `integration.remove.settle.${TIntegration}`;
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

type ShownIntegrationAuthorization =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    };

const readLatestRevokingAuthorization = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: SettleRevocationInput<TIntegration>,
): SettleRevocationResult<TIntegration> => {
  const latest = readLatestRevokingAuthorization(database, input.integration);
  const remaining = settleRevocationTimeline(database, input, latest);
  persistRevocationOutcome(database, latest.authorizationRevision, {
    outcome: input.outcome,
    recordedAt: input.recordedAt,
  });
  const authorization = projectAuthorization(
    readUpdatedAuthorizationOrCorrupt(database, input.integration),
  );
  return {
    authorization,
    method: `integration.remove.settle.${input.integration}`,
    recordedAt: input.recordedAt,
    remainingUnsettledPermits: remaining,
  };
};

const settleRevocationTimeline = (
  database: AuthorizationDatabase,
  input: SettleRevocationInput<VendorIntegration>,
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

export const settleIntegrationRevocation = <
  TIntegration extends VendorIntegration,
>(
  database: AuthorizationDatabase,
  input: SettleRevocationInput<TIntegration>,
): ReplayResult<SettleRevocationResult<TIntegration>> =>
  withReplay(
    database,
    { ...input, method: `integration.remove.settle.${input.integration}` },
    () => runSettleIntegrationRevocation(database, input),
  );

export const settleCodexIntegrationRevocation = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
): ShownIntegrationAuthorization =>
  showIntegrationAuthorization(database, CODEX_INTEGRATION);
