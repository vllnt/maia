import type { Effect, Scope } from "effect";

import type { NodeRuntimeError } from "../../../errors/index.js";
import type { VendorIntegration } from "../integration-authorization/index.js";

import type {
  ManagedAdoptedTerminalProcess,
  ManagedProcess,
  ManagedTerminalAdoption,
  ProcessLaunchAuthorization,
  ProcessResourceLaunchRequest,
  ProcessResourceManagerService,
} from "./contract.js";

/** Takes back the Terminal of a helper that kept its tree under a lease. */
export const processResourceManagerAdopt = Symbol(
  "@maiaos/node/runtime/process/resource/adopt",
);

export const processResourceManagerAuthorizedSpawn = Symbol(
  "@maiaos/node/runtime/process/resource/authorized-spawn",
);

export const processResourceManagerRevokeCodexAuthorization = Symbol(
  "@maiaos/node/runtime/process/resource/revoke-codex-authorization",
);

/** Revokes the live trees of one vendor integration authorization revision. */
export const processResourceManagerRevokeIntegrationAuthorization = Symbol(
  "@maiaos/node/runtime/process/resource/revoke-integration-authorization",
);

export const processResourceManagerRevokePiRpcAuthorization = Symbol(
  "@maiaos/node/runtime/process/resource/revoke-pi-rpc-authorization",
);

export const processResourceManagerVerifyInvocationAttachmentOwner = Symbol(
  "@maiaos/node/runtime/process/resource/verify-invocation-attachment-owner",
);

/**
 * Registers the tree with the manager and fences it, like a launch would. It
 * fails with `transport_failed` and registers nothing when no helper answers,
 * its lease ended or it refuses the token. `request`'s
 * `interactiveTerminal.nativeOperationSequence` is the last Terminal operation
 * the helper acknowledged. The Terminal says how much output the helper had
 * sent to earlier Nodes.
 */
export type ProcessResourceManagerAdopt = (input: {
  readonly adoption: ManagedTerminalAdoption;
  readonly request: ProcessResourceLaunchRequest;
}) => Effect.Effect<
  ManagedAdoptedTerminalProcess,
  NodeRuntimeError,
  Scope.Scope
>;

export type ProcessResourceManagerAuthorizedSpawn = (
  request: ProcessResourceLaunchRequest,
  authorization?: ProcessLaunchAuthorization,
) => Effect.Effect<ManagedProcess, NodeRuntimeError, Scope.Scope>;

export type CodexAuthorizationCleanup = {
  readonly matchedTrees: number;
  readonly state: "clean" | "cleanup_unknown";
};

export type ProcessResourceManagerRevokeCodexAuthorization = (
  authorizationRevision: string,
) => Effect.Effect<CodexAuthorizationCleanup, NodeRuntimeError>;

export type ProcessResourceManagerRevokeIntegrationAuthorization = (input: {
  readonly authorizationRevision: string;
  readonly integration: VendorIntegration;
}) => Effect.Effect<CodexAuthorizationCleanup, NodeRuntimeError>;

export type PiRpcAuthorizationCleanup = CodexAuthorizationCleanup;

export type ProcessResourceManagerRevokePiRpcAuthorization = (
  authorizationRevision: string,
) => Effect.Effect<PiRpcAuthorizationCleanup, NodeRuntimeError>;

export type ProcessResourceManagerWithAdoption =
  ProcessResourceManagerService & {
    readonly [processResourceManagerAdopt]: ProcessResourceManagerAdopt;
  };

export type ProcessResourceManagerWithAuthorizedSpawn =
  ProcessResourceManagerService & {
    readonly [processResourceManagerAuthorizedSpawn]: ProcessResourceManagerAuthorizedSpawn;
  };

export type ProcessResourceManagerWithCodexRevocation =
  ProcessResourceManagerService & {
    readonly [processResourceManagerRevokeCodexAuthorization]: ProcessResourceManagerRevokeCodexAuthorization;
  };

export type ProcessResourceManagerWithIntegrationRevocation =
  ProcessResourceManagerService & {
    readonly [processResourceManagerRevokeIntegrationAuthorization]: ProcessResourceManagerRevokeIntegrationAuthorization;
  };

export type ProcessResourceManagerWithPiRpcRevocation =
  ProcessResourceManagerService & {
    readonly [processResourceManagerRevokePiRpcAuthorization]: ProcessResourceManagerRevokePiRpcAuthorization;
  };

export type ProcessResourceManagerVerifyInvocationAttachmentOwner = (
  processOwnerId: string,
) => Effect.Effect<void, NodeRuntimeError>;

export type ProcessResourceManagerWithInvocationAttachmentOwnerVerification =
  ProcessResourceManagerService & {
    readonly [processResourceManagerVerifyInvocationAttachmentOwner]: ProcessResourceManagerVerifyInvocationAttachmentOwner;
  };

export const hasAdoption = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithAdoption =>
  processResourceManagerAdopt in manager;

export const hasAuthorizedSpawn = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithAuthorizedSpawn =>
  processResourceManagerAuthorizedSpawn in manager;

export const hasCodexAuthorizationRevocation = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithCodexRevocation =>
  processResourceManagerRevokeCodexAuthorization in manager;

export const hasIntegrationAuthorizationRevocation = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithIntegrationRevocation =>
  processResourceManagerRevokeIntegrationAuthorization in manager;

export const hasPiRpcAuthorizationRevocation = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithPiRpcRevocation =>
  processResourceManagerRevokePiRpcAuthorization in manager;

export const hasInvocationAttachmentOwnerVerification = (
  manager: ProcessResourceManagerService,
): manager is ProcessResourceManagerWithInvocationAttachmentOwnerVerification =>
  processResourceManagerVerifyInvocationAttachmentOwner in manager;
