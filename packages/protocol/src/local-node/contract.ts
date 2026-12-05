import type {
  AgentsChangeConfirmParameters,
  AgentsChangeConfirmResult,
  AgentsChangePreviewParameters,
  AgentsChangePreviewResult,
  AgentsDetectParameters,
  AgentsDetectResult,
  AgentsListParameters,
  AgentsListResult,
  AgentsShowParameters,
  AgentsShowResult,
} from "../agents/index.js";
import type {
  ApprovalListParameters,
  ApprovalListResult,
  ApprovalRespondParameters,
  ApprovalRespondResult,
  ApprovalShowParameters,
  ApprovalShowResult,
} from "../approval/index.js";
import type {
  BoardMessagePostParameters,
  BoardMessagePostResult,
  BoardMessageReplyParameters,
  BoardMessageReplyResult,
  BoardPathReadParameters,
  BoardPathReadResult,
  BoardTaskAssignParameters,
  BoardTaskAssignResult,
  BoardTaskCancelParameters,
  BoardTaskCancelResult,
  BoardTaskClaimParameters,
  BoardTaskClaimResult,
  BoardTaskCompleteParameters,
  BoardTaskCompleteResult,
  BoardTaskCreateParameters,
  BoardTaskCreateResult,
  BoardTaskFailParameters,
  BoardTaskFailResult,
  BoardTaskListParameters,
  BoardTaskListResult,
  BoardTaskNeedsReplaceParameters,
  BoardTaskNeedsReplaceResult,
  BoardTaskPlanParameters,
  BoardTaskPlanResult,
  BoardTaskPromoteParameters,
  BoardTaskPromoteResult,
  BoardTaskReleaseParameters,
  BoardTaskReleaseResult,
  BoardTaskRenewParameters,
  BoardTaskRenewResult,
  BoardTaskReopenParameters,
  BoardTaskReopenResult,
  BoardTaskShowParameters,
  BoardTaskShowResult,
  BoardThreadShowParameters,
  BoardThreadShowResult,
} from "../board/index.js";
import type {
  BrowserParametersByMethod,
  BrowserResult,
} from "../browser/index.js";
import type {
  ReceiptGetParameters,
  ReceiptGetResult,
  ReceiptListResult,
} from "../command-receipt/index.js";
import type {
  ConnectionCapacitySetParameters,
  ConnectionCapacitySetResult,
  ConnectionCreateParameters,
  ConnectionCreateResult,
  ConnectionDetectParameters,
  ConnectionDetectResult,
  ConnectionExecutorsListParameters,
  ConnectionExecutorsListResult,
  ConnectionExecutorsShowParameters,
  ConnectionExecutorsShowResult,
  ConnectionGatewayCreateParameters,
  ConnectionGatewayCreateResult,
  ConnectionGrantListParameters,
  ConnectionGrantListResult,
  ConnectionGrantSetConfirmParameters,
  ConnectionGrantSetConfirmResult,
  ConnectionGrantSetPreviewParameters,
  ConnectionGrantSetPreviewResult,
  ConnectionListParameters,
  ConnectionListResult,
  ConnectionLoginStartParameters,
  ConnectionLoginStartResult,
  ConnectionModelsListParameters,
  ConnectionModelsListResult,
  ConnectionPoolListParameters,
  ConnectionPoolListResult,
  ConnectionPoolSetConfirmParameters,
  ConnectionPoolSetConfirmResult,
  ConnectionPoolSetPreviewParameters,
  ConnectionPoolSetPreviewResult,
  ConnectionShowParameters,
  ConnectionShowResult,
  ConnectionStateSetParameters,
  ConnectionStateSetResult,
  ConnectionSystemConfirmParameters,
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewParameters,
  ConnectionSystemPreviewResult,
  ConnectionUpkeepConfirmParameters,
  ConnectionUpkeepConfirmResult,
  ConnectionUpkeepPreviewParameters,
  ConnectionUpkeepPreviewResult,
  ConnectionUpkeepRefreshParameters,
  ConnectionUpkeepRefreshResult,
  ConnectionUsageShowParameters,
  ConnectionUsageShowResult,
} from "../connection/index.js";
import type {
  ContainerCreateConfirmParameters,
  ContainerCreateConfirmResult,
  ContainerCreatePreviewParameters,
  ContainerCreatePreviewResult,
  ContainerIndexListParameters,
  ContainerIndexListResult,
  ContainerListParameters,
  ContainerListResult,
  ContainerRenameConfirmParameters,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewParameters,
  ContainerRenamePreviewResult,
  ContainerShowParameters,
  ContainerShowResult,
} from "../container/index.js";
import type {
  DiscoverySessionsListParameters,
  DiscoverySessionsListResult,
  SessionAdoptAlreadyAdopted,
  SessionAdoptConfirmParameters,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewParameters,
  SessionAdoptPreviewResult,
  SessionDetachConfirmParameters,
  SessionDetachConfirmResult,
  SessionDetachPreviewParameters,
  SessionDetachPreviewResult,
  SessionHistoryReadParameters,
  SessionHistoryReadResult,
} from "../discovery/index.js";
import type {
  ProtocolEnvelope,
  ProtocolError,
  ProtocolRequestEnvelope,
} from "../envelope/index.js";
import type { EventsReadParameters, EventsReadResult } from "../event/index.js";
import type {
  ExecutionCatalogGetParameters,
  ExecutionCommandRunParameters,
  ExecutionFileReadParameters,
  ExecutionPlacementCreateParameters,
  ExecutionPlacementShowParameters,
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
  ExecutionResult,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointShowParameters,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemovePlanParameters,
  ExecutionWorktreeStatusParameters,
  ExecutionWorktreeSuccessResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionShowParameters,
} from "../execution/index.js";
import type {
  ConnectionGithubCreateParameters,
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeParameters,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowParameters,
  ConnectionGithubShowResult,
  PrLinkParameters,
  PrLinkResult,
  PrStatusParameters,
  PrStatusResult,
  PrWatchParameters,
  PrWatchResult,
} from "../github/index.js";
import type {
  GoalClearParameters,
  GoalClearResult,
  GoalMarkParameters,
  GoalMarkResult,
  GoalSetParameters,
  GoalSetResult,
  GoalShowParameters,
  GoalShowResult,
  GoalTransitionParameters,
  GoalTransitionResult,
  GoalUpdateParameters,
  GoalUpdateResult,
  SessionPauseConfirmParameters,
  SessionPauseConfirmResult,
  SessionPausePreviewParameters,
  SessionPausePreviewResult,
} from "../goal/index.js";
import type {
  HarnessInstallConfirmParameters,
  HarnessInstallConfirmResult,
  HarnessInstallPreviewParameters,
  HarnessInstallPreviewResult,
  HarnessUpdateConfirmParameters,
  HarnessUpdateConfirmResult,
  HarnessUpdatePreviewParameters,
  HarnessUpdatePreviewResult,
} from "../harness/install/index.js";
import type {
  InstalledHarnessListParameters,
  InstalledHarnessListResult,
} from "../harness/installed/index.js";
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
} from "../hold/index.js";
import type {
  InboxListParameters,
  InboxListResult,
  InboxRespondParameters,
  InboxRespondResult,
  InboxSettleParameters,
  InboxSettleResult,
  InboxShowParameters,
  InboxShowResult,
  InboxSnoozeParameters,
  InboxSnoozeResult,
} from "../inbox/index.js";
import type {
  IntegrationApplyAntigravityParameters,
  IntegrationApplyClaudeCodeParameters,
  IntegrationApplyCodexParameters,
  IntegrationApplyGrokCliParameters,
  IntegrationApplyMaiaAgentParameters,
  IntegrationApplyPiParameters,
  IntegrationApplyPiRpcParameters,
  IntegrationAuthorizationResult,
  IntegrationPlanAntigravityParameters,
  IntegrationPlanClaudeCodeParameters,
  IntegrationPlanCodexParameters,
  IntegrationPlanGrokCliParameters,
  IntegrationPlanMaiaAgentParameters,
  IntegrationPlanPiParameters,
  IntegrationPlanPiRpcParameters,
  IntegrationRemoveAntigravityParameters,
  IntegrationRemoveClaudeCodeParameters,
  IntegrationRemoveCodexParameters,
  IntegrationRemoveGrokCliParameters,
  IntegrationRemoveMaiaAgentParameters,
  IntegrationRemovePiParameters,
  IntegrationRemovePiRpcParameters,
  IntegrationStatusAntigravityParameters,
  IntegrationStatusClaudeCodeParameters,
  IntegrationStatusCodexParameters,
  IntegrationStatusGrokCliParameters,
  IntegrationStatusMaiaAgentParameters,
  IntegrationStatusPiParameters,
  IntegrationStatusPiRpcParameters,
} from "../integration-authorization/index.js";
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
} from "../interaction/index.js";
import type {
  InvocationContextResult,
  InvocationContextShowParameters,
} from "../invocation-context/index.js";
import type {
  NodeUpdateApplyConfirmParameters,
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewParameters,
  NodeUpdateApplyPreviewResult,
  NodeUpdateCheckResult,
  NodeUpdatePauseParameters,
  NodeUpdatePauseResult,
  NodeUpdatePolicyGetResult,
  NodeUpdatePolicySetParameters,
  NodeUpdatePolicySetResult,
  NodeUpdateResumeParameters,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmParameters,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewParameters,
  NodeUpdateRollbackPreviewResult,
  NodeUpdateShowResult,
  NodeUpdateStatusResult,
} from "../node-update/index.js";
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
} from "../orchestration/index.js";
import type {
  PairingConfirmParameters,
  PairingConfirmResult,
  PairingPreviewParameters,
  PairingPreviewResult,
  PairingRedeemParameters,
  PairingRedeemResult,
  PairingShowResult,
} from "../pairing/index.js";
import type {
  PortLeaseAcquireParameters,
  PortLeaseAcquireResult,
  PortLeaseListParameters,
  PortLeaseListResult,
  PortLeaseReleaseParameters,
  PortLeaseReleaseResult,
  PortLeaseRenewParameters,
  PortLeaseRenewResult,
} from "../port-lease/index.js";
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
  PrincipalConfirmParameters,
  PrincipalConfirmResult,
  PrincipalPreviewParameters,
  PrincipalPreviewResult,
  PrincipalShowResult,
} from "../principal/index.js";
import type {
  ProjectPageArchiveParameters,
  ProjectPageArchiveResult,
  ProjectPageCreateParameters,
  ProjectPageCreateResult,
  ProjectPageHistoryParameters,
  ProjectPageHistoryResult,
  ProjectPageListParameters,
  ProjectPageListResult,
  ProjectPagePatchParameters,
  ProjectPagePatchResult,
  ProjectPageRestoreParameters,
  ProjectPageRestoreResult,
  ProjectPageShowParameters,
  ProjectPageShowResult,
} from "../project-page/index.js";
import type {
  ProjectContextListParameters,
  ProjectContextRecordParameters,
  ProjectContextShowParameters,
  ProjectCreateConfirmParameters,
  ProjectCreatePreviewParameters,
  ProjectDiscoverParameters,
  ProjectInstructionsChangeConfirmParameters,
  ProjectInstructionsChangePreviewParameters,
  ProjectInstructionsShowParameters,
  ProjectKnowledgeAddChunkParameters,
  ProjectKnowledgeAddCommitParameters,
  ProjectKnowledgeAddConfirmParameters,
  ProjectKnowledgeAddPreviewParameters,
  ProjectKnowledgeListParameters,
  ProjectKnowledgeRemoveConfirmParameters,
  ProjectKnowledgeRemovePreviewParameters,
  ProjectKnowledgeSearchParameters,
  ProjectListParameters,
  ProjectRegisterParameters,
  ProjectRenameConfirmParameters,
  ProjectRenamePreviewParameters,
  ProjectShowParameters,
  ProjectWorkspaceResult,
  WorkspaceBranchesListParameters,
  WorkspaceCodeHostAccessShowParameters,
  WorkspaceCodeHostIssuesListParameters,
  WorkspaceCodeHostPullRequestsListParameters,
  WorkspaceCodeHostShowParameters,
  WorkspaceContextShowParameters,
  WorkspaceListParameters,
  WorkspaceMembershipAttachParameters,
  WorkspaceRepositoryAttachParameters,
  WorkspaceSelectParameters,
  WorkspaceShowParameters,
} from "../project-workspace/index.js";
import type {
  ProviderPoolListParameters,
  ProviderPoolListResult,
} from "../provider/index.js";
import type {
  ReachConfirmParameters,
  ReachConfirmResult,
  ReachPreviewParameters,
  ReachPreviewResult,
  ReachShowResult,
} from "../reach/index.js";
import type {
  ReferenceResolveParameters,
  ReferenceResolveResult,
} from "../reference/index.js";
import type {
  RemoteNodeInstallConfirmParameters,
  RemoteNodeInstallConfirmResult,
  RemoteNodeInstallPreviewParameters,
  RemoteNodeInstallPreviewResult,
  RemoteNodeListParameters,
  RemoteNodeListResult,
  RemoteNodeRegisterConfirmParameters,
  RemoteNodeRegisterConfirmResult,
  RemoteNodeRegisterPreviewParameters,
  RemoteNodeRegisterPreviewResult,
  RemoteNodeRemoveConfirmParameters,
  RemoteNodeRemoveConfirmResult,
  RemoteNodeRemovePreviewParameters,
  RemoteNodeRemovePreviewResult,
} from "../remote-node/index.js";
import type {
  RoutineCreateConfirmParameters,
  RoutineCreateConfirmResult,
  RoutineCreatePreviewParameters,
  RoutineCreatePreviewResult,
  RoutineDisableConfirmParameters,
  RoutineDisableConfirmResult,
  RoutineDisablePreviewParameters,
  RoutineDisablePreviewResult,
  RoutineListParameters,
  RoutineListResult,
  RoutineMoveConfirmParameters,
  RoutineMoveConfirmResult,
  RoutineMovePreviewParameters,
  RoutineMovePreviewResult,
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunConfirmParameters,
  RoutineRunConfirmResult,
  RoutineRunPreviewResult,
  RoutineRunsParameters,
  RoutineRunsResult,
  RoutineShowParameters,
  RoutineShowResult,
  RoutineTransitionParameters,
  RoutineTriggerCreateConfirmParameters,
  RoutineTriggerCreateConfirmResult,
  RoutineTriggerCreatePreviewParameters,
  RoutineTriggerCreatePreviewResult,
  RoutineTriggerDisableParameters,
  RoutineTriggerDisableResult,
  RoutineTriggerListParameters,
  RoutineTriggerListResult,
  RoutineUpdateConfirmParameters,
  RoutineUpdateConfirmResult,
  RoutineUpdatePreviewParameters,
  RoutineUpdatePreviewResult,
} from "../routine/index.js";
import type {
  RunLedgerCreateParameters,
  RunLedgerCreateResult,
  RunLedgerListParameters,
  RunLedgerListResult,
  RunLedgerTaskDispatchParameters,
  RunLedgerTaskDispatchResult,
  RunLedgerTaskListParameters,
  RunLedgerTaskListResult,
  RunLedgerTaskSettleParameters,
  RunLedgerTaskSettleResult,
  RunLedgerTaskShowParameters,
  RunLedgerTaskShowResult,
} from "../run-ledger/index.js";
import type {
  RuntimeProbeParameters,
  RuntimeProbeResult,
} from "../runtime/index.js";
import { makeEffectRuntimeSchema } from "../runtime-schema/effect-schema.js";
import type {
  InferRuntimeSchema,
  RuntimeSchema,
} from "../runtime-schema/index.js";
import type {
  SecretRequestParameters,
  SecretRequestResult,
  SecretSetConfirmParameters,
  SecretSetConfirmResult,
  SecretSetPreviewParameters,
  SecretSetPreviewResult,
} from "../secret/index.js";
import type {
  AgentPermissionConfirmParameters,
  AgentPermissionConfirmResult,
  AgentPermissionPreviewParameters,
  AgentPermissionPreviewResult,
  SessionArchiveParameters,
  SessionCreateParameters,
  SessionDefaultsShowParameters,
  SessionDiffParameters,
  SessionEventsListParameters,
  SessionForkConfirmParameters,
  SessionForkPreviewParameters,
  SessionGitStatusParameters,
  SessionInboxAckParameters,
  SessionInboxCheckParameters,
  SessionListParameters,
  SessionMessageSendParameters,
  SessionObserveParameters,
  SessionPinParameters,
  SessionPlacementShowParameters,
  SessionRenameParameters,
  SessionResult,
  SessionResumeParameters,
  SessionSearchParameters,
  SessionSetupConfirmParameters,
  SessionSetupPreviewParameters,
  SessionShowParameters,
  SessionSpawnCapsConfirmParameters,
  SessionSpawnCapsConfirmResult,
  SessionSpawnCapsPreviewParameters,
  SessionSpawnCapsPreviewResult,
  SessionSpawnCapsShowParameters,
  SessionSpawnCapsShowResult,
  SessionSpawnConfirmParameters,
  SessionSpawnPreviewParameters,
  SessionSpawnRecordParameters,
  SessionSpawnRecordResult,
  SessionStartParameters,
  SessionStopParameters,
  SessionSwitchConfirmParameters,
  SessionSwitchPreviewParameters,
  SessionWaitParameters,
} from "../session/index.js";
import type {
  SessionCommandConfirmParameters,
  SessionCommandConfirmResult,
  SessionCommandListParameters,
  SessionCommandListResult,
  SessionCommandPreviewParameters,
  SessionCommandPreviewResult,
  SessionCommandSendParameters,
  SessionCommandSendResult,
} from "../session-command/index.js";
import type {
  ProjectGuardConfirmParameters,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewParameters,
  ProjectGuardPreviewResult,
  ProjectGuardShowParameters,
  ProjectGuardShowResult,
} from "../session-guard/index.js";
import type {
  SessionToolsShowParameters,
  SessionToolsShowResult,
} from "../session-tool/index.js";
import type {
  SkillsSyncConfirmParameters,
  SkillsSyncConfirmResult,
  SkillsSyncPreviewParameters,
  SkillsSyncPreviewResult,
  SkillsSyncShowParameters,
  SkillsSyncShowResult,
} from "../skills-sync/index.js";
import type {
  TeamWorkspaceBootstrapApplyParameters,
  TeamWorkspaceBootstrapApplyResult,
  TeamWorkspaceBootstrapPreviewParameters,
  TeamWorkspaceBootstrapPreviewResult,
} from "../team-workspace/index.js";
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
  TerminalCreateParameters,
  TerminalEventsListParameters,
  TerminalListParameters,
  TerminalReadParameters,
  TerminalResult,
  TerminalShowParameters,
} from "../terminal/index.js";
import type {
  TurnAttachmentPolicyParameters,
  TurnCancelParameters,
  TurnInterruptParameters,
  TurnQueueEditParameters,
  TurnQueueListParameters,
  TurnQueuePromoteParameters,
  TurnResult,
  TurnSendParameters,
  TurnShowParameters,
  TurnSteerConfirmParameters,
  TurnSteerPreviewParameters,
  TurnWaitParameters,
} from "../turn/index.js";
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
} from "../voice/index.js";
import type {
  WebhooksChangeConfirmParameters,
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewParameters,
  WebhooksChangePreviewResult,
  WebhooksDeliveriesParameters,
  WebhooksDeliveriesResult,
  WebhooksListParameters,
  WebhooksListResult,
} from "../webhooks/index.js";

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
  nodeApiLoopbackEndpointEffectSchema,
  nodeApiObservationCheckpointEffectSchema,
  nodeApiObservationFrameEffectSchema,
  nodeApiObservationRecordEffectSchema,
  nodeApiObservationScopeEffectSchema,
  nodeApiObservationSubscribeEffectSchema,
  nodeApiObservedAggregateEffectSchema,
  nodeApiReadyRecordEffectSchema,
  receiptListParametersEffectSchema,
} from "./effect-schema.js";
import {
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
  LOCAL_NODE_REQUEST_METHODS,
  type LocalNodeRequestMethod,
} from "./node-api/index.js";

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
  | LocalNodeRequest<"agents.change.confirm", AgentsChangeConfirmParameters>
  | LocalNodeRequest<"agents.change.preview", AgentsChangePreviewParameters>
  | LocalNodeRequest<"agents.detect", AgentsDetectParameters>
  | LocalNodeRequest<"agents.list", AgentsListParameters>
  | LocalNodeRequest<"agents.show", AgentsShowParameters>
  | LocalNodeRequest<"approval.list", ApprovalListParameters>
  | LocalNodeRequest<"approval.respond", ApprovalRespondParameters>
  | LocalNodeRequest<"approval.show", ApprovalShowParameters>
  | LocalNodeRequest<"board.message.post", BoardMessagePostParameters>
  | LocalNodeRequest<"board.message.reply", BoardMessageReplyParameters>
  | LocalNodeRequest<"board.path.read", BoardPathReadParameters>
  | LocalNodeRequest<"board.task.assign", BoardTaskAssignParameters>
  | LocalNodeRequest<"board.task.cancel", BoardTaskCancelParameters>
  | LocalNodeRequest<"board.task.claim", BoardTaskClaimParameters>
  | LocalNodeRequest<"board.task.complete", BoardTaskCompleteParameters>
  | LocalNodeRequest<"board.task.create", BoardTaskCreateParameters>
  | LocalNodeRequest<"board.task.fail", BoardTaskFailParameters>
  | LocalNodeRequest<"board.task.list", BoardTaskListParameters>
  | LocalNodeRequest<
      "board.task.needs.replace",
      BoardTaskNeedsReplaceParameters
    >
  | LocalNodeRequest<"board.task.plan", BoardTaskPlanParameters>
  | LocalNodeRequest<"board.task.promote", BoardTaskPromoteParameters>
  | LocalNodeRequest<"board.task.release", BoardTaskReleaseParameters>
  | LocalNodeRequest<"board.task.renew", BoardTaskRenewParameters>
  | LocalNodeRequest<"board.task.reopen", BoardTaskReopenParameters>
  | LocalNodeRequest<"board.task.show", BoardTaskShowParameters>
  | LocalNodeRequest<"board.thread.show", BoardThreadShowParameters>
  | LocalNodeRequest<"connection.capacity.set", ConnectionCapacitySetParameters>
  | LocalNodeRequest<"connection.create", ConnectionCreateParameters>
  | LocalNodeRequest<"connection.detect", ConnectionDetectParameters>
  | LocalNodeRequest<
      "connection.executors.list",
      ConnectionExecutorsListParameters
    >
  | LocalNodeRequest<
      "connection.executors.show",
      ConnectionExecutorsShowParameters
    >
  | LocalNodeRequest<
      "connection.gateway.create",
      ConnectionGatewayCreateParameters
    >
  | LocalNodeRequest<
      "connection.github.create",
      ConnectionGithubCreateParameters
    >
  | LocalNodeRequest<
      "connection.github.revoke",
      ConnectionGithubRevokeParameters
    >
  | LocalNodeRequest<"connection.github.show", ConnectionGithubShowParameters>
  | LocalNodeRequest<"connection.grant.list", ConnectionGrantListParameters>
  | LocalNodeRequest<
      "connection.grant.set.confirm",
      ConnectionGrantSetConfirmParameters
    >
  | LocalNodeRequest<
      "connection.grant.set.preview",
      ConnectionGrantSetPreviewParameters
    >
  | LocalNodeRequest<"connection.list", ConnectionListParameters>
  | LocalNodeRequest<"connection.login.start", ConnectionLoginStartParameters>
  | LocalNodeRequest<"connection.models.list", ConnectionModelsListParameters>
  | LocalNodeRequest<"connection.pool.list", ConnectionPoolListParameters>
  | LocalNodeRequest<
      "connection.pool.set.confirm",
      ConnectionPoolSetConfirmParameters
    >
  | LocalNodeRequest<
      "connection.pool.set.preview",
      ConnectionPoolSetPreviewParameters
    >
  | LocalNodeRequest<"connection.show", ConnectionShowParameters>
  | LocalNodeRequest<"connection.state.set", ConnectionStateSetParameters>
  | LocalNodeRequest<
      "connection.system.confirm",
      ConnectionSystemConfirmParameters
    >
  | LocalNodeRequest<
      "connection.system.preview",
      ConnectionSystemPreviewParameters
    >
  | LocalNodeRequest<
      "connection.upkeep.confirm",
      ConnectionUpkeepConfirmParameters
    >
  | LocalNodeRequest<
      "connection.upkeep.preview",
      ConnectionUpkeepPreviewParameters
    >
  | LocalNodeRequest<
      "connection.upkeep.refresh",
      ConnectionUpkeepRefreshParameters
    >
  | LocalNodeRequest<"connection.usage.show", ConnectionUsageShowParameters>
  | LocalNodeRequest<
      "container.create.confirm",
      ContainerCreateConfirmParameters
    >
  | LocalNodeRequest<
      "container.create.preview",
      ContainerCreatePreviewParameters
    >
  | LocalNodeRequest<"container.index.list", ContainerIndexListParameters>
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
  | LocalNodeRequest<"discovery.sessions.list", DiscoverySessionsListParameters>
  | LocalNodeRequest<"events.read", EventsReadParameters>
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
  | LocalNodeRequest<"goal.clear", GoalClearParameters>
  | LocalNodeRequest<"goal.mark", GoalMarkParameters>
  | LocalNodeRequest<"goal.set", GoalSetParameters>
  | LocalNodeRequest<"goal.show", GoalShowParameters>
  | LocalNodeRequest<"goal.transition", GoalTransitionParameters>
  | LocalNodeRequest<"goal.update", GoalUpdateParameters>
  | LocalNodeRequest<"harness.install.confirm", HarnessInstallConfirmParameters>
  | LocalNodeRequest<"harness.install.preview", HarnessInstallPreviewParameters>
  | LocalNodeRequest<"harness.installed.list", InstalledHarnessListParameters>
  | LocalNodeRequest<"harness.update.confirm", HarnessUpdateConfirmParameters>
  | LocalNodeRequest<"harness.update.preview", HarnessUpdatePreviewParameters>
  | LocalNodeRequest<"hold.list", HoldListParameters>
  | LocalNodeRequest<"hold.place.confirm", HoldPlaceConfirmParameters>
  | LocalNodeRequest<"hold.place.preview", HoldPlacePreviewParameters>
  | LocalNodeRequest<"hold.release.confirm", HoldReleaseConfirmParameters>
  | LocalNodeRequest<"hold.release.preview", HoldReleasePreviewParameters>
  | LocalNodeRequest<"inbox.list", InboxListParameters>
  | LocalNodeRequest<"inbox.respond", InboxRespondParameters>
  | LocalNodeRequest<"inbox.settle", InboxSettleParameters>
  | LocalNodeRequest<"inbox.show", InboxShowParameters>
  | LocalNodeRequest<"inbox.snooze", InboxSnoozeParameters>
  | LocalNodeRequest<
      "integration.apply.antigravity",
      IntegrationApplyAntigravityParameters
    >
  | LocalNodeRequest<
      "integration.apply.claude-code",
      IntegrationApplyClaudeCodeParameters
    >
  | LocalNodeRequest<"integration.apply.codex", IntegrationApplyCodexParameters>
  | LocalNodeRequest<
      "integration.apply.grok-cli",
      IntegrationApplyGrokCliParameters
    >
  | LocalNodeRequest<
      "integration.apply.maia-agent",
      IntegrationApplyMaiaAgentParameters
    >
  | LocalNodeRequest<"integration.apply.pi", IntegrationApplyPiParameters>
  | LocalNodeRequest<
      "integration.apply.pi-rpc",
      IntegrationApplyPiRpcParameters
    >
  | LocalNodeRequest<
      "integration.plan.antigravity",
      IntegrationPlanAntigravityParameters
    >
  | LocalNodeRequest<
      "integration.plan.claude-code",
      IntegrationPlanClaudeCodeParameters
    >
  | LocalNodeRequest<"integration.plan.codex", IntegrationPlanCodexParameters>
  | LocalNodeRequest<
      "integration.plan.grok-cli",
      IntegrationPlanGrokCliParameters
    >
  | LocalNodeRequest<
      "integration.plan.maia-agent",
      IntegrationPlanMaiaAgentParameters
    >
  | LocalNodeRequest<"integration.plan.pi", IntegrationPlanPiParameters>
  | LocalNodeRequest<"integration.plan.pi-rpc", IntegrationPlanPiRpcParameters>
  | LocalNodeRequest<
      "integration.remove.antigravity",
      IntegrationRemoveAntigravityParameters
    >
  | LocalNodeRequest<
      "integration.remove.claude-code",
      IntegrationRemoveClaudeCodeParameters
    >
  | LocalNodeRequest<
      "integration.remove.codex",
      IntegrationRemoveCodexParameters
    >
  | LocalNodeRequest<
      "integration.remove.grok-cli",
      IntegrationRemoveGrokCliParameters
    >
  | LocalNodeRequest<
      "integration.remove.maia-agent",
      IntegrationRemoveMaiaAgentParameters
    >
  | LocalNodeRequest<"integration.remove.pi", IntegrationRemovePiParameters>
  | LocalNodeRequest<
      "integration.remove.pi-rpc",
      IntegrationRemovePiRpcParameters
    >
  | LocalNodeRequest<
      "integration.status.antigravity",
      IntegrationStatusAntigravityParameters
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
      "integration.status.grok-cli",
      IntegrationStatusGrokCliParameters
    >
  | LocalNodeRequest<
      "integration.status.maia-agent",
      IntegrationStatusMaiaAgentParameters
    >
  | LocalNodeRequest<"integration.status.pi", IntegrationStatusPiParameters>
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
  | LocalNodeRequest<"node.pairing.confirm", PairingConfirmParameters>
  | LocalNodeRequest<"node.pairing.preview", PairingPreviewParameters>
  | LocalNodeRequest<"node.pairing.redeem", PairingRedeemParameters>
  | LocalNodeRequest<"node.pairing.show", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.principal.confirm", PrincipalConfirmParameters>
  | LocalNodeRequest<"node.principal.preview", PrincipalPreviewParameters>
  | LocalNodeRequest<"node.principal.show", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.reach.confirm", ReachConfirmParameters>
  | LocalNodeRequest<"node.reach.preview", ReachPreviewParameters>
  | LocalNodeRequest<"node.reach.show", Readonly<Record<string, never>>>
  | LocalNodeRequest<
      "node.remote.install.confirm",
      RemoteNodeInstallConfirmParameters
    >
  | LocalNodeRequest<
      "node.remote.install.preview",
      RemoteNodeInstallPreviewParameters
    >
  | LocalNodeRequest<"node.remote.list", RemoteNodeListParameters>
  | LocalNodeRequest<
      "node.remote.register.confirm",
      RemoteNodeRegisterConfirmParameters
    >
  | LocalNodeRequest<
      "node.remote.register.preview",
      RemoteNodeRegisterPreviewParameters
    >
  | LocalNodeRequest<
      "node.remote.remove.confirm",
      RemoteNodeRemoveConfirmParameters
    >
  | LocalNodeRequest<
      "node.remote.remove.preview",
      RemoteNodeRemovePreviewParameters
    >
  | LocalNodeRequest<"node.shutdown", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.status", Readonly<Record<string, never>>>
  | LocalNodeRequest<
      "node.update.apply.confirm",
      NodeUpdateApplyConfirmParameters
    >
  | LocalNodeRequest<
      "node.update.apply.preview",
      NodeUpdateApplyPreviewParameters
    >
  | LocalNodeRequest<"node.update.check", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.update.pause", NodeUpdatePauseParameters>
  | LocalNodeRequest<"node.update.policy.get", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.update.policy.set", NodeUpdatePolicySetParameters>
  | LocalNodeRequest<"node.update.resume", NodeUpdateResumeParameters>
  | LocalNodeRequest<
      "node.update.rollback.confirm",
      NodeUpdateRollbackConfirmParameters
    >
  | LocalNodeRequest<
      "node.update.rollback.preview",
      NodeUpdateRollbackPreviewParameters
    >
  | LocalNodeRequest<"node.update.show", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.update.status", Readonly<Record<string, never>>>
  | LocalNodeRequest<"port.lease.acquire", PortLeaseAcquireParameters>
  | LocalNodeRequest<"port.lease.list", PortLeaseListParameters>
  | LocalNodeRequest<"port.lease.release", PortLeaseReleaseParameters>
  | LocalNodeRequest<"port.lease.renew", PortLeaseRenewParameters>
  | LocalNodeRequest<"pr.link", PrLinkParameters>
  | LocalNodeRequest<"pr.status", PrStatusParameters>
  | LocalNodeRequest<"pr.watch", PrWatchParameters>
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
  | LocalNodeRequest<"project.discover", ProjectDiscoverParameters>
  | LocalNodeRequest<"project.guard.confirm", ProjectGuardConfirmParameters>
  | LocalNodeRequest<"project.guard.preview", ProjectGuardPreviewParameters>
  | LocalNodeRequest<"project.guard.show", ProjectGuardShowParameters>
  | LocalNodeRequest<
      "project.instructions.change.confirm",
      ProjectInstructionsChangeConfirmParameters
    >
  | LocalNodeRequest<
      "project.instructions.change.preview",
      ProjectInstructionsChangePreviewParameters
    >
  | LocalNodeRequest<
      "project.instructions.show",
      ProjectInstructionsShowParameters
    >
  | LocalNodeRequest<
      "project.knowledge.add.chunk",
      ProjectKnowledgeAddChunkParameters
    >
  | LocalNodeRequest<
      "project.knowledge.add.commit",
      ProjectKnowledgeAddCommitParameters
    >
  | LocalNodeRequest<
      "project.knowledge.add.confirm",
      ProjectKnowledgeAddConfirmParameters
    >
  | LocalNodeRequest<
      "project.knowledge.add.preview",
      ProjectKnowledgeAddPreviewParameters
    >
  | LocalNodeRequest<"project.knowledge.list", ProjectKnowledgeListParameters>
  | LocalNodeRequest<
      "project.knowledge.remove.confirm",
      ProjectKnowledgeRemoveConfirmParameters
    >
  | LocalNodeRequest<
      "project.knowledge.remove.preview",
      ProjectKnowledgeRemovePreviewParameters
    >
  | LocalNodeRequest<
      "project.knowledge.search",
      ProjectKnowledgeSearchParameters
    >
  | LocalNodeRequest<"project.list", ProjectListParameters>
  | LocalNodeRequest<"project.page.archive", ProjectPageArchiveParameters>
  | LocalNodeRequest<"project.page.create", ProjectPageCreateParameters>
  | LocalNodeRequest<"project.page.history", ProjectPageHistoryParameters>
  | LocalNodeRequest<"project.page.list", ProjectPageListParameters>
  | LocalNodeRequest<"project.page.patch", ProjectPagePatchParameters>
  | LocalNodeRequest<"project.page.restore", ProjectPageRestoreParameters>
  | LocalNodeRequest<"project.page.show", ProjectPageShowParameters>
  | LocalNodeRequest<"project.register", ProjectRegisterParameters>
  | LocalNodeRequest<"project.rename.confirm", ProjectRenameConfirmParameters>
  | LocalNodeRequest<"project.rename.preview", ProjectRenamePreviewParameters>
  | LocalNodeRequest<"project.show", ProjectShowParameters>
  | LocalNodeRequest<"provider.pool.list", ProviderPoolListParameters>
  | LocalNodeRequest<"receipt.get", ReceiptGetParameters>
  | LocalNodeRequest<"receipt.list", ReceiptListParameters>
  | LocalNodeRequest<"reference.resolve", ReferenceResolveParameters>
  | LocalNodeRequest<"routine.create.confirm", RoutineCreateConfirmParameters>
  | LocalNodeRequest<"routine.create.preview", RoutineCreatePreviewParameters>
  | LocalNodeRequest<"routine.disable.confirm", RoutineDisableConfirmParameters>
  | LocalNodeRequest<"routine.disable.preview", RoutineDisablePreviewParameters>
  | LocalNodeRequest<"routine.list", RoutineListParameters>
  | LocalNodeRequest<"routine.move.confirm", RoutineMoveConfirmParameters>
  | LocalNodeRequest<"routine.move.preview", RoutineMovePreviewParameters>
  | LocalNodeRequest<"routine.pause", RoutineTransitionParameters>
  | LocalNodeRequest<"routine.resume", RoutineTransitionParameters>
  | LocalNodeRequest<"routine.run.confirm", RoutineRunConfirmParameters>
  | LocalNodeRequest<"routine.run.preview", RoutineTransitionParameters>
  | LocalNodeRequest<"routine.runs", RoutineRunsParameters>
  | LocalNodeRequest<"routine.show", RoutineShowParameters>
  | LocalNodeRequest<
      "routine.trigger.create.confirm",
      RoutineTriggerCreateConfirmParameters
    >
  | LocalNodeRequest<
      "routine.trigger.create.preview",
      RoutineTriggerCreatePreviewParameters
    >
  | LocalNodeRequest<"routine.trigger.disable", RoutineTriggerDisableParameters>
  | LocalNodeRequest<"routine.trigger.list", RoutineTriggerListParameters>
  | LocalNodeRequest<"routine.update.confirm", RoutineUpdateConfirmParameters>
  | LocalNodeRequest<"routine.update.preview", RoutineUpdatePreviewParameters>
  | LocalNodeRequest<"run.create", OrchestrationRunCreateParameters>
  | LocalNodeRequest<
      "run.dispatch.settle-terminal",
      OrchestrationDispatchSettleTerminalParameters
    >
  | LocalNodeRequest<"run.dispatch.show", OrchestrationDispatchShowParameters>
  | LocalNodeRequest<"run.inbox.ack", OrchestrationInboxAckParameters>
  | LocalNodeRequest<"run.inbox.check", OrchestrationInboxCheckParameters>
  | LocalNodeRequest<"run.ledger.create", RunLedgerCreateParameters>
  | LocalNodeRequest<"run.ledger.list", RunLedgerListParameters>
  | LocalNodeRequest<
      "run.ledger.task.dispatch",
      RunLedgerTaskDispatchParameters
    >
  | LocalNodeRequest<"run.ledger.task.list", RunLedgerTaskListParameters>
  | LocalNodeRequest<"run.ledger.task.settle", RunLedgerTaskSettleParameters>
  | LocalNodeRequest<"run.ledger.task.show", RunLedgerTaskShowParameters>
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
  | LocalNodeRequest<"secret.request", SecretRequestParameters>
  | LocalNodeRequest<"secret.set.confirm", SecretSetConfirmParameters>
  | LocalNodeRequest<"secret.set.preview", SecretSetPreviewParameters>
  | LocalNodeRequest<"session.adopt.confirm", SessionAdoptConfirmParameters>
  | LocalNodeRequest<"session.adopt.preview", SessionAdoptPreviewParameters>
  | LocalNodeRequest<
      "session.agent-permission.confirm",
      AgentPermissionConfirmParameters
    >
  | LocalNodeRequest<
      "session.agent-permission.preview",
      AgentPermissionPreviewParameters
    >
  | LocalNodeRequest<"session.archive", SessionArchiveParameters>
  | LocalNodeRequest<"session.command.confirm", SessionCommandConfirmParameters>
  | LocalNodeRequest<"session.command.list", SessionCommandListParameters>
  | LocalNodeRequest<"session.command.preview", SessionCommandPreviewParameters>
  | LocalNodeRequest<"session.command.send", SessionCommandSendParameters>
  | LocalNodeRequest<"session.create", SessionCreateParameters>
  | LocalNodeRequest<"session.defaults.show", SessionDefaultsShowParameters>
  | LocalNodeRequest<"session.detach.confirm", SessionDetachConfirmParameters>
  | LocalNodeRequest<"session.detach.preview", SessionDetachPreviewParameters>
  | LocalNodeRequest<"session.diff", SessionDiffParameters>
  | LocalNodeRequest<"session.events.list", SessionEventsListParameters>
  | LocalNodeRequest<"session.fork.confirm", SessionForkConfirmParameters>
  | LocalNodeRequest<"session.fork.preview", SessionForkPreviewParameters>
  | LocalNodeRequest<"session.git.status", SessionGitStatusParameters>
  | LocalNodeRequest<"session.history.read", SessionHistoryReadParameters>
  | LocalNodeRequest<"session.inbox.ack", SessionInboxAckParameters>
  | LocalNodeRequest<"session.inbox.check", SessionInboxCheckParameters>
  | LocalNodeRequest<"session.list", SessionListParameters>
  | LocalNodeRequest<"session.message.send", SessionMessageSendParameters>
  | LocalNodeRequest<"session.observe", SessionObserveParameters>
  | LocalNodeRequest<"session.pause.confirm", SessionPauseConfirmParameters>
  | LocalNodeRequest<"session.pause.preview", SessionPausePreviewParameters>
  | LocalNodeRequest<"session.pin", SessionPinParameters>
  | LocalNodeRequest<"session.placement.show", SessionPlacementShowParameters>
  | LocalNodeRequest<"session.rename", SessionRenameParameters>
  | LocalNodeRequest<"session.resume", SessionResumeParameters>
  | LocalNodeRequest<"session.search", SessionSearchParameters>
  | LocalNodeRequest<"session.setup.confirm", SessionSetupConfirmParameters>
  | LocalNodeRequest<"session.setup.preview", SessionSetupPreviewParameters>
  | LocalNodeRequest<"session.show", SessionShowParameters>
  | LocalNodeRequest<
      "session.spawn-caps.confirm",
      SessionSpawnCapsConfirmParameters
    >
  | LocalNodeRequest<
      "session.spawn-caps.preview",
      SessionSpawnCapsPreviewParameters
    >
  | LocalNodeRequest<"session.spawn-caps.show", SessionSpawnCapsShowParameters>
  | LocalNodeRequest<"session.spawn.confirm", SessionSpawnConfirmParameters>
  | LocalNodeRequest<"session.spawn.preview", SessionSpawnPreviewParameters>
  | LocalNodeRequest<"session.spawn.record", SessionSpawnRecordParameters>
  | LocalNodeRequest<"session.start", SessionStartParameters>
  | LocalNodeRequest<"session.stop", SessionStopParameters>
  | LocalNodeRequest<"session.switch.confirm", SessionSwitchConfirmParameters>
  | LocalNodeRequest<"session.switch.preview", SessionSwitchPreviewParameters>
  | LocalNodeRequest<"session.tools.show", SessionToolsShowParameters>
  | LocalNodeRequest<"session.wait", SessionWaitParameters>
  | LocalNodeRequest<"skills.sync.confirm", SkillsSyncConfirmParameters>
  | LocalNodeRequest<"skills.sync.preview", SkillsSyncPreviewParameters>
  | LocalNodeRequest<"skills.sync.show", SkillsSyncShowParameters>
  | LocalNodeRequest<
      "team-workspace.bootstrap.apply",
      TeamWorkspaceBootstrapApplyParameters
    >
  | LocalNodeRequest<
      "team-workspace.bootstrap.preview",
      TeamWorkspaceBootstrapPreviewParameters
    >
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
  | LocalNodeRequest<"turn.attachment.policy", TurnAttachmentPolicyParameters>
  | LocalNodeRequest<"turn.cancel", TurnCancelParameters>
  | LocalNodeRequest<"turn.interrupt", TurnInterruptParameters>
  | LocalNodeRequest<"turn.queue.edit", TurnQueueEditParameters>
  | LocalNodeRequest<"turn.queue.list", TurnQueueListParameters>
  | LocalNodeRequest<"turn.queue.promote", TurnQueuePromoteParameters>
  | LocalNodeRequest<"turn.send", TurnSendParameters>
  | LocalNodeRequest<"turn.show", TurnShowParameters>
  | LocalNodeRequest<"turn.steer.confirm", TurnSteerConfirmParameters>
  | LocalNodeRequest<"turn.steer.preview", TurnSteerPreviewParameters>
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
  | LocalNodeRequest<"webhooks.change.confirm", WebhooksChangeConfirmParameters>
  | LocalNodeRequest<"webhooks.change.preview", WebhooksChangePreviewParameters>
  | LocalNodeRequest<"webhooks.deliveries", WebhooksDeliveriesParameters>
  | LocalNodeRequest<"webhooks.list", WebhooksListParameters>
  | LocalNodeRequest<"workspace.branches.list", WorkspaceBranchesListParameters>
  | LocalNodeRequest<
      "workspace.code-host.access.show",
      WorkspaceCodeHostAccessShowParameters
    >
  | LocalNodeRequest<
      "workspace.code-host.issues.list",
      WorkspaceCodeHostIssuesListParameters
    >
  | LocalNodeRequest<
      "workspace.code-host.pull-requests.list",
      WorkspaceCodeHostPullRequestsListParameters
    >
  | LocalNodeRequest<
      "workspace.code-host.show",
      WorkspaceCodeHostShowParameters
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
  | LocalNodeRequest<"workspace.show", WorkspaceShowParameters>
  | {
      [M in keyof BrowserParametersByMethod]: LocalNodeRequest<
        M,
        BrowserParametersByMethod[M]
      >;
    }[keyof BrowserParametersByMethod];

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
const localNodeInvocationAuthenticationSchema = makeEffectRuntimeSchema(
  localNodeInvocationAuthenticationEffectSchema,
);
type LocalNodeInvocationAuthentication = InferRuntimeSchema<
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
  | AgentsChangeConfirmResult
  | AgentsChangePreviewResult
  | AgentsDetectResult
  | AgentsListResult
  | AgentsShowResult
  | ApprovalListResult
  | ApprovalRespondResult
  | ApprovalShowResult
  | BoardMessagePostResult
  | BoardMessageReplyResult
  | BoardPathReadResult
  | BoardTaskAssignResult
  | BoardTaskCancelResult
  | BoardTaskClaimResult
  | BoardTaskCompleteResult
  | BoardTaskCreateResult
  | BoardTaskFailResult
  | BoardTaskListResult
  | BoardTaskNeedsReplaceResult
  | BoardTaskPlanResult
  | BoardTaskPromoteResult
  | BoardTaskReleaseResult
  | BoardTaskRenewResult
  | BoardTaskReopenResult
  | BoardTaskShowResult
  | BoardThreadShowResult
  | BrowserResult
  | ConnectionCapacitySetResult
  | ConnectionCreateResult
  | ConnectionDetectResult
  | ConnectionExecutorsListResult
  | ConnectionExecutorsShowResult
  | ConnectionGatewayCreateResult
  | ConnectionGithubCreateResult
  | ConnectionGithubRevokeResult
  | ConnectionGithubShowResult
  | ConnectionGrantListResult
  | ConnectionGrantSetConfirmResult
  | ConnectionGrantSetPreviewResult
  | ConnectionListResult
  | ConnectionLoginStartResult
  | ConnectionModelsListResult
  | ConnectionPoolListResult
  | ConnectionPoolSetConfirmResult
  | ConnectionPoolSetPreviewResult
  | ConnectionShowResult
  | ConnectionStateSetResult
  | ConnectionSystemConfirmResult
  | ConnectionSystemPreviewResult
  | ConnectionUpkeepConfirmResult
  | ConnectionUpkeepPreviewResult
  | ConnectionUpkeepRefreshResult
  | ConnectionUsageShowResult
  | ContainerCreateConfirmResult
  | ContainerCreatePreviewResult
  | ContainerIndexListResult
  | ContainerListResult
  | ContainerRenameConfirmResult
  | ContainerRenamePreviewResult
  | ContainerShowResult
  | DiscoverySessionsListResult
  | EventsReadResult
  | ExecutionRelocationApplyResult
  | ExecutionRelocationPlanResult
  | ExecutionRelocationReconcileResult
  | ExecutionRelocationShowResult
  | ExecutionResult
  | ExecutionWorktreeSuccessResult
  | GoalClearResult
  | GoalMarkResult
  | GoalSetResult
  | GoalShowResult
  | GoalTransitionResult
  | GoalUpdateResult
  | HarnessInstallConfirmResult
  | HarnessInstallPreviewResult
  | HarnessUpdateConfirmResult
  | HarnessUpdatePreviewResult
  | HoldListResult
  | HoldPlaceConfirmResult
  | HoldPlacePreviewResult
  | HoldReleaseConfirmResult
  | HoldReleasePreviewResult
  | InboxListResult
  | InboxRespondResult
  | InboxSettleResult
  | InboxShowResult
  | InboxSnoozeResult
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
  | NodeUpdateApplyConfirmResult
  | NodeUpdateApplyPreviewResult
  | NodeUpdateCheckResult
  | NodeUpdatePauseResult
  | NodeUpdatePolicyGetResult
  | NodeUpdatePolicySetResult
  | NodeUpdateResumeResult
  | NodeUpdateRollbackConfirmResult
  | NodeUpdateRollbackPreviewResult
  | NodeUpdateShowResult
  | NodeUpdateStatusResult
  | OrchestrationResult
  | PairingConfirmResult
  | PairingPreviewResult
  | PairingRedeemResult
  | PairingShowResult
  | PortLeaseAcquireResult
  | PortLeaseListResult
  | PortLeaseReleaseResult
  | PortLeaseRenewResult
  | PresentationCatalogResult
  | PresentationDirectoryResult
  | PresentationProjectListResult
  | PresentationSessionListResult
  | PrincipalConfirmResult
  | PrincipalPreviewResult
  | PrincipalShowResult
  | PrLinkResult
  | ProjectGuardConfirmResult
  | ProjectGuardPreviewResult
  | ProjectGuardShowResult
  | ProjectPageArchiveResult
  | ProjectPageCreateResult
  | ProjectPageHistoryResult
  | ProjectPageListResult
  | ProjectPagePatchResult
  | ProjectPageRestoreResult
  | ProjectPageShowResult
  | ProjectWorkspaceResult
  | ProviderPoolListResult
  | PrStatusResult
  | PrWatchResult
  | ReachConfirmResult
  | ReachPreviewResult
  | ReachShowResult
  | ReceiptGetResult
  | ReceiptListResult
  | ReferenceResolveResult
  | RemoteNodeInstallConfirmResult
  | RemoteNodeInstallPreviewResult
  | RemoteNodeListResult
  | RemoteNodeRegisterConfirmResult
  | RemoteNodeRegisterPreviewResult
  | RemoteNodeRemoveConfirmResult
  | RemoteNodeRemovePreviewResult
  | RoutineCreateConfirmResult
  | RoutineCreatePreviewResult
  | RoutineDisableConfirmResult
  | RoutineDisablePreviewResult
  | RoutineListResult
  | RoutineMoveConfirmResult
  | RoutineMovePreviewResult
  | RoutinePauseResult
  | RoutineResumeResult
  | RoutineRunConfirmResult
  | RoutineRunPreviewResult
  | RoutineRunsResult
  | RoutineShowResult
  | RoutineTriggerCreateConfirmResult
  | RoutineTriggerCreatePreviewResult
  | RoutineTriggerDisableResult
  | RoutineTriggerListResult
  | RoutineUpdateConfirmResult
  | RoutineUpdatePreviewResult
  | RunLedgerCreateResult
  | RunLedgerListResult
  | RunLedgerTaskDispatchResult
  | RunLedgerTaskListResult
  | RunLedgerTaskSettleResult
  | RunLedgerTaskShowResult
  | RuntimeProbeResult
  | SecretRequestResult
  | SecretSetConfirmResult
  | SecretSetPreviewResult
  | SessionAdoptAlreadyAdopted
  | SessionAdoptConfirmResult
  | SessionAdoptPreviewResult
  | SessionCommandConfirmResult
  | SessionCommandListResult
  | SessionCommandPreviewResult
  | SessionCommandSendResult
  | SessionDetachConfirmResult
  | SessionDetachPreviewResult
  | SessionHistoryReadResult
  | SessionPauseConfirmResult
  | SessionPausePreviewResult
  | SessionResult
  | SessionSpawnCapsConfirmResult
  | SessionSpawnCapsPreviewResult
  | SessionSpawnCapsShowResult
  | SessionSpawnRecordResult
  | SessionToolsShowResult
  | SkillsSyncConfirmResult
  | SkillsSyncPreviewResult
  | SkillsSyncShowResult
  | TeamWorkspaceBootstrapApplyResult
  | TeamWorkspaceBootstrapPreviewResult
  | TerminalResult
  | TurnResult
  | VoiceManagedTurnPreviewResult
  | VoiceOrchestratorContextShowResult
  | VoiceOrchestratorToolCallResult
  | VoicePiRelayPreviewResult
  | VoicePiRelayReconcileResult
  | VoicePiRelayResult
  | WebhooksChangeConfirmResult
  | WebhooksChangePreviewResult
  | WebhooksDeliveriesResult
  | WebhooksListResult;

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

/** The endpoint of a Session, which reaches its Node on loopback alone. */
export const nodeApiLoopbackEndpointSchema = makeEffectRuntimeSchema(
  nodeApiLoopbackEndpointEffectSchema,
);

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
  MAX_NODE_API_OBSERVATION_BATCH_RECORDS,
  MAX_NODE_API_OBSERVATION_SCOPES,
  NODE_API_CONNECTION_DESCRIPTOR_VERSION,
  NODE_API_HTTP_METHOD,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_OPERATION_REGISTRY,
  NODE_API_SCHEMA_VERSION,
  NODE_API_SIGNED_CURSOR_BINDINGS,
  NODE_API_STREAM_OPERATION_IDS,
  nodeApiOperationExposure,
} from "./node-api/index.js";

export const receiptListParametersSchema = makeEffectRuntimeSchema(
  receiptListParametersEffectSchema,
);
export type ReceiptListParameters = InferRuntimeSchema<
  typeof receiptListParametersSchema
>;
