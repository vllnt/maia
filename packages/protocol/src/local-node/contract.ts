import type {
  ReceiptGetParameters,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
} from "../command-receipt/contract.js";
import type {
  ConnectionCapacitySetParameters,
  ConnectionCapacitySetResult,
  ConnectionCreateParameters,
  ConnectionCreateResult,
  ConnectionListParameters,
  ConnectionListResult,
  ConnectionLoginStartParameters,
  ConnectionLoginStartResult,
  ConnectionShowParameters,
  ConnectionShowResult,
  ConnectionStateSetParameters,
  ConnectionStateSetResult,
  ConnectionUsageShowParameters,
  ConnectionUsageShowResult,
} from "../connection/contract.js";
import type {
  ContainerCreateConfirmParameters,
  ContainerCreateConfirmResult,
  ContainerCreatePreviewParameters,
  ContainerCreatePreviewResult,
  ContainerListParameters,
  ContainerListResult,
  ContainerRenameConfirmParameters,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewParameters,
  ContainerRenamePreviewResult,
  ContainerShowParameters,
  ContainerShowResult,
} from "../container/contract.js";
import type {
  ProtocolEnvelope,
  ProtocolError,
  ProtocolRequestEnvelope,
} from "../envelope/envelope.js";
import type {
  ExecutionCatalogGetParameters,
  ExecutionResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionShowParameters,
} from "../execution/contract.js";
import type { ExecutionFileReadParameters } from "../execution/file-operation-contract.js";
import type { ExecutionCommandRunParameters } from "../execution/operation-contract.js";
import type {
  ExecutionPlacementCreateParameters,
  ExecutionPlacementShowParameters,
} from "../execution/placement-contract.js";
import type {
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
} from "../execution/relocation-operation-contract.js";
import type {
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointShowParameters,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemovePlanParameters,
  ExecutionWorktreeStatusParameters,
  ExecutionWorktreeSuccessResult,
} from "../execution/worktree-operation-contract.js";
import type {
  InstalledHarnessListParameters,
  InstalledHarnessListResult,
} from "../harness/installed/contract.js";
import type {
  HoldListParameters,
  HoldListResult,
  HoldPlaceConfirmParameters,
  HoldPlaceConfirmResult,
  HoldPlacePreviewParameters,
  HoldPlacePreviewResult,
  HoldReleaseConfirmParameters,
  HoldReleaseConfirmResult,
  HoldReleasePreviewParameters,
  HoldReleasePreviewResult,
} from "../hold/contract.js";
import type {
  IntegrationApplyClaudeCodeParameters,
  IntegrationApplyCodexParameters,
  IntegrationApplyPiRpcParameters,
  IntegrationAuthorizationResult,
  IntegrationPlanClaudeCodeParameters,
  IntegrationPlanCodexParameters,
  IntegrationPlanPiRpcParameters,
  IntegrationRemoveClaudeCodeParameters,
  IntegrationRemoveCodexParameters,
  IntegrationRemovePiRpcParameters,
  IntegrationStatusClaudeCodeParameters,
  IntegrationStatusCodexParameters,
  IntegrationStatusPiRpcParameters,
} from "../integration-authorization/contract.js";
import type {
  InteractionCancelParameters,
  InteractionCancelResult,
  InteractionCreateParameters,
  InteractionCreateResult,
  InteractionListParameters,
  InteractionListResult,
  InteractionRespondParameters,
  InteractionRespondResult,
  InteractionShowParameters,
  InteractionShowResult,
} from "../interaction/contract.js";
import type {
  InvocationContextResult,
  InvocationContextShowParameters,
} from "../invocation-context/contract.js";
import type {
  OrchestrationDispatchSettleTerminalParameters,
  OrchestrationDispatchShowParameters,
  OrchestrationInboxAckParameters,
  OrchestrationInboxCheckParameters,
  OrchestrationQuestionCancelParameters,
  OrchestrationQuestionOpenParameters,
  OrchestrationQuestionReplyParameters,
  OrchestrationResult,
  OrchestrationRunCreateParameters,
  OrchestrationRunListParameters,
  OrchestrationRunShowParameters,
  OrchestrationTaskListParameters,
  OrchestrationTaskShowParameters,
} from "../orchestration/contract.js";
import type {
  PortLeaseAcquireParameters,
  PortLeaseAcquireResult,
  PortLeaseListParameters,
  PortLeaseListResult,
  PortLeaseReleaseParameters,
  PortLeaseReleaseResult,
  PortLeaseRenewParameters,
  PortLeaseRenewResult,
} from "../port-lease/contract.js";
import type {
  PresentationCatalogParameters,
  PresentationCatalogResult,
  PresentationDirectoryParameters,
  PresentationDirectoryResult,
  PresentationProjectListParameters,
  PresentationProjectListResult,
  PresentationSessionListParameters,
  PresentationSessionListResult,
} from "../presentation/index.js";
import type {
  ProjectContextListParameters,
  ProjectContextRecordParameters,
  ProjectContextShowParameters,
  ProjectCreateConfirmParameters,
  ProjectCreatePreviewParameters,
  ProjectListParameters,
  ProjectRegisterParameters,
  ProjectRenameConfirmParameters,
  ProjectRenamePreviewParameters,
  ProjectShowParameters,
  ProjectWorkspaceResult,
  WorkspaceContextShowParameters,
  WorkspaceListParameters,
  WorkspaceMembershipAttachParameters,
  WorkspaceRepositoryAttachParameters,
  WorkspaceSelectParameters,
  WorkspaceShowParameters,
} from "../project-workspace/contract.js";
import type {
  ProviderPoolListParameters,
  ProviderPoolListResult,
} from "../provider/contract.js";
import type {
  RuntimeProbeParameters,
  RuntimeProbeResult,
} from "../runtime/contract.js";
import type {
  InferRuntimeSchema,
  RuntimeSchema,
} from "../runtime-schema/runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/runtime-schema-effect.js";
import type {
  AgentPermissionConfirmParameters,
  AgentPermissionConfirmResult,
  AgentPermissionPreviewParameters,
  AgentPermissionPreviewResult,
  SessionCreateParameters,
  SessionEventsListParameters,
  SessionInboxAckParameters,
  SessionInboxCheckParameters,
  SessionListParameters,
  SessionMessageSendParameters,
  SessionObserveParameters,
  SessionResult,
  SessionResumeParameters,
  SessionShowParameters,
  SessionSpawnParameters,
  SessionStartParameters,
  SessionStopParameters,
} from "../session/contract.js";
import type {
  TerminalCreateParameters,
  TerminalEventsListParameters,
  TerminalListParameters,
  TerminalReadParameters,
  TerminalResult,
  TerminalShowParameters,
} from "../terminal/contract.js";
import type {
  LiveTerminalCloseParameters,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerRenewParameters,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalDeleteParameters,
  LiveTerminalObserverAttachParameters,
  LiveTerminalObserverCheckParameters,
  LiveTerminalObserverDetachParameters,
  LiveTerminalObserverResyncParameters,
  LiveTerminalReconcileParameters,
  LiveTerminalResizeParameters,
  LiveTerminalRestartParameters,
  LiveTerminalSignalParameters,
  LiveTerminalWriteParameters,
} from "../terminal/live-contract.js";
import type {
  TurnInterruptParameters,
  TurnResult,
  TurnSendParameters,
  TurnShowParameters,
  TurnWaitParameters,
} from "../turn/contract.js";
import type {
  VoiceManagedTurnConfirmParameters,
  VoiceManagedTurnPreviewParameters,
  VoiceManagedTurnPreviewResult,
  VoiceOrchestratorContextShowParameters,
  VoiceOrchestratorContextShowResult,
  VoiceOrchestratorToolCallParameters,
  VoiceOrchestratorToolCallResult,
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "../voice/contract.js";

import {
  localNodeInvocationAuthenticationEffectSchema,
  localNodeLifecycleEffectSchema,
  localNodeOperationErrorCodeEffectSchema,
  localNodeRequestEnvelopeEffectSchema,
  localNodeRequestPayloadEffectSchema,
  localNodeResponseEnvelopeEffectSchema,
  localNodeShutdownResultEffectSchema,
  localNodeStatusResultEffectSchema,
  localNodeSuccessEnvelopeEffectSchema,
  localNodeSuccessResultEffectSchema,
  localNodeTokenEffectSchema,
  monitorBootstrapCreateResultEffectSchema,
  nodeApiAuthenticationEffectSchema,
  nodeApiConnectionDescriptorEffectSchema,
  nodeApiEndpointEffectSchema,
  nodeApiObservationCheckpointEffectSchema,
  nodeApiObservationFrameEffectSchema,
  nodeApiObservationRecordEffectSchema,
  nodeApiObservationScopeEffectSchema,
  nodeApiObservationSubscribeEffectSchema,
  nodeApiObservedAggregateEffectSchema,
  nodeApiReadyRecordEffectSchema,
} from "./effect-schema.js";
import {
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
  LOCAL_NODE_REQUEST_METHODS,
  type LocalNodeRequestMethod,
} from "./methods.js";

export const localNodeLifecycleSchema = makeEffectRuntimeSchema(
  localNodeLifecycleEffectSchema,
);
export type LocalNodeLifecycle = InferRuntimeSchema<
  typeof localNodeLifecycleSchema
>;

export const localNodeOperationErrorCodeSchema = makeEffectRuntimeSchema(
  localNodeOperationErrorCodeEffectSchema,
);
export type LocalNodeOperationErrorCode = InferRuntimeSchema<
  typeof localNodeOperationErrorCodeSchema
>;

type LocalNodeRequest<TMethod extends string, TParameters> = {
  readonly method: TMethod;
  readonly parameters: TParameters;
};

export type LocalNodeRequestPayload =
  | LocalNodeRequest<"connection.capacity.set", ConnectionCapacitySetParameters>
  | LocalNodeRequest<"connection.create", ConnectionCreateParameters>
  | LocalNodeRequest<"connection.list", ConnectionListParameters>
  | LocalNodeRequest<"connection.login.start", ConnectionLoginStartParameters>
  | LocalNodeRequest<"connection.show", ConnectionShowParameters>
  | LocalNodeRequest<"connection.state.set", ConnectionStateSetParameters>
  | LocalNodeRequest<"connection.usage.show", ConnectionUsageShowParameters>
  | LocalNodeRequest<
      "container.create.confirm",
      ContainerCreateConfirmParameters
    >
  | LocalNodeRequest<
      "container.create.preview",
      ContainerCreatePreviewParameters
    >
  | LocalNodeRequest<"container.list", ContainerListParameters>
  | LocalNodeRequest<
      "container.rename.confirm",
      ContainerRenameConfirmParameters
    >
  | LocalNodeRequest<
      "container.rename.preview",
      ContainerRenamePreviewParameters
    >
  | LocalNodeRequest<"container.show", ContainerShowParameters>
  | LocalNodeRequest<"context.show", InvocationContextShowParameters>
  | LocalNodeRequest<"execution.catalog.get", ExecutionCatalogGetParameters>
  | LocalNodeRequest<
      "execution.checkpoint.create",
      ExecutionWorktreeCheckpointCreateParameters
    >
  | LocalNodeRequest<
      "execution.checkpoint.show",
      ExecutionWorktreeCheckpointShowParameters
    >
  | LocalNodeRequest<"execution.command.run", ExecutionCommandRunParameters>
  | LocalNodeRequest<"execution.file.read", ExecutionFileReadParameters>
  | LocalNodeRequest<
      "execution.placement.create",
      ExecutionPlacementCreateParameters
    >
  | LocalNodeRequest<
      "execution.placement.show",
      ExecutionPlacementShowParameters
    >
  | LocalNodeRequest<
      "execution.relocation.apply",
      ExecutionRelocationApplyParameters
    >
  | LocalNodeRequest<
      "execution.relocation.plan",
      ExecutionRelocationPlanParameters
    >
  | LocalNodeRequest<
      "execution.relocation.reconcile",
      ExecutionRelocationReconcileParameters
    >
  | LocalNodeRequest<
      "execution.relocation.show",
      ExecutionRelocationShowParameters
    >
  | LocalNodeRequest<
      "execution.worktree.create",
      ExecutionWorktreeCreateParameters
    >
  | LocalNodeRequest<
      "execution.worktree.import",
      ExecutionWorktreeImportParameters
    >
  | LocalNodeRequest<
      "execution.worktree.reconcile",
      ExecutionWorktreeReconcileParameters
    >
  | LocalNodeRequest<
      "execution.worktree.remove.apply",
      ExecutionWorktreeRemoveApplyParameters
    >
  | LocalNodeRequest<
      "execution.worktree.remove.plan",
      ExecutionWorktreeRemovePlanParameters
    >
  | LocalNodeRequest<
      "execution.worktree.status",
      ExecutionWorktreeStatusParameters
    >
  | LocalNodeRequest<"harness.installed.list", InstalledHarnessListParameters>
  | LocalNodeRequest<"hold.list", HoldListParameters>
  | LocalNodeRequest<"hold.place.confirm", HoldPlaceConfirmParameters>
  | LocalNodeRequest<"hold.place.preview", HoldPlacePreviewParameters>
  | LocalNodeRequest<"hold.release.confirm", HoldReleaseConfirmParameters>
  | LocalNodeRequest<"hold.release.preview", HoldReleasePreviewParameters>
  | LocalNodeRequest<
      "integration.apply.claude-code",
      IntegrationApplyClaudeCodeParameters
    >
  | LocalNodeRequest<"integration.apply.codex", IntegrationApplyCodexParameters>
  | LocalNodeRequest<
      "integration.apply.pi-rpc",
      IntegrationApplyPiRpcParameters
    >
  | LocalNodeRequest<
      "integration.plan.claude-code",
      IntegrationPlanClaudeCodeParameters
    >
  | LocalNodeRequest<"integration.plan.codex", IntegrationPlanCodexParameters>
  | LocalNodeRequest<"integration.plan.pi-rpc", IntegrationPlanPiRpcParameters>
  | LocalNodeRequest<
      "integration.remove.claude-code",
      IntegrationRemoveClaudeCodeParameters
    >
  | LocalNodeRequest<
      "integration.remove.codex",
      IntegrationRemoveCodexParameters
    >
  | LocalNodeRequest<
      "integration.remove.pi-rpc",
      IntegrationRemovePiRpcParameters
    >
  | LocalNodeRequest<
      "integration.status.claude-code",
      IntegrationStatusClaudeCodeParameters
    >
  | LocalNodeRequest<
      "integration.status.codex",
      IntegrationStatusCodexParameters
    >
  | LocalNodeRequest<
      "integration.status.pi-rpc",
      IntegrationStatusPiRpcParameters
    >
  | LocalNodeRequest<"interaction.cancel", InteractionCancelParameters>
  | LocalNodeRequest<"interaction.create", InteractionCreateParameters>
  | LocalNodeRequest<"interaction.list", InteractionListParameters>
  | LocalNodeRequest<"interaction.respond", InteractionRespondParameters>
  | LocalNodeRequest<"interaction.show", InteractionShowParameters>
  | LocalNodeRequest<
      "monitor.bootstrap.create",
      Readonly<Record<string, never>>
    >
  | LocalNodeRequest<"node.shutdown", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.status", Readonly<Record<string, never>>>
  | LocalNodeRequest<"port.lease.acquire", PortLeaseAcquireParameters>
  | LocalNodeRequest<"port.lease.list", PortLeaseListParameters>
  | LocalNodeRequest<"port.lease.release", PortLeaseReleaseParameters>
  | LocalNodeRequest<"port.lease.renew", PortLeaseRenewParameters>
  | LocalNodeRequest<"presentation.catalog.show", PresentationCatalogParameters>
  | LocalNodeRequest<
      "presentation.project-list.show",
      PresentationProjectListParameters
    >
  | LocalNodeRequest<
      "presentation.session-list.show",
      PresentationSessionListParameters
    >
  | LocalNodeRequest<
      "presentation.workspace-directory.show",
      PresentationDirectoryParameters
    >
  | LocalNodeRequest<"project.context.list", ProjectContextListParameters>
  | LocalNodeRequest<"project.context.record", ProjectContextRecordParameters>
  | LocalNodeRequest<"project.context.show", ProjectContextShowParameters>
  | LocalNodeRequest<"project.create.confirm", ProjectCreateConfirmParameters>
  | LocalNodeRequest<"project.create.preview", ProjectCreatePreviewParameters>
  | LocalNodeRequest<"project.list", ProjectListParameters>
  | LocalNodeRequest<"project.register", ProjectRegisterParameters>
  | LocalNodeRequest<"project.rename.confirm", ProjectRenameConfirmParameters>
  | LocalNodeRequest<"project.rename.preview", ProjectRenamePreviewParameters>
  | LocalNodeRequest<"project.show", ProjectShowParameters>
  | LocalNodeRequest<"provider.pool.list", ProviderPoolListParameters>
  | LocalNodeRequest<"receipt.get", ReceiptGetParameters>
  | LocalNodeRequest<"receipt.list", ReceiptListParameters>
  | LocalNodeRequest<"run.create", OrchestrationRunCreateParameters>
  | LocalNodeRequest<
      "run.dispatch.settle-terminal",
      OrchestrationDispatchSettleTerminalParameters
    >
  | LocalNodeRequest<"run.dispatch.show", OrchestrationDispatchShowParameters>
  | LocalNodeRequest<"run.inbox.ack", OrchestrationInboxAckParameters>
  | LocalNodeRequest<"run.inbox.check", OrchestrationInboxCheckParameters>
  | LocalNodeRequest<"run.list", OrchestrationRunListParameters>
  | LocalNodeRequest<
      "run.question.cancel",
      OrchestrationQuestionCancelParameters
    >
  | LocalNodeRequest<"run.question.open", OrchestrationQuestionOpenParameters>
  | LocalNodeRequest<"run.question.reply", OrchestrationQuestionReplyParameters>
  | LocalNodeRequest<"run.show", OrchestrationRunShowParameters>
  | LocalNodeRequest<"run.task.list", OrchestrationTaskListParameters>
  | LocalNodeRequest<"run.task.show", OrchestrationTaskShowParameters>
  | LocalNodeRequest<"runtime.probe", RuntimeProbeParameters>
  | LocalNodeRequest<
      "session.agent-permission.confirm",
      AgentPermissionConfirmParameters
    >
  | LocalNodeRequest<
      "session.agent-permission.preview",
      AgentPermissionPreviewParameters
    >
  | LocalNodeRequest<"session.create", SessionCreateParameters>
  | LocalNodeRequest<"session.events.list", SessionEventsListParameters>
  | LocalNodeRequest<"session.inbox.ack", SessionInboxAckParameters>
  | LocalNodeRequest<"session.inbox.check", SessionInboxCheckParameters>
  | LocalNodeRequest<"session.list", SessionListParameters>
  | LocalNodeRequest<"session.message.send", SessionMessageSendParameters>
  | LocalNodeRequest<"session.observe", SessionObserveParameters>
  | LocalNodeRequest<"session.resume", SessionResumeParameters>
  | LocalNodeRequest<"session.show", SessionShowParameters>
  | LocalNodeRequest<"session.spawn", SessionSpawnParameters>
  | LocalNodeRequest<"session.start", SessionStartParameters>
  | LocalNodeRequest<"session.stop", SessionStopParameters>
  | LocalNodeRequest<
      "terminal.controller.acquire",
      LiveTerminalControllerAcquireParameters
    >
  | LocalNodeRequest<
      "terminal.controller.release",
      LiveTerminalControllerReleaseParameters
    >
  | LocalNodeRequest<
      "terminal.controller.renew",
      LiveTerminalControllerRenewParameters
    >
  | LocalNodeRequest<
      "terminal.controller.request",
      LiveTerminalControllerRequestParameters
    >
  | LocalNodeRequest<
      "terminal.controller.request.show",
      LiveTerminalControllerRequestShowParameters
    >
  | LocalNodeRequest<"terminal.create", TerminalCreateParameters>
  | LocalNodeRequest<"terminal.events.list", TerminalEventsListParameters>
  | LocalNodeRequest<"terminal.input.write", LiveTerminalWriteParameters>
  | LocalNodeRequest<"terminal.list", TerminalListParameters>
  | LocalNodeRequest<
      "terminal.mutation.reconcile",
      LiveTerminalReconcileParameters
    >
  | LocalNodeRequest<
      "terminal.observer.attach",
      LiveTerminalObserverAttachParameters
    >
  | LocalNodeRequest<
      "terminal.observer.check",
      LiveTerminalObserverCheckParameters
    >
  | LocalNodeRequest<
      "terminal.observer.detach",
      LiveTerminalObserverDetachParameters
    >
  | LocalNodeRequest<
      "terminal.observer.resync",
      LiveTerminalObserverResyncParameters
    >
  | LocalNodeRequest<"terminal.read", TerminalReadParameters>
  | LocalNodeRequest<"terminal.session.close", LiveTerminalCloseParameters>
  | LocalNodeRequest<"terminal.session.delete", LiveTerminalDeleteParameters>
  | LocalNodeRequest<"terminal.session.resize", LiveTerminalResizeParameters>
  | LocalNodeRequest<"terminal.session.restart", LiveTerminalRestartParameters>
  | LocalNodeRequest<"terminal.session.signal", LiveTerminalSignalParameters>
  | LocalNodeRequest<"terminal.show", TerminalShowParameters>
  | LocalNodeRequest<"turn.interrupt", TurnInterruptParameters>
  | LocalNodeRequest<"turn.send", TurnSendParameters>
  | LocalNodeRequest<"turn.show", TurnShowParameters>
  | LocalNodeRequest<"turn.wait", TurnWaitParameters>
  | LocalNodeRequest<
      "voice.managed-turn.confirm",
      VoiceManagedTurnConfirmParameters
    >
  | LocalNodeRequest<
      "voice.managed-turn.preview",
      VoiceManagedTurnPreviewParameters
    >
  | LocalNodeRequest<
      "voice.orchestrator.context.show",
      VoiceOrchestratorContextShowParameters
    >
  | LocalNodeRequest<
      "voice.orchestrator.tool.call",
      VoiceOrchestratorToolCallParameters
    >
  | LocalNodeRequest<"voice.pi.relay", VoicePiRelayParameters>
  | LocalNodeRequest<"voice.pi.relay.preview", VoicePiRelayPreviewParameters>
  | LocalNodeRequest<
      "voice.pi.relay.reconcile",
      VoicePiRelayReconcileParameters
    >
  | LocalNodeRequest<"workspace.context.show", WorkspaceContextShowParameters>
  | LocalNodeRequest<
      "workspace.execution.configure",
      WorkspaceExecutionConfigureParameters
    >
  | LocalNodeRequest<
      "workspace.execution.show",
      WorkspaceExecutionShowParameters
    >
  | LocalNodeRequest<"workspace.list", WorkspaceListParameters>
  | LocalNodeRequest<
      "workspace.membership.attach",
      WorkspaceMembershipAttachParameters
    >
  | LocalNodeRequest<
      "workspace.repository.attach",
      WorkspaceRepositoryAttachParameters
    >
  | LocalNodeRequest<"workspace.select", WorkspaceSelectParameters>
  | LocalNodeRequest<"workspace.show", WorkspaceShowParameters>;

const localNodeRequestPayloadSchemaInferred = makeEffectRuntimeSchema(
  localNodeRequestPayloadEffectSchema,
);
const localNodeRequestPayloadSchemaFacade: RuntimeSchema<LocalNodeRequestPayload> =
  localNodeRequestPayloadSchemaInferred;
const localNodeRequestPayloadSchemaExact: typeof localNodeRequestPayloadSchemaInferred =
  localNodeRequestPayloadSchemaFacade;
export const localNodeRequestPayloadSchema: RuntimeSchema<LocalNodeRequestPayload> =
  localNodeRequestPayloadSchemaExact;

export type LocalNodeRequestChannel = "control" | "ordinary";

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

export const localNodeRequestMethodCatalogMatchesPayload: AssertExact<
  LocalNodeRequestMethod,
  LocalNodeRequestPayload["method"]
> = true;

const localNodeControlRequestMethods = new Set<LocalNodeRequestMethod>(
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
);
const ordinaryRequestMethods = new Set(
  LOCAL_NODE_REQUEST_METHODS.filter(
    (method) => !localNodeControlRequestMethods.has(method),
  ),
);

export const localNodeRequestChannel = (
  request: LocalNodeRequestPayload,
): LocalNodeRequestChannel =>
  ordinaryRequestMethods.has(request.method) ? "ordinary" : "control";

export type LocalNodeRequestEnvelope =
  ProtocolRequestEnvelope<LocalNodeRequestPayload>;

const localNodeRequestEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeRequestEnvelopeEffectSchema,
);
const localNodeRequestEnvelopeSchemaFacade: RuntimeSchema<LocalNodeRequestEnvelope> =
  localNodeRequestEnvelopeSchemaInferred;
