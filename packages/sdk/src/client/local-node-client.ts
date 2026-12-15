import type {
  ExecutionCatalogGetParameters,
  ExecutionCatalogGetResult,
  InstalledHarnessListParameters,
  InstalledHarnessListResult,
  IntegrationApplyAntigravityParameters,
  IntegrationApplyAntigravityResult,
  IntegrationApplyClaudeCodeParameters,
  IntegrationApplyClaudeCodeResult,
  IntegrationApplyCodexParameters,
  IntegrationApplyCodexResult,
  IntegrationApplyGrokCliParameters,
  IntegrationApplyGrokCliResult,
  IntegrationApplyMaiaAgentParameters,
  IntegrationApplyMaiaAgentResult,
  IntegrationApplyPiParameters,
  IntegrationApplyPiResult,
  IntegrationApplyPiRpcParameters,
  IntegrationApplyPiRpcResult,
  IntegrationPlanAntigravityParameters,
  IntegrationPlanAntigravityResult,
  IntegrationPlanClaudeCodeParameters,
  IntegrationPlanClaudeCodeResult,
  IntegrationPlanCodexParameters,
  IntegrationPlanCodexResult,
  IntegrationPlanGrokCliParameters,
  IntegrationPlanGrokCliResult,
  IntegrationPlanMaiaAgentParameters,
  IntegrationPlanMaiaAgentResult,
  IntegrationPlanPiParameters,
  IntegrationPlanPiResult,
  IntegrationPlanPiRpcParameters,
  IntegrationPlanPiRpcResult,
  IntegrationRemoveAntigravityParameters,
  IntegrationRemoveAntigravityResult,
  IntegrationRemoveClaudeCodeParameters,
  IntegrationRemoveClaudeCodeResult,
  IntegrationRemoveCodexParameters,
  IntegrationRemoveCodexResult,
  IntegrationRemoveGrokCliParameters,
  IntegrationRemoveGrokCliResult,
  IntegrationRemoveMaiaAgentParameters,
  IntegrationRemoveMaiaAgentResult,
  IntegrationRemovePiParameters,
  IntegrationRemovePiResult,
  IntegrationRemovePiRpcParameters,
  IntegrationRemovePiRpcResult,
  IntegrationStatusAntigravityParameters,
  IntegrationStatusAntigravityResult,
  IntegrationStatusClaudeCodeParameters,
  IntegrationStatusClaudeCodeResult,
  IntegrationStatusCodexParameters,
  IntegrationStatusCodexResult,
  IntegrationStatusGrokCliParameters,
  IntegrationStatusGrokCliResult,
  IntegrationStatusMaiaAgentParameters,
  IntegrationStatusMaiaAgentResult,
  IntegrationStatusPiParameters,
  IntegrationStatusPiResult,
  IntegrationStatusPiRpcParameters,
  IntegrationStatusPiRpcResult,
  InvocationContextShowParameters,
  InvocationContextShowResult,
  LiveTerminalCloseParameters,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeParameters,
  LiveTerminalResizeResult,
  LiveTerminalSignalParameters,
  LiveTerminalSignalResult,
  LiveTerminalWriteParameters,
  LiveTerminalWriteResult,
  LocalNodeShutdownResult,
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
  OrchestrationDispatchSettleTerminalParameters,
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationDispatchShowParameters,
  OrchestrationDispatchShowResult,
  OrchestrationInboxAckParameters,
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckParameters,
  OrchestrationInboxCheckResult,
  OrchestrationQuestionCancelParameters,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenParameters,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyParameters,
  OrchestrationQuestionReplyResult,
  OrchestrationRunCreateParameters,
  OrchestrationRunCreateResult,
  OrchestrationRunListParameters,
  OrchestrationRunListResult,
  OrchestrationRunShowParameters,
  OrchestrationRunShowResult,
  OrchestrationTaskListParameters,
  OrchestrationTaskListResult,
  OrchestrationTaskShowParameters,
  OrchestrationTaskShowResult,
  ReceiptGetParameters,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
  RuntimeProbeParameters,
  RuntimeProbeResult,
  SessionArchiveParameters,
  SessionArchiveResult,
  SessionCreateParameters,
  SessionCreateResult,
  SessionDiffParameters,
  SessionDiffResult,
  SessionEventsListParameters,
  SessionEventsListResult,
  SessionListParameters,
  SessionListResult,
  SessionObserveParameters,
  SessionObserveResult,
  SessionResumeResult,
  SessionShowParameters,
  SessionShowResult,
  SessionStartParameters,
  SessionStartResult,
  SessionStopParameters,
  SessionStopResult,
  SessionUsageLimitSetParameters,
  SessionUsageLimitSetResult,
  SessionWaitParameters,
  SessionWaitResult,
  TerminalCreateParameters,
  TerminalCreateResult,
  TerminalEventsListParameters,
  TerminalEventsListResult,
  TerminalListParameters,
  TerminalListResult,
  TerminalReadParameters,
  TerminalReadResult,
  TerminalScreenParameters,
  TerminalScreenResult,
  TerminalShowParameters,
  TerminalShowResult,
  TerminalWaitParameters,
  TerminalWaitResult,
  TurnAttachmentPolicyParameters,
  TurnAttachmentPolicyResult,
  TurnAttachmentReadParameters,
  TurnAttachmentReadResult,
  TurnCancelParameters,
  TurnCancelResult,
  TurnInterruptParameters,
  TurnInterruptResult,
  TurnQueueEditParameters,
  TurnQueueEditResult,
  TurnQueueListParameters,
  TurnQueueListResult,
  TurnQueuePromoteParameters,
  TurnQueuePromoteResult,
  TurnSendParameters,
  TurnSendResult,
  TurnShowParameters,
  TurnShowResult,
  TurnWaitParameters,
  TurnWaitResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowParameters,
  WorkspaceExecutionShowResult,
} from "@maiaos/protocol";
import type {
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
  ExecutionPlacementCreateParameters,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowParameters,
  ExecutionPlacementShowResult,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowParameters,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanParameters,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusParameters,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";

import type { AgentPermissionClient } from "../agent-permission/index.js";
import type { AgentsClient } from "../agents/index.js";
import type { ApprovalClient } from "../approval/index.js";
import type { BoardClient } from "../board/index.js";
import type { LocalNodeCallClient } from "../call/index.js";
import type { ConnectionClient } from "../connection/index.js";
import type { ContainerClient } from "../container/index.js";
import type { DiscoveryClient } from "../discovery/index.js";
import type { ExecutionRelocationClient } from "../execution/index.js";
import type { GithubClient } from "../github/index.js";
import type { GoalClient } from "../goal/index.js";
import type { HoldClient } from "../hold/index.js";
import type { InboxClient } from "../inbox/index.js";
import type { InteractionClient } from "../interaction/index.js";
import type { McpServersClient } from "../mcp-servers/index.js";
import type { NodeSnapshotClient } from "../node-snapshot/index.js";
import type { NodeUpdateClient } from "../node-update/index.js";
import type { PairingClient } from "../pairing/index.js";
import type { PortLeaseClient } from "../port-lease/index.js";
import type { PresentationClient } from "../presentation/index.js";
import type { PrincipalClient } from "../principal/index.js";
import type { ProjectGuardClient } from "../project-guard/index.js";
import type { ProjectKnowledgeClient } from "../project-knowledge/index.js";
import type { ProjectLinksClient } from "../project-links/index.js";
import type { ProjectPageClient } from "../project-page/index.js";
import type { ProjectWorkspaceClient } from "../project-workspace/index.js";
import type { ProviderPoolClient } from "../provider-pool/index.js";
import type { ReachClient } from "../reach/index.js";
import type { RemoteNodeClient } from "../remote-node/index.js";
import { toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequestOptions,
  MaiaTransport,
} from "../request/index.js";
import type { RoutineClient } from "../routine/index.js";
import type { RunLedgerClient } from "../run-ledger/index.js";
import type { SecretClient } from "../secret/index.js";
import type {
  SessionBackgroundClient,
  SessionBranchingClient,
  SessionGitClient,
  SessionMailboxClient,
  SessionMarksClient,
  SessionNavigationClient,
  TurnSteerClient,
} from "../session/index.js";
import type { SessionResumeRequest } from "../session-supervision/index.js";
import type { SkillsSyncClient } from "../skills-sync/index.js";
import type { TeamWorkspaceClient } from "../team-workspace/index.js";
import type { TriggerClient } from "../trigger/index.js";
import type {
  VoiceManagedTurnClient,
  VoicePiRelayClient,
} from "../voice/index.js";
import type { WebhooksClient } from "../webhooks/index.js";

import { createLocalNodeEffectClient } from "./effect.js";

export type LocalNodeClient = ExecutionRelocationClient &
  ProjectWorkspaceClient &
  ProviderPoolClient &
  AgentPermissionClient &
  AgentsClient &
  WebhooksClient &
  McpServersClient &
  ProjectLinksClient &
  PairingClient &
  PrincipalClient &
  GithubClient &
  BoardClient &
  GoalClient &
  TriggerClient &
  ReachClient &
  NodeSnapshotClient &
  NodeUpdateClient &
  SkillsSyncClient &
  SecretClient &
  PresentationClient &
  ConnectionClient &
  ContainerClient &
  HoldClient &
  InboxClient &
  DiscoveryClient &
  InteractionClient &
  ApprovalClient &
  PortLeaseClient &
  RemoteNodeClient &
  RoutineClient &
  RunLedgerClient &
  ProjectGuardClient &
  ProjectKnowledgeClient &
  ProjectPageClient &
  SessionBackgroundClient &
  SessionBranchingClient &
  SessionGitClient &
  SessionMailboxClient &
  SessionMarksClient &
  SessionNavigationClient &
  TeamWorkspaceClient &
  TurnSteerClient &
  VoicePiRelayClient &
  VoiceManagedTurnClient &
  LocalNodeCallClient & {
    readonly acknowledgeOrchestrationDelivery: (
      parameters: OrchestrationInboxAckParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationInboxAckResult>;
    readonly acquireTerminalController: (
      parameters: LiveTerminalControllerAcquireParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerAcquireResult>;
    readonly applyAntigravityIntegration: (
      parameters: IntegrationApplyAntigravityParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyAntigravityResult>;
    readonly applyClaudeCodeIntegration: (
      parameters: IntegrationApplyClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyClaudeCodeResult>;
    readonly applyCodexIntegration: (
      parameters: IntegrationApplyCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyCodexResult>;
    readonly applyGrokCliIntegration: (
      parameters: IntegrationApplyGrokCliParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyGrokCliResult>;
    readonly applyMaiaAgentIntegration: (
      parameters: IntegrationApplyMaiaAgentParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyMaiaAgentResult>;
    readonly applyPiIntegration: (
      parameters: IntegrationApplyPiParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyPiResult>;
    readonly applyPiRpcIntegration: (
      parameters: IntegrationApplyPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyPiRpcResult>;
    /** Stops a coding Session, keeps its work on its branch and schedules its worktree removal. */
    readonly archiveSession: (
      parameters: SessionArchiveParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionArchiveResult>;
    readonly cancelOrchestrationQuestion: (
      parameters: OrchestrationQuestionCancelParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionCancelResult>;
    /** Withdraws one queued turn before it dispatches. */
    readonly cancelTurn: (
      parameters: TurnCancelParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnCancelResult>;
    readonly checkOrchestrationInbox: (
      parameters: OrchestrationInboxCheckParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationInboxCheckResult>;
    readonly closeTerminal: (
      parameters: LiveTerminalCloseParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalCloseResult>;
    readonly configureWorkspaceExecution: (
      parameters: WorkspaceExecutionConfigureParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceExecutionConfigureResult>;
    readonly createExecutionCheckpoint: (
      parameters: ExecutionWorktreeCheckpointCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCheckpointCreateResult>;
    readonly createExecutionPlacement: (
      parameters: ExecutionPlacementCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionPlacementCreateResult>;
    readonly createExecutionWorktree: (
      parameters: ExecutionWorktreeCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCreateResult>;
    readonly createMonitorBootstrap: (
      options: LocalNodeRequestOptions,
    ) => Promise<MonitorBootstrapCreateResult>;
    readonly createOrchestrationRun: (
      parameters: OrchestrationRunCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunCreateResult>;
    readonly createSession: (
      parameters: SessionCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionCreateResult>;
    readonly createTerminal: (
      parameters: TerminalCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalCreateResult>;
    /** What a coding Session changed against its base revision. */
    readonly diffSession: (
      parameters: SessionDiffParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionDiffResult>;
    /** Replaces the text of one turn that still waits in the queue. */
    readonly editQueuedTurn: (
      parameters: TurnQueueEditParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnQueueEditResult>;
    readonly getReceipt: (
      parameters: ReceiptGetParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ReceiptGetResult>;
    readonly importExecutionWorktree: (
      parameters: ExecutionWorktreeImportParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeImportResult>;
    readonly interruptTurn: (
      parameters: TurnInterruptParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnInterruptResult>;
    readonly listInstalledHarnesses: (
      parameters: InstalledHarnessListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<InstalledHarnessListResult>;
    readonly listOrchestrationRuns: (
      parameters: OrchestrationRunListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunListResult>;
    readonly listOrchestrationTasks: (
      parameters: OrchestrationTaskListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationTaskListResult>;
    readonly listReceipts: (
      parameters: ReceiptListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ReceiptListResult>;
    readonly listSessionEvents: (
      parameters: SessionEventsListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionEventsListResult>;
    readonly listSessions: (
      parameters: SessionListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionListResult>;
    readonly listTerminalEvents: (
      parameters: TerminalEventsListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalEventsListResult>;
    readonly listTerminals: (
      parameters: TerminalListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalListResult>;
    /** The running turn and the turns waiting behind it, in send order. */
    readonly listTurnQueue: (
      parameters: TurnQueueListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnQueueListResult>;
    readonly observeSessions: (
      parameters: SessionObserveParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionObserveResult>;
    readonly openOrchestrationQuestion: (
      parameters: OrchestrationQuestionOpenParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionOpenResult>;
    readonly planAntigravityIntegration: (
      parameters: IntegrationPlanAntigravityParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanAntigravityResult>;
    readonly planClaudeCodeIntegration: (
      parameters: IntegrationPlanClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanClaudeCodeResult>;
    readonly planCodexIntegration: (
      parameters: IntegrationPlanCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanCodexResult>;
    readonly planExecutionWorktreeRemove: (
      parameters: ExecutionWorktreeRemovePlanParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeRemovePlanResult>;
    readonly planGrokCliIntegration: (
      parameters: IntegrationPlanGrokCliParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanGrokCliResult>;
    readonly planMaiaAgentIntegration: (
      parameters: IntegrationPlanMaiaAgentParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanMaiaAgentResult>;
    readonly planPiIntegration: (
      parameters: IntegrationPlanPiParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanPiResult>;
    readonly planPiRpcIntegration: (
      parameters: IntegrationPlanPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanPiRpcResult>;
    readonly probeRuntime: (
      parameters: RuntimeProbeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<RuntimeProbeResult>;
    /** Delivers one queued turn now, as a send with `delivery: "now"` does. */
    readonly promoteQueuedTurn: (
      parameters: TurnQueuePromoteParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnQueuePromoteResult>;
    readonly readExecutionCatalog: (
      parameters: ExecutionCatalogGetParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionCatalogGetResult>;
    readonly readExecutionFile: (
      parameters: ExecutionFileReadParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionFileReadResult>;
    readonly readTerminal: (
      parameters: TerminalReadParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalReadResult>;
    readonly readTerminalScreen: (
      parameters: TerminalScreenParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalScreenResult>;
    /** One file a turn of the Session carried, by the digest of its bytes: its record and its bytes as base64. */
    readonly readTurnAttachment: (
      parameters: TurnAttachmentReadParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnAttachmentReadResult>;
    readonly reconcileExecutionWorktree: (
      parameters: ExecutionWorktreeReconcileParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeReconcileResult>;
    readonly releaseTerminalController: (
      parameters: LiveTerminalControllerReleaseParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerReleaseResult>;
    readonly removeAntigravityIntegration: (
      parameters: IntegrationRemoveAntigravityParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveAntigravityResult>;
    readonly removeClaudeCodeIntegration: (
      parameters: IntegrationRemoveClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveClaudeCodeResult>;
    readonly removeCodexIntegration: (
      parameters: IntegrationRemoveCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveCodexResult>;
    readonly removeExecutionWorktree: (
      parameters: ExecutionWorktreeRemoveApplyParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeRemoveApplyResult>;
    readonly removeGrokCliIntegration: (
      parameters: IntegrationRemoveGrokCliParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveGrokCliResult>;
    readonly removeMaiaAgentIntegration: (
      parameters: IntegrationRemoveMaiaAgentParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveMaiaAgentResult>;
    readonly removePiIntegration: (
      parameters: IntegrationRemovePiParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemovePiResult>;
    readonly removePiRpcIntegration: (
      parameters: IntegrationRemovePiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemovePiRpcResult>;
    readonly replyOrchestrationQuestion: (
      parameters: OrchestrationQuestionReplyParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionReplyResult>;
    readonly requestTerminalController: (
      parameters: LiveTerminalControllerRequestParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerRequestResult>;
    readonly resizeTerminal: (
      parameters: LiveTerminalResizeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalResizeResult>;
    /** A resume carries no parent claim here: `resumeSupervised` alone makes one, after its wait for reconciliation (D-236). */
    readonly resumeSession: (
      parameters: SessionResumeRequest,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionResumeResult>;
    readonly runExecutionCommand: (
      parameters: ExecutionCommandRunParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionCommandRunResult>;
    readonly sendTurn: (
      parameters: TurnSendParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnSendResult>;
    readonly setSessionUsageLimit: (
      parameters: SessionUsageLimitSetParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionUsageLimitSetResult>;
    readonly settleOrchestrationDispatchTerminal: (
      parameters: OrchestrationDispatchSettleTerminalParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationDispatchSettleTerminalResult>;
    readonly showCurrentContext: (
      parameters: InvocationContextShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<InvocationContextShowResult>;
    readonly showExecutionCheckpoint: (
      parameters: ExecutionWorktreeCheckpointShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCheckpointShowResult>;
    readonly showExecutionPlacement: (
      parameters: ExecutionPlacementShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionPlacementShowResult>;
    readonly showExecutionWorktreeStatus: (
      parameters: ExecutionWorktreeStatusParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeStatusResult>;
    readonly showOrchestrationDispatch: (
      parameters: OrchestrationDispatchShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationDispatchShowResult>;
    readonly showOrchestrationRun: (
      parameters: OrchestrationRunShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunShowResult>;
    readonly showOrchestrationTask: (
      parameters: OrchestrationTaskShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationTaskShowResult>;
    readonly showSession: (
      parameters: SessionShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionShowResult>;
    readonly showTerminal: (
      parameters: TerminalShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalShowResult>;
    readonly showTerminalControllerRequest: (
      parameters: LiveTerminalControllerRequestShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerRequestShowResult>;
    readonly showTurn: (
      parameters: TurnShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnShowResult>;
    /** The size and type limits to check a file against before sending it. */
    readonly showTurnAttachmentPolicy: (
      parameters: TurnAttachmentPolicyParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnAttachmentPolicyResult>;
    readonly showWorkspaceExecution: (
      parameters: WorkspaceExecutionShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceExecutionShowResult>;
    readonly shutdown: (
      options: LocalNodeRequestOptions,
    ) => Promise<LocalNodeShutdownResult>;
    readonly signalTerminal: (
      parameters: LiveTerminalSignalParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalSignalResult>;
    readonly startSession: (
      parameters: SessionStartParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionStartResult>;
    readonly status: (
      options: LocalNodeRequestOptions & {
        readonly hostHealth?: "pressure" | true;
      },
    ) => Promise<LocalNodeStatusResult>;
    readonly statusAntigravityIntegration: (
      parameters: IntegrationStatusAntigravityParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusAntigravityResult>;
    readonly statusClaudeCodeIntegration: (
      parameters: IntegrationStatusClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusClaudeCodeResult>;
    readonly statusCodexIntegration: (
      parameters: IntegrationStatusCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusCodexResult>;
    readonly statusGrokCliIntegration: (
      parameters: IntegrationStatusGrokCliParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusGrokCliResult>;
    readonly statusMaiaAgentIntegration: (
      parameters: IntegrationStatusMaiaAgentParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusMaiaAgentResult>;
    readonly statusPiIntegration: (
      parameters: IntegrationStatusPiParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusPiResult>;
    readonly statusPiRpcIntegration: (
      parameters: IntegrationStatusPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusPiRpcResult>;
    readonly stopSession: (
      parameters: SessionStopParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionStopResult>;
    readonly waitSession: (
      parameters: SessionWaitParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionWaitResult>;
    readonly waitTerminal: (
      parameters: TerminalWaitParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalWaitResult>;
    readonly waitTurns: (
      parameters: TurnWaitParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnWaitResult>;
    readonly writeTerminalInput: (
      parameters: LiveTerminalWriteParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalWriteResult>;
  };

/** The Promise facade: each method runs the Effect client's operation once. */
export const createLocalNodeClient = (
  transport: MaiaTransport,
): LocalNodeClient =>
  toPromiseClient<LocalNodeClient>(createLocalNodeEffectClient(transport));
