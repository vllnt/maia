import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Schema } from "effect";

export const CODEX_INTEGRATION = "codex";

export const CLAUDE_CODE_INTEGRATION = EXECUTOR_IDS.claudeCode;

export const CODEX_OWNER_KINDS = ["codex-probe", "codex-session"] as const;

/**
 * Claude Code runs for Sessions and for a new account's `claude auth login`.
 * An approval from before the sign-in owner keeps Sessions alone until the
 * owner applies the integration again.
 */
export const CLAUDE_CODE_OWNER_KINDS = [
  "claude-code-login",
  "claude-code-session",
] as const;

/** maia-agent runs official Pi RPC for Sessions alone (D-447). */
export const MAIA_AGENT_OWNER_KINDS = ["maia-agent-session"] as const;

/** pi runs the official Pi RPC for Sessions alone (D-447). */
export const PI_OWNER_KINDS = ["pi-session"] as const;

/** Antigravity runs its ACP server for Sessions alone (H4). */
export const ANTIGRAVITY_OWNER_KINDS = ["antigravity-session"] as const;

/** grok-cli runs its ACP server for Sessions alone (H4). */
export const GROK_CLI_OWNER_KINDS = ["grok-cli-session"] as const;

export type CodexOwnerKind = (typeof CODEX_OWNER_KINDS)[number];

export type ClaudeCodeOwnerKind = (typeof CLAUDE_CODE_OWNER_KINDS)[number];

/**
 * Per-vendor registry. A new vendor adds one entry here, widens the storage
 * CHECK constraints in a migration, and registers its process owner kind.
 */
export const VENDOR_INTEGRATIONS = Object.freeze([
  Object.freeze({
    integration: CLAUDE_CODE_INTEGRATION,
    /** Human name for storage error messages. */
    label: "Claude Code",
    ownerKinds: CLAUDE_CODE_OWNER_KINDS,
  }),
  Object.freeze({
    integration: CODEX_INTEGRATION,
    label: "Codex",
    ownerKinds: CODEX_OWNER_KINDS,
  }),
  Object.freeze({
    integration: EXECUTOR_IDS.maiaAgent,
    label: "Maia agent",
    ownerKinds: MAIA_AGENT_OWNER_KINDS,
  }),
  Object.freeze({
    integration: EXECUTOR_IDS.pi,
    label: "Pi",
    ownerKinds: PI_OWNER_KINDS,
  }),
  Object.freeze({
    integration: EXECUTOR_IDS.antigravity,
    label: "Antigravity",
    ownerKinds: ANTIGRAVITY_OWNER_KINDS,
  }),
  Object.freeze({
    integration: EXECUTOR_IDS.grokCli,
    label: "Grok",
    ownerKinds: GROK_CLI_OWNER_KINDS,
  }),
] as const);

type VendorIntegrationDescriptors = (typeof VENDOR_INTEGRATIONS)[number];

/** A vendor CLI whose exact binary a human authorizes before Maia launches it. */
export type VendorIntegration = VendorIntegrationDescriptors["integration"];

export type VendorIntegrationDescriptor<
  TIntegration extends VendorIntegration,
> = Extract<
  VendorIntegrationDescriptors,
  { readonly integration: TIntegration }
>;

type VendorOwnerKindMap = {
  readonly [
    TIntegration in VendorIntegration
  ]: VendorIntegrationDescriptor<TIntegration>["ownerKinds"][number];
};

export type OwnerKindOf<TIntegration extends VendorIntegration> =
  VendorOwnerKindMap[TIntegration];

export type VendorOwnerKind = OwnerKindOf<VendorIntegration>;

export const vendorIntegrationDescriptor = <
  TIntegration extends VendorIntegration,
>(
  integration: TIntegration,
): VendorIntegrationDescriptor<TIntegration> => {
  const descriptor = VENDOR_INTEGRATIONS.find(
    (candidate): candidate is VendorIntegrationDescriptor<TIntegration> =>
      candidate.integration === integration,
  );
  if (descriptor === undefined) {
    throw new TypeError(`Unknown vendor integration: ${integration}`);
  }
  return descriptor;
};