const localNodeRequestEnvelopeSchemaExact: typeof localNodeRequestEnvelopeSchemaInferred =
  localNodeRequestEnvelopeSchemaFacade;
export const localNodeRequestEnvelopeSchema: RuntimeSchema<LocalNodeRequestEnvelope> =
  localNodeRequestEnvelopeSchemaExact;
export const localNodeTokenSchema = makeEffectRuntimeSchema(
  localNodeTokenEffectSchema,
);
export const localNodeInvocationAuthenticationSchema = makeEffectRuntimeSchema(
  localNodeInvocationAuthenticationEffectSchema,
);
export type LocalNodeInvocationAuthentication = InferRuntimeSchema<
  typeof localNodeInvocationAuthenticationSchema
>;

export const localNodeStatusResultSchema = makeEffectRuntimeSchema(
  localNodeStatusResultEffectSchema,
);
export type LocalNodeStatusResult = InferRuntimeSchema<
  typeof localNodeStatusResultSchema
>;

export const localNodeShutdownResultSchema = makeEffectRuntimeSchema(
  localNodeShutdownResultEffectSchema,
);
export type LocalNodeShutdownResult = InferRuntimeSchema<
  typeof localNodeShutdownResultSchema
>;

export const monitorBootstrapCreateResultSchema = makeEffectRuntimeSchema(
  monitorBootstrapCreateResultEffectSchema,
);
export type MonitorBootstrapCreateResult = InferRuntimeSchema<
  typeof monitorBootstrapCreateResultSchema
