import type { PiRpcIntegrationAuthorization } from "@maiaos/protocol";
import { Schema } from "effect";

export const PI_RPC_INTEGRATION = "pi-rpc";
export const PI_RPC_OWNER_KINDS = ["pi-rpc-probe", "pi-rpc-session"] as const;

export type PiRpcOwnerKind = (typeof PI_RPC_OWNER_KINDS)[number];
export type PiRpcAuthorizationState =
  "active" | "cleanup_unknown" | "replaced" | "revoked" | "revoking";
export type PiRpcPermitState =
  "dispatching" | "issued" | "started" | "terminal";
export const piRpcPermitTerminalReasonSchema = Schema.Literals([
  "cleanup_unknown",
  "completed",
  "expired",
  "failed",
  "revoked_after_start",
  "revoked_before_start",
  "stale_policy",
  "stale_revision",
]);
export type PiRpcPermitTerminalReason =
  typeof piRpcPermitTerminalReasonSchema.Type;

export type PiRpcArtifactManifestEntry = {
  readonly byteCount: number;
  readonly executable: boolean;
  readonly ordinal: number;
  readonly relativePath: string;
  readonly sha256: string;
};

export type PiRpcArtifactManifest = {
  readonly closureSha256: string;
  readonly entries: readonly PiRpcArtifactManifestEntry[];
  readonly excludedBinEntryCount: number;
  readonly fileCount: number;
  readonly manifestBytes: number;
  readonly packageManifestSha256: string;
  readonly packageName: string;
  readonly packageRootIdentity: {
    readonly device: number;
    readonly inode: number;
  };
  readonly packageRootPath: string;
  readonly packageVersion: string;
  readonly totalBytes: number;
};

/**
 * Every Node release a stored Pi RPC plan may name, as the protocol's
 * authorization reports it.
 */
export type PiRpcStoredInterpreterVersion =
  PiRpcIntegrationAuthorization["interpreterVersion"];

export type PiRpcIntegrationPlanTarget = {
  readonly adapterVersion: string;
  readonly artifact: PiRpcArtifactManifest & {
    readonly entryIdentity: {
      readonly device: number;
      readonly inode: number;
      readonly sizeBytes: number;
    };
    readonly entryPath: string;
    readonly entrySha256: string;
    readonly interpreterArchitecture: "arm64" | "x64";
    readonly interpreterIdentity: {
      readonly device: number;
      readonly inode: number;
      readonly sizeBytes: number;
    };
    readonly interpreterPath: string;
    readonly interpreterSha256: string;
    readonly interpreterVersion: "24.24.0";
  };
  readonly conversationPolicyRevision: string;
  readonly ownerKinds: readonly PiRpcOwnerKind[];
  readonly vouchPolicyRevision: string;
};

/** A stored plan's artifact, which names the release that planned it. */
export type PiRpcStoredArtifact = Omit<
  PiRpcIntegrationPlanTarget["artifact"],
  "entries" | "interpreterVersion"
> & { readonly interpreterVersion: PiRpcStoredInterpreterVersion };

export type PiRpcIntegrationPlanRecord = {
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly integration: "pi-rpc";
  readonly planBytes: number;
  readonly planDigest: string;
  readonly planId: string;
  readonly target: {
    readonly adapter: "pi-rpc";
    readonly adapterVersion: string;
    readonly artifact: PiRpcStoredArtifact;
    readonly conversationPolicyRevision: string;
    readonly ownerKinds: readonly PiRpcOwnerKind[];
    readonly vouchPolicyRevision: string;
  };
};

export type PiRpcPolicyRevisionSnapshot = {
  readonly adapterVersion: string;
  readonly conversationPolicyRevision: string;
  readonly vouchPolicyRevision: string;
};

export type PiRpcAuthorizationProjection = {
  readonly adapterVersion: string;
  readonly artifact: PiRpcStoredArtifact;
  readonly conversationPolicyRevision: string;
  readonly ownerKinds: readonly PiRpcOwnerKind[];
  readonly planDigest: string;
  readonly planId: string;
  readonly revision: string;
  readonly state: PiRpcAuthorizationState;
  readonly vouchPolicyRevision: string;
};

export type PiRpcPermitProjection = {
  readonly adapterVersion: string;
  readonly authorizationRevision: string;
  readonly closureSha256: string;
  readonly conversationPolicyRevision: string;
  readonly dispatchingAt?: string;
  readonly entrySha256: string;
  readonly expiresAt: string;
  readonly fenceId: string;
  readonly id: string;
  readonly interpreterSha256: string;
  readonly issuedAt: string;
  readonly ownerKind: PiRpcOwnerKind;
  readonly processTreeId?: string;
  readonly runtimeSessionId: string;
  readonly scopeCommandId: string;
  readonly startedAt?: string;
  readonly state: PiRpcPermitState;
  readonly terminalAt?: string;
  readonly terminalReason?: PiRpcPermitTerminalReason;
  readonly vouchPolicyRevision: string;
};

export type PiRpcCommandInput = {
  readonly commandId: string;
  readonly recordedAt: string;
  readonly requestDigest: string;
};

export type PiRpcReplayMethod =
  | "integration.apply.pi-rpc"
  | "integration.permit.dispatch.pi-rpc"
  | "integration.permit.issue.pi-rpc"
  | "integration.permit.settle.pi-rpc"
  | "integration.permit.start.pi-rpc"
  | "integration.plan.pi-rpc"
  | "integration.remove.pi-rpc"
  | "integration.remove.settle.pi-rpc";

export type PiRpcReplayResult<T> = T & {
  readonly delivery: "duplicate" | "new";
};