export type CommandInput = {
  readonly commandId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

export type ReplayResult<T> = T & { readonly delivery: "duplicate" | "new" };

export type IntegrationReplayMethod =
  | "integration.permit.dispatch"
  | "integration.permit.issue"
  | "integration.permit.settle"
  | "integration.permit.start"
  | `integration.apply.${VendorIntegration}`
  | `integration.plan.${VendorIntegration}`
  | `integration.remove.${VendorIntegration}`
  | `integration.remove.settle.${VendorIntegration}`;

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
  readonly integration: string;
  readonly ownerKindsJson: string;
  readonly planDigest: string;
  readonly planId: string;
  readonly revocationStartedAt: null | string;
  readonly sandboxPolicyRevision: string;
  readonly state: AuthorizationState;
  readonly vouchPolicyRevision: string;
};

const permitStateSchema = Schema.Literals([
  "dispatching",
  "issued",
  "started",
  "terminal",
]);
export type PermitState = typeof permitStateSchema.Type;

export const permitTerminalReasonSchema = Schema.Literals([
  "cleanup_unknown",
  "completed",
  "expired",
  "failed",
  "revoked_after_start",
  "revoked_before_start",
  "stale_policy",
  "stale_revision",
]);
export type PermitTerminalReason = typeof permitTerminalReasonSchema.Type;

export const permitRowSchema = Schema.Struct({
  adapterVersion: Schema.String,
  authorizationRevision: Schema.Number,
  containmentJson: Schema.NullOr(Schema.String),
  dispatchingAt: Schema.NullOr(Schema.String),
  dispatchingAtMs: Schema.NullOr(Schema.Number),
  executableSha256: Schema.String,
  expiresAt: Schema.String,
  expiresAtMs: Schema.Number,
  fenceId: Schema.String,
  integration: Schema.String,
  issuedAt: Schema.String,
  issuedAtMs: Schema.Number,
  ownerKind: Schema.Literals(
    VENDOR_INTEGRATIONS.flatMap((descriptor) => descriptor.ownerKinds),
  ),
  permitId: Schema.String,
  processTreeId: Schema.NullOr(Schema.String),
  sandboxPolicyRevision: Schema.String,
  scopeCommandId: Schema.String,
  scopeSessionId: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  startedAtMs: Schema.NullOr(Schema.Number),
  state: permitStateSchema,
  terminalAt: Schema.NullOr(Schema.String),
  terminalAtMs: Schema.NullOr(Schema.Number),
  terminalReason: Schema.NullOr(permitTerminalReasonSchema),
  vouchPolicyRevision: Schema.String,
});
export type PermitRow = typeof permitRowSchema.Type;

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

export type IntegrationPlanTarget = CodexIntegrationPlanTarget;

export type IntegrationPlanRecord<TIntegration extends VendorIntegration> = {
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly integration: TIntegration;
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly target: {
    readonly adapter: TIntegration;
    readonly adapterVersion: string;
    readonly executableIdentity: {
      readonly device: string;
      readonly inode: string;
      readonly sizeBytes: string;
    };
    readonly executablePath: string;
    readonly executableSha256: string;
    readonly ownerKinds: readonly OwnerKindOf<TIntegration>[];
    readonly sandboxPolicyRevision: string;
    readonly vouchPolicyRevision: string;
  };
};

export type CodexIntegrationPlanRecord = IntegrationPlanRecord<"codex">;

export type ClaudeCodeIntegrationPlanRecord = IntegrationPlanRecord<
  typeof EXECUTOR_IDS.claudeCode
>;

export type CodexPolicyRevisionSnapshot = {
  readonly adapterVersion: string;
  readonly sandboxPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

export type IntegrationPolicyRevisionSnapshot = CodexPolicyRevisionSnapshot;

export type AuthorizationProjection = {
  readonly adapterVersion: string;
  readonly executablePath: string;
  readonly executableSha256: string;
  readonly ownerKinds: readonly VendorOwnerKind[];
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
  /** Where the host keeps a started tree, as its manager recorded it. */
  readonly containmentJson?: string;
  readonly dispatchingAt?: string;
  readonly executableSha256: string;
  readonly expiresAt: string;
  readonly fenceId: string;
  readonly id: string;
  readonly issuedAt: string;
  readonly ownerKind: VendorOwnerKind;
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