>;

export type LocalNodeSuccessResult =
  | AgentPermissionConfirmResult
  | AgentPermissionPreviewResult
  | ConnectionCapacitySetResult
  | ConnectionCreateResult
  | ConnectionListResult
  | ConnectionLoginStartResult
  | ConnectionShowResult
  | ConnectionStateSetResult
  | ConnectionUsageShowResult
  | ContainerCreateConfirmResult
  | ContainerCreatePreviewResult
  | ContainerListResult
  | ContainerRenameConfirmResult
  | ContainerRenamePreviewResult
  | ContainerShowResult
  | ExecutionRelocationApplyResult
  | ExecutionRelocationPlanResult
  | ExecutionRelocationReconcileResult
  | ExecutionRelocationShowResult
  | ExecutionResult
  | ExecutionWorktreeSuccessResult
  | HoldListResult
  | HoldPlaceConfirmResult
  | HoldPlacePreviewResult
  | HoldReleaseConfirmResult
  | HoldReleasePreviewResult
  | InstalledHarnessListResult
  | IntegrationAuthorizationResult
  | InteractionCancelResult
  | InteractionCreateResult
  | InteractionListResult
  | InteractionRespondResult
  | InteractionShowResult
  | InvocationContextResult
  | LocalNodeShutdownResult
  | LocalNodeStatusResult
  | MonitorBootstrapCreateResult
  | OrchestrationResult
  | PortLeaseAcquireResult
  | PortLeaseListResult
  | PortLeaseReleaseResult
  | PortLeaseRenewResult
  | PresentationCatalogResult
  | PresentationDirectoryResult
  | PresentationProjectListResult
  | PresentationSessionListResult
  | ProjectWorkspaceResult
  | ProviderPoolListResult
  | ReceiptGetResult
  | ReceiptListResult
  | RuntimeProbeResult
  | SessionResult
  | TerminalResult
  | TurnResult
  | VoiceManagedTurnPreviewResult
  | VoiceOrchestratorContextShowResult
  | VoiceOrchestratorToolCallResult
  | VoicePiRelayPreviewResult
  | VoicePiRelayReconcileResult
  | VoicePiRelayResult;

