import { makeNodeRuntimeError } from "../../../../errors/index.js";
import type { AuthorizationDatabase } from "../records/index.js";
import {
  activeAuthorization,
  integrationLabel,
  type IntegrationPolicyRevisionSnapshot,
  type PermitRow,
  type PermitTerminalReason,
  readPermit,
  requireBoundedIdentifier,
  requireBoundedRevision,
  type VendorIntegration,
} from "../records/index.js";

const UPDATE_PERMIT_TERMINAL_SQL = `UPDATE integration_authorization_permits
  SET state = 'terminal',
      terminal_reason = ?,
      terminal_at = ?,
      terminal_at_ms = ?
  WHERE permit_id = ?`;

export const nullValue: null = JSON.parse("null");

type TransitionInput = {
  readonly permit: PermitRow;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
};

export type TransitionGuardInput = TransitionInput & {
  readonly expectedRevision: number;
  readonly integration: VendorIntegration;
  readonly policy: IntegrationPolicyRevisionSnapshot;
};

export type IntegrationScope = { readonly integration: VendorIntegration };

export type CodexScoped<TInput> = Omit<TInput, "integration">;

export const requirePolicyInput = (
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
export const requirePermitForTransition = (
  database: AuthorizationDatabase,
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

export const readPermitOrCorrupt = (
  database: AuthorizationDatabase,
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

export const terminalizePermit = (
  database: AuthorizationDatabase,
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
  database: AuthorizationDatabase,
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

export const resolveTransitionGuardDenial = (
  database: AuthorizationDatabase,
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

export const requirePermitState = (
  permit: PermitRow,
  expected: PermitRow["state"],
  message: string,
): void => {
  if (permit.state === expected) {
    return;
  }
  throw makeNodeRuntimeError("storage_conflict", message, true);
};
