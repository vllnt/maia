import { makeNodeRuntimeError } from "../../../errors/index.js";

import {
  type IntegrationScope,
  replayOperation,
} from "./apply-authorization.js";
import type { AuthorizationDatabase } from "./records/index.js";
import {
  activeAuthorization,
  type AuthorizationProjection,
  type AuthorizationRow,
  CODEX_INTEGRATION,
  type CommandInput,
  compactTerminalPermits,
  integrationLabel,
  latestAuthorization,
  maxPermitLifecycleTimestampMs,
  parseNodeClockRecordedAtMs,
  projectAuthorization,
  type ReplayResult,
  requireMonotonicTimestamp,
  requireVendorIntegration,
  type VendorIntegration,
  withReplay,
} from "./records/index.js";

type BeginRevocationInput<TIntegration extends VendorIntegration> =
  CommandInput &
    IntegrationScope<TIntegration> & {
      readonly onNewResult?: (
        result: BeginRevocationResult<TIntegration>,
      ) => void;
    };

type BeginRevocationResult<TIntegration extends VendorIntegration> = {
  readonly authorization: AuthorizationProjection;
  readonly invalidatedIssuedPermits: number;
  readonly method: `integration.remove.${TIntegration}`;
  readonly recordedAt: string;
};

type BeginRevocationContext = {
  readonly active: AuthorizationRow;
  readonly recordedAtMs: number;
};

const parseBeginRevocationContext = (
  database: AuthorizationDatabase,
  input: CommandInput & IntegrationScope<VendorIntegration>,
): BeginRevocationContext => ({
  active: readActiveAuthorizationForRevocation(database, input.integration),
  recordedAtMs: parseNodeClockRecordedAtMs(
    input.recordedAt,
    "The integration remove timestamp",
  ),
});

const assertBeginRevocationMonotonicity = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
  input: CommandInput & IntegrationScope<VendorIntegration>,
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
  compactTerminalPermits(database, {
    integration: input.integration,
    recordedAtMs: context.recordedAtMs,
  });
  return { active: context.active, invalidatedIssuedPermits };
};

/**
 * Remove starts from the active authorization, or retires one fenced as
 * cleanup_unknown: the person asks again, and the process manager's answer
 * for the trees it still owns decides whether it ends revoked.
 */
const readActiveAuthorizationForRevocation = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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

export const requireRevocationTimestampNotBeforePermitLifecycle = (input: {
  readonly authorizationRevision: number;
  readonly database: AuthorizationDatabase;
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
    recordedAt: input.recordedAt,
  };
};

export const beginIntegrationRevocation = <
  TIntegration extends VendorIntegration,
>(
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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
