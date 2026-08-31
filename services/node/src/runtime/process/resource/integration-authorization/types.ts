export const CODEX_INTEGRATION = "codex";

export const CODEX_OWNER_KINDS = ["codex-probe", "codex-session"] as const;

export type CodexOwnerKind = (typeof CODEX_OWNER_KINDS)[number];

export type CommandInput = {
  readonly commandId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

export type ReplayResult<T> = T & { readonly delivery: "duplicate" | "new" };

export type IntegrationReplayMethod =
  | "integration.apply.codex"
  | "integration.permit.dispatch"
  | "integration.permit.issue"
  | "integration.permit.settle"
  | "integration.permit.start"
  | "integration.plan.codex"
  | "integration.remove.codex"
  | "integration.remove.settle.codex";

export type ReplayRow = {
  readonly method: IntegrationReplayMethod;
  readonly requestDigest: string;
  readonly resultJson: string;
};

export type PlanRow = {
  readonly adapterVersion: string;
  readonly createdAt: string;
  readonly createdAtMs: number;
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly integration: string;
  readonly ownerKindsJson: string;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly planJson: string;
  readonly sandboxPolicyRevision: string;
  readonly targetAdapter: string;
  readonly targetCount: number;
  readonly vouchPolicyRevision: string;
};

export type AuthorizationState =
  "active" | "cleanup_unknown" | "replaced" | "revoked" | "revoking";

export type AuthorizationRow = {
  readonly adapterVersion: string;
  readonly authorizationRevision: number;
  readonly createdAt: string;
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKindsJson: string;
  readonly planDigest: string;
  readonly planId: string;
  readonly revocationStartedAt: null | string;
  readonly sandboxPolicyRevision: string;
  readonly state: AuthorizationState;
  readonly vouchPolicyRevision: string;
};

export type PermitState = "dispatching" | "issued" | "started" | "terminal";

export type PermitTerminalReason =
  | "cleanup_unknown"
  | "completed"
  | "expired"
  | "failed"
  | "revoked_after_start"
  | "revoked_before_start"
  | "stale_policy"
  | "stale_revision";

export type PermitRow = {
  readonly adapterVersion: string;
  readonly authorizationRevision: number;
  readonly dispatchingAt: null | string;
  readonly dispatchingAtMs: null | number;
  readonly executableSha256: string;
  readonly expiresAt: string;
  readonly expiresAtMs: number;
  readonly fenceId: string;
  readonly integration: string;
  readonly issuedAt: string;
  readonly issuedAtMs: number;
  readonly ownerKind: CodexOwnerKind;
  readonly permitId: string;
  readonly processTreeId: null | string;
  readonly sandboxPolicyRevision: string;
  readonly scopeCommandId: string;
  readonly scopeSessionId: null | string;
  readonly startedAt: null | string;
  readonly startedAtMs: null | number;
  readonly state: PermitState;
  readonly terminalAt: null | string;
  readonly terminalAtMs: null | number;
  readonly terminalReason: null | PermitTerminalReason;
  readonly vouchPolicyRevision: string;
};

export type CodexIntegrationPlanTarget = {
  readonly adapterVersion: string;
  readonly executableIdentity: {
    readonly device: string;
    readonly inode: string;
    readonly sizeBytes: string;
  };
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly string[];
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

export type CodexIntegrationPlanRecord = {
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly integration: "codex";
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly target: {
    readonly adapter: "codex";
    readonly adapterVersion: string;
    readonly executableIdentity: {
      readonly device: string;
      readonly inode: string;
      readonly sizeBytes: string;
    };
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly CodexOwnerKind[];
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
};

export type CodexPolicyRevisionSnapshot = {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

export type AuthorizationProjection = {
  readonly adapterVersion: string;
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly CodexOwnerKind[];
  readonly planDigest: string;
  readonly planId: string;
  readonly revision: string;
  readonly sandboxPolicyRevision: string;
  readonly state: AuthorizationState;
  readonly vouchPolicyRevision: string;
};

export type PermitProjection = {
  readonly adapterVersion: string;
  readonly authorizationRevision: string;
  readonly dispatchingAt?: string;
  readonly executableSha256: string;
  readonly expiresAt: string;
  readonly fenceId: string;
  readonly id: string;
  readonly issuedAt: string;
  readonly ownerKind: CodexOwnerKind;
  readonly processTreeId?: string;
  readonly sandboxPolicyRevision: string;
  readonly scopeCommandId: string;
  readonly scopeSessionId?: string;
  readonly startedAt?: string;
  readonly state: PermitState;
  readonly terminalAt?: string;
  readonly terminalReason?: PermitTerminalReason;
  readonly vouchPolicyRevision: string;
};