const localNodeSuccessResultSchemaInferred = makeEffectRuntimeSchema(
  localNodeSuccessResultEffectSchema,
);
const localNodeSuccessResultSchemaFacade: RuntimeSchema<LocalNodeSuccessResult> =
  localNodeSuccessResultSchemaInferred;
const localNodeSuccessResultSchemaExact: typeof localNodeSuccessResultSchemaInferred =
  localNodeSuccessResultSchemaFacade;
export const localNodeSuccessResultSchema: RuntimeSchema<LocalNodeSuccessResult> =
  localNodeSuccessResultSchemaExact;

type LocalNodeSuccessEnvelope = Omit<
  ProtocolEnvelope<{
    readonly ok: true;
    readonly result: LocalNodeSuccessResult;
  }>,
  "kind"
> & { readonly kind: "response" };

type LocalNodeErrorEnvelope = Omit<
  ProtocolEnvelope<{
    readonly error: ProtocolError;
    readonly ok: false;
  }>,
  "kind"
> & { readonly kind: "response" };

const localNodeSuccessEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeSuccessEnvelopeEffectSchema,
);
const localNodeSuccessEnvelopeSchemaFacade: RuntimeSchema<LocalNodeSuccessEnvelope> =
  localNodeSuccessEnvelopeSchemaInferred;
