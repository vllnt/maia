import type {
  AgentPermissionConfirmParameters,
  AgentPermissionConfirmResult,
  AgentPermissionPreviewParameters,
  AgentPermissionPreviewResult,
  ExecutionCatalogGetResult,
  ExecutionCommandRunResult,
  ExecutionFileReadResult,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowResult,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowResult,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
  InvocationContextShowResult,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalResizeResult,
  LiveTerminalSignalResult,
  LiveTerminalWriteResult,
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationDispatchShowResult,
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckResult,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyResult,
  OrchestrationRunCreateResult,
  OrchestrationRunListResult,
  OrchestrationRunShowResult,
  OrchestrationTaskListResult,
  OrchestrationTaskShowResult,
  ProjectContextListResult,
  ProjectContextRecordResult,
  ProjectContextShowResult,
  ProjectListResult,
  ProjectRegisterResult,
  ProjectShowResult,
  ProviderPoolListResult,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
  SessionCreateResult,
  SessionEventsListResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionListResult,
  SessionMessageSendResult,
  SessionObserveResult,
  SessionResumeResult,
  SessionShowResult,
  SessionStartResult,
  SessionStopResult,
  TerminalCreateResult,
  TerminalEventsListResult,
  TerminalListResult,
  TerminalReadResult,
  TerminalShowResult,
  TurnInterruptResult,
  TurnSendResult,
  TurnShowResult,
  TurnWaitResult,
  WorkspaceContextShowResult,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
  WorkspaceListResult,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectResult,
  WorkspaceShowResult,
} from "@maiaos/sdk";

import type { ConnectionCliDependencies } from "../connection/client.js";
import type { VendorLogin } from "../connection/commands.js";
import type { ContainerCliDependencies } from "../container/client.js";
import type { HoldCliDependencies } from "../hold/client.js";
import type { IntegrationCliDependencies } from "../integration/client.js";
import type { InteractionCliDependencies } from "../interaction/client.js";
import type { AgentProviderAccess } from "../login/agent-provider.js";
import type { McpCliDependencies } from "../mcp/index.js";
import type { makeOrchestrationClient } from "../orchestration/client.js";
import type { PortLeaseCliDependencies } from "../port-lease/client.js";
import type { PresentationCliDependencies } from "../presentation/index.js";
import type {
  AttachRepositoryInput,
  AttachWorkspaceMembershipInput,
  CliNodeResult,
  ConfigureWorkspaceExecutionInput,
  CreateExecutionCheckpointInput,
  CreateExecutionPlacementInput,
  CreateExecutionWorktreeInput,
  ImportExecutionWorktreeInput,
  ReadExecutionFileInput,
  ReconcileExecutionWorktreeInput,
  RecordProjectContextInput,
  RegisterProjectInput,
  RemoveExecutionWorktreeInput,
  RunExecutionCommandInput,
  SelectWorkspaceInput,
} from "../project-workspace/client.js";
import type { ProjectMetadataCliDependencies } from "../project-workspace/metadata-client.js";
import type {
  CreateSessionInput,
  makeSessionClient,
  StartSessionInput,
} from "../session/client.js";
import type {
  ApplyExecutionRelocationInput,
  PlanExecutionRelocationInput,
  ReconcileExecutionRelocationInput,
} from "../session/relocate-client.js";
import type {
  CreateTerminalInput,
  makeTerminalClient,
} from "../terminal/client.js";
import type {
  InterruptTurnInput,
  SendTurnInput,
  WaitTurnsInput,
} from "../turn/client.js";

import type { CliIo } from "./output.js";

type OrchestrationClient = ReturnType<typeof makeOrchestrationClient>;
type SessionClient = ReturnType<typeof makeSessionClient>;
type TerminalClient = ReturnType<typeof makeTerminalClient>;

export type CliDependencies = Partial<
  ConnectionCliDependencies &
    ContainerCliDependencies &
    HoldCliDependencies &
    IntegrationCliDependencies &
    PresentationCliDependencies &
    McpCliDependencies &
    InteractionCliDependencies &
    PortLeaseCliDependencies &
    ProjectMetadataCliDependencies
