import { parsePersistedPlanPayload } from "./plan-integrity.js";
import { parseOwnerKindsJson } from "./policy.js";
import type {
  AuthorizationProjection,
  AuthorizationRow,
  CodexIntegrationPlanRecord,
  PermitProjection,
  PermitRow,
  PlanRow,
} from "./types.js";

export const projectAuthorization = (
  row: AuthorizationRow,
): AuthorizationProjection => ({
  adapterVersion: row.adapterVersion,
  executablePath: row.executablePath,
  executableSha256: row.executableSha256,
  ownerKinds: parseOwnerKindsJson(row.ownerKindsJson),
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

export const projectPlan = (plan: PlanRow): CodexIntegrationPlanRecord => ({
  createdAt: plan.createdAt,
  expiresAt: plan.expiresAt,
  integration: "codex",
  planBytes: plan.planBytes,
  planDigest: plan.planDigest,
  planId: plan.planId,
  target: {
    adapter: "codex",
    adapterVersion: plan.adapterVersion,
    executableIdentity: parsePersistedPlanPayload(plan.planJson).target
      .executableIdentity,
    executablePath: plan.executablePath,
    executableSha256: plan.executableSha256,
    ownerKinds: parseOwnerKindsJson(plan.ownerKindsJson),
    sandboxPolicyRevision: plan.sandboxPolicyRevision,
    vouchPolicyRevision: plan.vouchPolicyRevision,
  },
});