const localNodeSuccessEnvelopeSchemaExact: typeof localNodeSuccessEnvelopeSchemaInferred =
  localNodeSuccessEnvelopeSchemaFacade;
export const localNodeSuccessEnvelopeSchema: RuntimeSchema<LocalNodeSuccessEnvelope> =
  localNodeSuccessEnvelopeSchemaExact;
export type LocalNodeResponseEnvelope =
  LocalNodeErrorEnvelope | LocalNodeSuccessEnvelope;

const localNodeResponseEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeResponseEnvelopeEffectSchema,
);
const localNodeResponseEnvelopeSchemaFacade: RuntimeSchema<LocalNodeResponseEnvelope> =
  localNodeResponseEnvelopeSchemaInferred;
const localNodeResponseEnvelopeSchemaExact: typeof localNodeResponseEnvelopeSchemaInferred =
  localNodeResponseEnvelopeSchemaFacade;
export const localNodeResponseEnvelopeSchema: RuntimeSchema<LocalNodeResponseEnvelope> =
  localNodeResponseEnvelopeSchemaExact;

export const nodeApiAuthenticationSchema = makeEffectRuntimeSchema(
  nodeApiAuthenticationEffectSchema,
);
export type NodeApiAuthentication = InferRuntimeSchema<
  typeof nodeApiAuthenticationSchema
