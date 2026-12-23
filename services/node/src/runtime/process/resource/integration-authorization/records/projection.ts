import { makeNodeRuntimeError } from "../../../../errors/index.js";

import type {
  AuthorizationProjection,
  AuthorizationRow,
  IntegrationPlanRecord,
  PermitProjection,
  PermitRow,
  PlanRow,
  VendorIntegration,
} from "./contract.js";
import { parsePersistedPlanPayload } from "./plan-integrity.js";
import { parseOwnerKindsJson, requireVendorIntegration } from "./policy.js";

export const projectAuthorization = (
  row: AuthorizationRow,
): AuthorizationProjection => ({
  adapterVersion: row.adapterVersion,
  executablePath: row.executablePath,
  executableSha256: row.executableSha256,
  ownerKinds: parseOwnerKindsJson(
    row.ownerKindsJson,
    requireVendorIntegration(row.integration, "storage_corrupt"),
  ),
  planDigest: row.planDigest,
  planId: row.planId,
  revision: row.authorizationRevision.toString(),
  sandboxPolicyRevision: row.sandboxPolicyRevision,
  state: row.state,
  vouchPolicyRevision: row.vouchPolicyRevision,
});

export const projectPermit = (permit: PermitRow): PermitProjection => ({
  adapterVersion: permit.adapterVersion,
  authorizationRevision: permit.authorizationRevision.toString(),
  ...(permit.containmentJson === null
    ? {}
    : { containmentJson: permit.containmentJson }),
  dispatchingAt: permit.dispatchingAt ?? undefined,
  executableSha256: permit.executableSha256,
  expiresAt: permit.expiresAt,
  fenceId: permit.fenceId,
  id: permit.permitId,
  issuedAt: permit.issuedAt,
  ownerKind: permit.ownerKind,
  processTreeId: permit.processTreeId ?? undefined,
  sandboxPolicyRevision: permit.sandboxPolicyRevision,
  scopeCommandId: permit.scopeCommandId,
  ...(permit.scopeSessionId === null
    ? {}
    : { scopeSessionId: permit.scopeSessionId }),
  startedAt: permit.startedAt ?? undefined,
  state: permit.state,
  terminalAt: permit.terminalAt ?? undefined,
  terminalReason: permit.terminalReason ?? undefined,
  vouchPolicyRevision: permit.vouchPolicyRevision,
});

const requirePlanIntegration = (
  plan: PlanRow,
  integration: VendorIntegration,
): void => {
  if (plan.integration === integration) return;
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The persisted integration plan targets a different integration.",
  );
};

export const projectPlan = <TIntegration extends VendorIntegration>(
  plan: PlanRow,
  integration: TIntegration,
): IntegrationPlanRecord<TIntegration> => {
  requirePlanIntegration(plan, integration);
  return {
    createdAt: plan.createdAt,
    expiresAt: plan.expiresAt,
    integration,
    planBytes: plan.planBytes,
    planDigest: plan.planDigest,
    planId: plan.planId,
    target: {
      adapter: integration,
      adapterVersion: plan.adapterVersion,
      executableIdentity: parsePersistedPlanPayload(plan.planJson).target
        .executableIdentity,
      executablePath: plan.executablePath,
      executableSha256: plan.executableSha256,
      ownerKinds: parseOwnerKindsJson(plan.ownerKindsJson, integration),
      sandboxPolicyRevision: plan.sandboxPolicyRevision,
      vouchPolicyRevision: plan.vouchPolicyRevision,
    },
  };
};
