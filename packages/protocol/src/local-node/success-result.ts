import type {
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
  AgentsDetectResult,
  AgentsListResult,
  AgentsShowResult,
} from "../agents/index.js";
import type {
  ApprovalListResult,
  ApprovalRespondResult,
  ApprovalShowResult,
} from "../approval/index.js";
import type {
  BoardMessagePostResult,
  BoardMessageReplyResult,
  BoardPathReadResult,
  BoardTaskAssignResult,
  BoardTaskCancelResult,
  BoardTaskClaimResult,
  BoardTaskCompleteResult,
  BoardTaskCreateResult,
  BoardTaskFailResult,
  BoardTaskListResult,
  BoardTaskNeedsReplaceResult,
  BoardTaskPlanResult,
  BoardTaskPromoteResult,
  BoardTaskReleaseResult,
  BoardTaskRenewResult,
  BoardTaskReopenResult,
  BoardTaskShowResult,
  BoardThreadShowResult,
} from "../board/index.js";
import type { BrowserResult } from "../browser/index.js";
import type {
  ReceiptGetResult,
  ReceiptListResult,
} from "../command-receipt/index.js";
import type {
  ConnectionCapacitySetResult,
  ConnectionCreateResult,
  ConnectionDetectResult,
  ConnectionExecutorsListResult,
  ConnectionExecutorsShowResult,
  ConnectionGatewayCreateResult,
  ConnectionGrantListResult,
  ConnectionGrantSetConfirmResult,
  ConnectionGrantSetPreviewResult,
  ConnectionListResult,
  ConnectionLoginStartResult,
  ConnectionModelsListResult,
  ConnectionPoolListResult,
  ConnectionPoolSetConfirmResult,
  ConnectionPoolSetPreviewResult,
  ConnectionShowResult,
  ConnectionStateSetResult,
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewResult,
  ConnectionUpkeepConfirmResult,
  ConnectionUpkeepPreviewResult,
  ConnectionUpkeepRefreshResult,
  ConnectionUsageShowResult,
} from "../connection/index.js";
import type {
  ContainerCreateConfirmResult,
  ContainerCreatePreviewResult,
  ContainerIndexListResult,
  ContainerListResult,
  ContainerRenameConfirmResult,
  ContainerRenamePreviewResult,
  ContainerShowResult,
} from "../container/index.js";
import type {
  DiscoverySessionsListResult,
  SessionAdoptAlreadyAdopted,
  SessionAdoptConfirmResult,
  SessionAdoptPreviewResult,
  SessionDetachConfirmResult,
  SessionDetachPreviewResult,
  SessionHistoryReadResult,
} from "../discovery/index.js";
import type { EventsReadResult } from "../event/index.js";
import type {
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
  ExecutionResult,
  ExecutionWorktreeSuccessResult,
} from "../execution/index.js";
import type {
  ConnectionGithubCreateResult,
  ConnectionGithubRevokeResult,
  ConnectionGithubShowResult,
  PrLinkResult,
  PrStatusResult,
  PrUnlinkResult,
  PrWatchResult,
} from "../github/index.js";
import type {
  GoalClearResult,
  GoalMarkResult,
  GoalSetResult,
  GoalShowResult,
  GoalTransitionResult,
  GoalUpdateResult,
  SessionPauseConfirmResult,
  SessionPausePreviewResult,
} from "../goal/index.js";
import type {
  HarnessInstallConfirmResult,
  HarnessInstallPreviewResult,
  HarnessUpdateConfirmResult,
  HarnessUpdatePreviewResult,
} from "../harness/install/index.js";
import type { InstalledHarnessListResult } from "../harness/installed/index.js";
import type {
  HoldListResult,
  HoldPlaceConfirmResult,
  HoldPlacePreviewResult,
  HoldReleaseConfirmResult,
  HoldReleasePreviewResult,
} from "../hold/index.js";
import type {
  InboxListResult,
  InboxPostResult,
  InboxRespondResult,
  InboxSettleResult,
  InboxShowResult,
  InboxSnoozeResult,
} from "../inbox/index.js";
import type { IntegrationAuthorizationResult } from "../integration-authorization/index.js";
import type {
  InteractionCancelResult,
  InteractionCreateResult,
  InteractionListResult,
  InteractionRespondResult,
  InteractionShowResult,
} from "../interaction/index.js";
import type { InvocationContextResult } from "../invocation-context/index.js";
import type { MigrationPlanCheckResult } from "../migration/index.js";
import type {
  NodeUpdateApplyConfirmResult,
  NodeUpdateApplyPreviewResult,
  NodeUpdateCheckResult,
  NodeUpdatePauseResult,
  NodeUpdatePolicyGetResult,
  NodeUpdatePolicySetResult,
  NodeUpdateResumeResult,
  NodeUpdateRollbackConfirmResult,
  NodeUpdateRollbackPreviewResult,
  NodeUpdateShowResult,
  NodeUpdateStatusResult,
} from "../node-update/index.js";
import type { OrchestrationResult } from "../orchestration/index.js";
import type {
  PairingConfirmResult,
  PairingPreviewResult,
  PairingRedeemResult,
  PairingShowResult,
} from "../pairing/index.js";
import type {
  PortLeaseAcquireResult,
  PortLeaseListResult,
  PortLeaseReleaseResult,
  PortLeaseRenewResult,
} from "../port-lease/index.js";
import type {
  PresentationCatalogResult,
  PresentationDirectoryResult,
  PresentationProjectListResult,
  PresentationSessionListResult,
} from "../presentation/index.js";
import type {
  PrincipalConfirmResult,
  PrincipalPreviewResult,
  PrincipalShowResult,
} from "../principal/index.js";
import type {
  ProjectPageArchiveResult,
  ProjectPageCreateResult,
  ProjectPageHistoryResult,
  ProjectPageListResult,
  ProjectPagePatchResult,
  ProjectPageRestoreResult,
  ProjectPageShowResult,
} from "../project-page/index.js";
import type { ProjectWorkspaceResult } from "../project-workspace/index.js";
import type { ProviderPoolListResult } from "../provider/index.js";
import type {
  ReachConfirmResult,
  ReachPreviewResult,
  ReachShowResult,
} from "../reach/index.js";
import type { ReferenceResolveResult } from "../reference/index.js";
import type {
  RemoteNodeInstallConfirmResult,
  RemoteNodeInstallPreviewResult,
  RemoteNodeListResult,
  RemoteNodeRegisterConfirmResult,
  RemoteNodeRegisterPreviewResult,
  RemoteNodeRemoveConfirmResult,
  RemoteNodeRemovePreviewResult,
} from "../remote-node/index.js";
import type {
  RoutineCreateConfirmResult,
  RoutineCreatePreviewResult,
  RoutineDisableConfirmResult,
  RoutineDisablePreviewResult,
  RoutineListResult,
  RoutineMoveConfirmResult,
  RoutineMovePreviewResult,
  RoutinePauseResult,
  RoutineResumeResult,
  RoutineRunConfirmResult,
  RoutineRunPreviewResult,
  RoutineRunsResult,
  RoutineShowResult,
  RoutineTriggerCreateConfirmResult,
  RoutineTriggerCreatePreviewResult,
  RoutineTriggerDisableResult,
  RoutineTriggerListResult,
  RoutineUpdateConfirmResult,
  RoutineUpdatePreviewResult,
} from "../routine/index.js";
import type {
  RunLedgerCreateResult,
  RunLedgerListResult,
  RunLedgerTaskDispatchResult,
  RunLedgerTaskListResult,
  RunLedgerTaskSettleResult,
  RunLedgerTaskShowResult,
} from "../run-ledger/index.js";
import type { RuntimeProbeResult } from "../runtime/index.js";
import type {
  SecretHttpResult,
  SecretReferenceResult,
  SecretRequestResult,
  SecretSetConfirmResult,
  SecretSetPreviewResult,
} from "../secret/index.js";
import type {
  AgentPermissionConfirmResult,
  AgentPermissionPreviewResult,
  SessionResult,
  SessionSpawnCapsConfirmResult,
  SessionSpawnCapsPreviewResult,
  SessionSpawnCapsShowResult,
  SessionSpawnRecordResult,
} from "../session/index.js";
import type {
  SessionCommandConfirmResult,
  SessionCommandListResult,
  SessionCommandPreviewResult,
  SessionCommandSendResult,
} from "../session-command/index.js";
import type {
  ProjectGuardConfirmResult,
  ProjectGuardPreviewResult,
  ProjectGuardShowResult,
} from "../session-guard/index.js";
import type { SessionToolsShowResult } from "../session-tool/index.js";
import type {
  SkillsSyncConfirmResult,
  SkillsSyncPreviewResult,
  SkillsSyncShowResult,
} from "../skills-sync/index.js";
import type { SourceControlStatusResult } from "../source-control/index.js";
import type {
  TeamWorkspaceBootstrapApplyResult,
  TeamWorkspaceBootstrapPreviewResult,
} from "../team-workspace/index.js";
import type { TerminalResult } from "../terminal/index.js";
import type { TurnResult } from "../turn/index.js";
import type {
  VoiceManagedTurnPreviewResult,
  VoiceOrchestratorContextShowResult,
  VoiceOrchestratorToolCallResult,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "../voice/index.js";
import type {
  WebhooksChangeConfirmResult,
  WebhooksChangePreviewResult,
  WebhooksDeliveriesResult,
  WebhooksListResult,
} from "../webhooks/index.js";

/**
 * The success results of the operations each protocol scope owns. The
 * Local Node success union adds the results its own contract defines.
 */
export type LocalNodeScopeResult =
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
  | InboxPostResult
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
  | MigrationPlanCheckResult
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
  | PrUnlinkResult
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
  | SecretHttpResult
  | SecretReferenceResult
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
  | SourceControlStatusResult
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