>;

export const nodeApiEndpointSchema = makeEffectRuntimeSchema(
  nodeApiEndpointEffectSchema,
);
export type NodeApiEndpoint = InferRuntimeSchema<typeof nodeApiEndpointSchema>;

export const nodeApiReadyRecordSchema = makeEffectRuntimeSchema(
  nodeApiReadyRecordEffectSchema,
);
export type NodeApiReadyRecord = InferRuntimeSchema<
  typeof nodeApiReadyRecordSchema
>;

export const nodeApiConnectionDescriptorSchema = makeEffectRuntimeSchema(
  nodeApiConnectionDescriptorEffectSchema,
);
export type NodeApiConnectionDescriptor = InferRuntimeSchema<
  typeof nodeApiConnectionDescriptorSchema
>;

export type NodeApiHttpRequest = LocalNodeRequestEnvelope;
export const nodeApiHttpRequestSchema: RuntimeSchema<NodeApiHttpRequest> =
  localNodeRequestEnvelopeSchema;

export type NodeApiHttpResponse = LocalNodeResponseEnvelope;
export const nodeApiHttpResponseSchema: RuntimeSchema<NodeApiHttpResponse> =
  localNodeResponseEnvelopeSchema;

export type NodeApiInvocationAuthentication = LocalNodeInvocationAuthentication;
export const nodeApiInvocationAuthenticationSchema: RuntimeSchema<NodeApiInvocationAuthentication> =
  localNodeInvocationAuthenticationSchema;