> & {
  readonly acknowledgeAttachedSessionDelivery?: (
    input: Parameters<SessionClient["acknowledgeAttachedSessionDelivery"]>[0],
  ) => Promise<CliNodeResult<SessionInboxAckResult>>;
  readonly acknowledgeRunDelivery: (
    input: Parameters<OrchestrationClient["acknowledgeRunDelivery"]>[0],
  ) => Promise<CliNodeResult<OrchestrationInboxAckResult>>;
  readonly acquireTerminalController: (
    input: Parameters<TerminalClient["acquireTerminalController"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalControllerAcquireResult>>;
  /** The Maia agent's model-provider sign-in; defaults to `@maiaos/agent`. */
  readonly agentProviders?: AgentProviderAccess;
  readonly applyExecutionRelocation?: (
    input: ApplyExecutionRelocationInput,
  ) => Promise<CliNodeResult<ExecutionRelocationApplyResult>>;
  readonly attachWorkspaceMembership?: (
    input: AttachWorkspaceMembershipInput,
  ) => Promise<CliNodeResult<WorkspaceMembershipAttachResult>>;
  readonly attachWorkspaceRepository: (
    input: AttachRepositoryInput,
  ) => Promise<CliNodeResult<WorkspaceRepositoryAttachResult>>;
  readonly cancelRunQuestion: (
    input: Parameters<OrchestrationClient["cancelRunQuestion"]>[0],
  ) => Promise<CliNodeResult<OrchestrationQuestionCancelResult>>;
  readonly checkAttachedSessionInbox?: (
    input: Parameters<SessionClient["checkAttachedSessionInbox"]>[0],
  ) => Promise<CliNodeResult<SessionInboxCheckResult>>;
  readonly checkRunInbox: (
    input: Parameters<OrchestrationClient["checkRunInbox"]>[0],
  ) => Promise<CliNodeResult<OrchestrationInboxCheckResult>>;
  readonly closeTerminal: (
    input: Parameters<TerminalClient["closeTerminal"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalCloseResult>>;
  readonly configureWorkspaceExecution?: (
    input: ConfigureWorkspaceExecutionInput,
  ) => Promise<CliNodeResult<WorkspaceExecutionConfigureResult>>;
  readonly confirmAgentPermission?: (
    input: AgentPermissionConfirmParameters,
  ) => Promise<CliNodeResult<AgentPermissionConfirmResult>>;
  readonly createExecutionCheckpoint?: (
    input: CreateExecutionCheckpointInput,
  ) => Promise<CliNodeResult<ExecutionWorktreeCheckpointCreateResult>>;
  readonly createExecutionPlacement?: (
    input: CreateExecutionPlacementInput,
  ) => Promise<CliNodeResult<ExecutionPlacementCreateResult>>;
  readonly createExecutionWorktree?: (
    input: CreateExecutionWorktreeInput,
  ) => Promise<CliNodeResult<ExecutionWorktreeCreateResult>>;
  readonly createMonitorBootstrap?: () => Promise<
    CliNodeResult<MonitorBootstrapCreateResult>
  >;
  readonly createRun: (
    input: Parameters<OrchestrationClient["createRun"]>[0],
  ) => Promise<CliNodeResult<OrchestrationRunCreateResult>>;
  readonly createSession: (
    input: CreateSessionInput,
  ) => Promise<CliNodeResult<SessionCreateResult>>;
  readonly createTerminal: (
    input: CreateTerminalInput,
  ) => Promise<CliNodeResult<TerminalCreateResult>>;
  readonly getReceipt: (
    commandId: string,
  ) => Promise<CliNodeResult<ReceiptGetResult>>;
  readonly importExecutionWorktree?: (
    input: ImportExecutionWorktreeInput,
  ) => Promise<CliNodeResult<ExecutionWorktreeImportResult>>;
  readonly interruptTurn: (
    input: InterruptTurnInput,
  ) => Promise<CliNodeResult<TurnInterruptResult>>;
  readonly listProjectContext: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }) => Promise<CliNodeResult<ProjectContextListResult>>;
  readonly listProjects: (input: {
    readonly afterCursor: string;
    readonly limit: number;
  }) => Promise<CliNodeResult<ProjectListResult>>;
  readonly listProviderPools?: () => Promise<
    CliNodeResult<ProviderPoolListResult>
  >;
  readonly listReceipts: (
    parameters: ReceiptListParameters,
  ) => Promise<CliNodeResult<ReceiptListResult>>;
  readonly listRuns: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly workspaceId: string;
  }) => Promise<CliNodeResult<OrchestrationRunListResult>>;
  readonly listSessionEvents: (input: {
    readonly afterSessionCursor: string;
    readonly limit: number;
    readonly sessionId: string;
  }) => Promise<CliNodeResult<SessionEventsListResult>>;
  readonly listSessions: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }) => Promise<CliNodeResult<SessionListResult>>;
  readonly listTasks: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly runId: string;
  }) => Promise<CliNodeResult<OrchestrationTaskListResult>>;
  readonly listTerminalEvents: (input: {
    readonly afterTerminalCursor: string;
    readonly limit: number;
    readonly terminalId: string;
  }) => Promise<CliNodeResult<TerminalEventsListResult>>;
  readonly listTerminals: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly workspaceId: string;
  }) => Promise<CliNodeResult<TerminalListResult>>;
  readonly listWorkspaces: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }) => Promise<CliNodeResult<WorkspaceListResult>>;
  readonly observeSessions?: (input: {
    readonly sessionIds?: readonly string[];
    readonly stallAfterSeconds?: number;
  }) => Promise<CliNodeResult<SessionObserveResult>>;
  readonly openRunQuestion: (
    input: Parameters<OrchestrationClient["openRunQuestion"]>[0],
  ) => Promise<CliNodeResult<OrchestrationQuestionOpenResult>>;
  readonly planExecutionRelocation?: (
    input: PlanExecutionRelocationInput,
  ) => Promise<CliNodeResult<ExecutionRelocationPlanResult>>;
  readonly planExecutionWorktreeRemove?: (
    workspaceId: string,
  ) => Promise<CliNodeResult<ExecutionWorktreeRemovePlanResult>>;
  readonly previewAgentPermission?: (
    input: AgentPermissionPreviewParameters,
  ) => Promise<CliNodeResult<AgentPermissionPreviewResult>>;
  readonly readExecutionCatalog?: () => Promise<
    CliNodeResult<ExecutionCatalogGetResult>
  >;
  readonly readExecutionFile?: (
    input: ReadExecutionFileInput,
  ) => Promise<CliNodeResult<ExecutionFileReadResult>>;
  readonly readStatus: () => Promise<LocalNodeStatusResult>;
  readonly readTerminal: (input: {
    readonly afterChunkCursor: string;
    readonly limit: number;
    readonly terminalId: string;
  }) => Promise<CliNodeResult<TerminalReadResult>>;
  readonly reconcileExecutionRelocation?: (
    input: ReconcileExecutionRelocationInput,
  ) => Promise<CliNodeResult<ExecutionRelocationReconcileResult>>;
  readonly reconcileExecutionWorktree?: (
    input: ReconcileExecutionWorktreeInput,
  ) => Promise<CliNodeResult<ExecutionWorktreeReconcileResult>>;
  readonly recordProjectContext: (
    input: RecordProjectContextInput,
  ) => Promise<CliNodeResult<ProjectContextRecordResult>>;
  readonly registerProject: (
    input: RegisterProjectInput,
  ) => Promise<CliNodeResult<ProjectRegisterResult>>;
  readonly releaseTerminalController: (
    input: Parameters<TerminalClient["releaseTerminalController"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalControllerReleaseResult>>;
  readonly removeExecutionWorktree?: (
    input: RemoveExecutionWorktreeInput,
  ) => Promise<CliNodeResult<ExecutionWorktreeRemoveApplyResult>>;
  readonly replyRunQuestion: (
    input: Parameters<OrchestrationClient["replyRunQuestion"]>[0],
  ) => Promise<CliNodeResult<OrchestrationQuestionReplyResult>>;
  readonly requestTerminalController: (
    input: Parameters<TerminalClient["requestTerminalController"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalControllerRequestResult>>;
  readonly resizeTerminal: (
    input: Parameters<TerminalClient["resizeTerminal"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalResizeResult>>;
  readonly resumeSession?: (
    input: StartSessionInput,
  ) => Promise<CliNodeResult<SessionResumeResult>>;
  readonly runAgent?: (
    arguments_: readonly string[],
    io: CliIo,
  ) => Promise<number>;
  readonly runExecutionCommand?: (
    input: RunExecutionCommandInput,
  ) => Promise<CliNodeResult<ExecutionCommandRunResult>>;
  readonly runVendorLogin?: VendorLogin;
  readonly selectWorkspace?: (
    input: SelectWorkspaceInput,
  ) => Promise<CliNodeResult<WorkspaceSelectResult>>;
  readonly sendAttachedSessionMessage?: (
    input: Parameters<SessionClient["sendAttachedSessionMessage"]>[0],
  ) => Promise<CliNodeResult<SessionMessageSendResult>>;
  readonly sendTurn: (
    input: SendTurnInput,
  ) => Promise<CliNodeResult<TurnSendResult>>;
  readonly settleRunDispatchTerminal: (
    input: Parameters<OrchestrationClient["settleRunDispatchTerminal"]>[0],
  ) => Promise<CliNodeResult<OrchestrationDispatchSettleTerminalResult>>;
  readonly showAttachedCurrentContext?: () => Promise<
    CliNodeResult<InvocationContextShowResult>
  >;
  readonly showCurrentContext: () => Promise<
    CliNodeResult<InvocationContextShowResult>
  >;
  readonly showDispatch: (
    runId: string,
  ) => Promise<CliNodeResult<OrchestrationDispatchShowResult>>;
  readonly showExecutionCheckpoint?: (
    checkpointId: string,
  ) => Promise<CliNodeResult<ExecutionWorktreeCheckpointShowResult>>;
  readonly showExecutionPlacement?: (input: {
    readonly kind: "attempt" | "session";
    readonly ownerId: string;
  }) => Promise<CliNodeResult<ExecutionPlacementShowResult>>;
  readonly showExecutionRelocation?: (
    relocationId: string,
  ) => Promise<CliNodeResult<ExecutionRelocationShowResult>>;
  readonly showExecutionWorktreeStatus?: (
    workspaceId: string,
  ) => Promise<CliNodeResult<ExecutionWorktreeStatusResult>>;
  readonly showProject: (
    projectId: string,
  ) => Promise<CliNodeResult<ProjectShowResult>>;
  readonly showProjectContext: (
    noteId: string,
  ) => Promise<CliNodeResult<ProjectContextShowResult>>;
  readonly showRun: (
    runId: string,
  ) => Promise<CliNodeResult<OrchestrationRunShowResult>>;
  readonly showSession: (
    sessionId: string,
  ) => Promise<CliNodeResult<SessionShowResult>>;
  readonly showTask: (input: {
    readonly runId: string;
    readonly taskId: string;
  }) => Promise<CliNodeResult<OrchestrationTaskShowResult>>;
  readonly showTerminal: (
    terminalId: string,
  ) => Promise<CliNodeResult<TerminalShowResult>>;
  readonly showTerminalControllerRequest: (
    input: Parameters<TerminalClient["showTerminalControllerRequest"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalControllerRequestShowResult>>;
  readonly showTurn: (turnId: string) => Promise<CliNodeResult<TurnShowResult>>;
  readonly showWorkspace: (
    workspaceId: string,
  ) => Promise<CliNodeResult<WorkspaceShowResult>>;
  readonly showWorkspaceContext?: () => Promise<
    CliNodeResult<WorkspaceContextShowResult>
  >;
  readonly showWorkspaceExecution?: (
    workspaceId: string,
  ) => Promise<CliNodeResult<WorkspaceExecutionShowResult>>;
  readonly signalTerminal: (
    input: Parameters<TerminalClient["signalTerminal"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalSignalResult>>;
  readonly startSession: (
    input: StartSessionInput,
  ) => Promise<CliNodeResult<SessionStartResult>>;
  readonly stopSession?: (
    input: StartSessionInput,
  ) => Promise<CliNodeResult<SessionStopResult>>;
  readonly waitTurns?: (
    input: WaitTurnsInput,
  ) => Promise<CliNodeResult<TurnWaitResult>>;
  readonly writeTerminalInput: (
    input: Parameters<TerminalClient["writeTerminalInput"]>[0],
  ) => Promise<CliNodeResult<LiveTerminalWriteResult>>;
};

export type CommandContext = {
  readonly dependencies: CliDependencies;
  readonly io: CliIo;
  readonly json: boolean;
  /** The Node profile that `--profile` selected, if any. */
  readonly profile?: string;
  readonly version: string;
};