export const nodeApiObservationScopeSchema = makeEffectRuntimeSchema(
  nodeApiObservationScopeEffectSchema,
);
export type NodeApiObservationScope = InferRuntimeSchema<
  typeof nodeApiObservationScopeSchema
>;

export const nodeApiObservationSubscribeSchema = makeEffectRuntimeSchema(
  nodeApiObservationSubscribeEffectSchema,
);
export type NodeApiObservationSubscribe = InferRuntimeSchema<
  typeof nodeApiObservationSubscribeSchema
>;

export const nodeApiObservedAggregateSchema = makeEffectRuntimeSchema(
  nodeApiObservedAggregateEffectSchema,
);
export type NodeApiObservedAggregate = InferRuntimeSchema<
  typeof nodeApiObservedAggregateSchema
>;

export const nodeApiObservationRecordSchema = makeEffectRuntimeSchema(
  nodeApiObservationRecordEffectSchema,
);
export type NodeApiObservationRecord = InferRuntimeSchema<
  typeof nodeApiObservationRecordSchema
>;

export const nodeApiObservationCheckpointSchema = makeEffectRuntimeSchema(
  nodeApiObservationCheckpointEffectSchema,
);
export type NodeApiObservationCheckpoint = InferRuntimeSchema<
  typeof nodeApiObservationCheckpointSchema
>;

export const nodeApiObservationFrameSchema = makeEffectRuntimeSchema(
  nodeApiObservationFrameEffectSchema,
);
export type NodeApiObservationFrame = InferRuntimeSchema<
  typeof nodeApiObservationFrameSchema
>;

export {
  NODE_API_HTTP_OPERATION_IDS,
  NODE_API_OPERATION_REGISTRY,
  NODE_API_STREAM_OPERATION_IDS,
  type NodeApiOperationExposure,
  nodeApiOperationExposure,
  type NodeApiOperationId,
  type NodeApiStreamOperationId,
} from "./methods.js";
export {
  LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES,
  LOCAL_NODE_TOKEN_LENGTH,
  MAX_LOCAL_NODE_FRAME_BYTES,
  MAX_NODE_API_BODY_BYTES,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  MAX_NODE_API_HEADER_BYTES,
  MAX_NODE_API_HEADER_COUNT,
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  MAX_NODE_API_OBSERVATION_SCOPES,
  MAX_NODE_API_OBSERVED_AGGREGATES,
  MAX_NODE_API_SIGNED_CURSOR_LENGTH,
  NODE_API_AUTHORIZATION_HEADER,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_HTTP_METHOD,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_LOOPBACK_HOST,
  NODE_API_OBSERVATION_HEARTBEAT_MS,
  NODE_API_OBSERVATION_MAX_MISSED_HEARTBEATS,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OBSERVATION_QUEUE_BYTES,
  NODE_API_OBSERVATION_QUEUE_RECORDS,
  NODE_API_OPERATION_PATH,
  NODE_API_SCHEMA_VERSION,
  NODE_API_SIGNED_CURSOR_BINDINGS,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
} from "./policy.js";
