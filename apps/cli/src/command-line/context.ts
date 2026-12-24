import type {
  MaiaAgentProvider,
  MaiaLoginInteraction,
  MaiaProviderAuthType,
} from "@maiaos/agent";
import type {
  AgentPermissionConfirmParameters,
  AgentPermissionConfirmResult,
  AgentPermissionPreviewParameters,
  AgentPermissionPreviewResult,
  Connection,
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
  SessionArchiveResult,
  SessionCreateResult,
  SessionDiffResult,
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
  TurnAttachmentPolicyResult,
  TurnAttachmentReadResult,
  TurnCancelResult,
  TurnInterruptResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnQueuePromoteResult,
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
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Effect from "effect/Effect";

import type { AgentsCliDependencies } from "../agents/index.js";
import type { BoardCliDependencies } from "../board/index.js";
import type { ConnectionCliDependencies } from "../connection/client/index.js";
import type { ContainerCliDependencies } from "../container/index.js";
import type {
  ApplyExecutionRelocationInput,
  PlanExecutionRelocationInput,
  ReconcileExecutionRelocationInput,
} from "../execution/index.js";
import type { GithubCliDependencies } from "../github/index.js";
import type { GoalCliDependencies } from "../goal/index.js";
import type { HoldCliDependencies } from "../hold/index.js";
import type { DiscoveryCliDependencies } from "../import/index.js";
import type { InboxCliDependencies } from "../inbox/index.js";
import type { IntegrationCliDependencies } from "../integration/index.js";
import type { CliNodeCall, CliNodeEffect } from "../local-node/index.js";
import type { StartLocalNode } from "../local-node/launch/index.js";
import type { McpCliDependencies } from "../mcp/index.js";
import type { McpServersCliDependencies } from "../mcp-servers/index.js";
import type { NodeSnapshotCliDependencies } from "../node-snapshot/index.js";
import type { NodeUpdateCliDependencies } from "../node-update/index.js";
import type { makeOrchestrationClient } from "../orchestration/index.js";
import type { PairedNodeCliDependencies } from "../paired-node/index.js";
import type { PairingCliDependencies } from "../pairing/index.js";
import type { PanelCliDependencies } from "../panel/index.js";
import type { PortLeaseCliDependencies } from "../port-lease/index.js";
import type { PresentationCliDependencies } from "../presentation/index.js";
import type { PrincipalCliDependencies } from "../principal/index.js";
import type { ProjectGuardCliDependencies } from "../project-guard/index.js";
import type { ProjectInstructionsCliDependencies } from "../project-instructions/index.js";
import type { ProjectKnowledgeCliDependencies } from "../project-knowledge/index.js";
import type { ProjectLinksCliDependencies } from "../project-links/index.js";
import type { ProjectPageCliDependencies } from "../project-page/index.js";
import type {
  AttachRepositoryInput,
  AttachWorkspaceMembershipInput,
  ConfigureWorkspaceExecutionInput,
  CreateExecutionCheckpointInput,
  CreateExecutionPlacementInput,
  CreateExecutionWorktreeInput,
  ImportExecutionWorktreeInput,
  ProjectLookupCliDependencies,
  ProjectMetadataCliDependencies,
  ReadExecutionFileInput,
  ReconcileExecutionWorktreeInput,
  RecordProjectContextInput,
  RegisterProjectInput,
  RemoveExecutionWorktreeInput,
  RunExecutionCommandInput,
  SelectWorkspaceInput,
} from "../project-workspace/index.js";
import type { ReachCliDependencies } from "../reach/index.js";
import type {
  RemoteNodeCliDependencies,
  SshLayer,
} from "../remote-node/index.js";
import type { RoutineCliDependencies } from "../routine/index.js";
import type { RunLedgerCliDependencies } from "../run-ledger/index.js";
import type { SecretCliDependencies } from "../secret/index.js";
import type { ApprovalCliDependencies } from "../session/approval/index.js";
import type { SessionBackground } from "../session/background/index.js";
import type { SessionBranching } from "../session/fork/index.js";
import type {
  ArchiveSessionInput,
  AttachSessionInput,
  CreateSessionInput,
  DiffSessionInput,
  ListSessionsInput,
  makeSessionClient,
  ResumeSessionInput,
  SessionAttachStream,
  StartSessionInput,
} from "../session/index.js";
import type { InteractionCliDependencies } from "../session/interaction/index.js";
import type { SessionMarks } from "../session/marks/index.js";
import type { SessionNavigation } from "../session/search/index.js";
import type {
  CancelTurnInput,
  EditTurnInput,
  InterruptTurnInput,
  SendTurnInput,
  TurnSteer,
  WaitTurnsInput,
} from "../session/turn/client/index.js";
import type { SkillsSyncCliDependencies } from "../skills-sync/index.js";
import type { BootstrapCliDependencies } from "../team-workspace/index.js";
import type {
  CreateTerminalInput,
  makeTerminalClient,
} from "../terminal/index.js";
import type { TriggerCliDependencies } from "../trigger/index.js";
import type { WebhooksCliDependencies } from "../webhooks/index.js";

import type { CliIo, CliResolution } from "./emit/index.js";
import type { CliArgumentError } from "./input/index.js";

/**
 * The Maia agent's model providers: Pi's catalog and Pi's own sign-in. Maia
 * stores one credential per provider, so a second sign-in replaces the first.
 */
export type AgentProviderAccess = {
  readonly list: () => Effect.Effect<readonly MaiaAgentProvider[], unknown>;
  readonly login: (input: {
    readonly authType: MaiaProviderAuthType;
    readonly interaction: MaiaLoginInteraction;
    readonly providerId: string;
  }) => Effect.Effect<void, unknown>;
};

export type VendorLoginOptions = { readonly deviceCode: boolean };

/** Runs a vendor CLI's own sign-in for one account; resolves to its exit status. */
export type VendorLogin = (
  connection: Connection,
  options: VendorLoginOptions,
) => Effect.Effect<number, unknown>;

type OrchestrationClient = ReturnType<typeof makeOrchestrationClient>;
type SessionClient = ReturnType<typeof makeSessionClient>;
type TerminalClient = ReturnType<typeof makeTerminalClient>;

export type CliDependencies = Partial<
  AgentsCliDependencies &
    ApprovalCliDependencies &
    BoardCliDependencies &
    BootstrapCliDependencies &
    ConnectionCliDependencies &
    ContainerCliDependencies &
    GithubCliDependencies &
    GoalCliDependencies &
    HoldCliDependencies &
    InboxCliDependencies &
    DiscoveryCliDependencies &
    IntegrationCliDependencies &
    PresentationCliDependencies &
    McpCliDependencies &
    NodeSnapshotCliDependencies &
    NodeUpdateCliDependencies &
    InteractionCliDependencies &
    PairedNodeCliDependencies &
    PairingCliDependencies &
    PanelCliDependencies &
    PortLeaseCliDependencies &
    PrincipalCliDependencies &
    ProjectGuardCliDependencies &
    ProjectInstructionsCliDependencies &
    ProjectKnowledgeCliDependencies &
    ProjectPageCliDependencies &
    ProjectLookupCliDependencies &
    ProjectMetadataCliDependencies &
    ReachCliDependencies &
    RemoteNodeCliDependencies &
    RoutineCliDependencies &
    RunLedgerCliDependencies &
    SecretCliDependencies &
    SessionBackground &
    SessionNavigation &
    SessionBranching &
    SessionMarks &
    SkillsSyncCliDependencies &
    TriggerCliDependencies &
    TurnSteer &
    McpServersCliDependencies &
    ProjectLinksCliDependencies &
    WebhooksCliDependencies
> & {
  readonly acknowledgeAttachedSessionDelivery?: (
    input: Parameters<SessionClient["acknowledgeAttachedSessionDelivery"]>[0],
  ) => CliNodeEffect<SessionInboxAckResult>;
  readonly acknowledgeRunDelivery: (
    input: Parameters<OrchestrationClient["acknowledgeRunDelivery"]>[0],
  ) => CliNodeEffect<OrchestrationInboxAckResult>;
  readonly acquireTerminalController: (
    input: Parameters<TerminalClient["acquireTerminalController"]>[0],
  ) => CliNodeEffect<LiveTerminalControllerAcquireResult>;
  /** The Maia agent's model-provider sign-in; defaults to `@maiaos/agent`. */
  readonly agentProviders?: AgentProviderAccess;
  readonly applyExecutionRelocation?: (
    input: ApplyExecutionRelocationInput,
  ) => CliNodeEffect<ExecutionRelocationApplyResult>;
  readonly archiveSession?: (
    input: ArchiveSessionInput,
  ) => CliNodeEffect<SessionArchiveResult>;
  /** One Session's item stream; the command reattaches after its cursor. */
  readonly attachSession?: (
    input: AttachSessionInput,
  ) => CliNodeEffect<SessionAttachStream>;
  readonly attachWorkspaceMembership?: (
    input: AttachWorkspaceMembershipInput,
  ) => CliNodeEffect<WorkspaceMembershipAttachResult>;
  readonly attachWorkspaceRepository: (
    input: AttachRepositoryInput,
  ) => CliNodeEffect<WorkspaceRepositoryAttachResult>;
  readonly awaitSessionRunning?: SessionClient["awaitSessionRunning"];
  /** The typed call of every descriptor-bound operation (`reference.resolve`, `session.rename`). */
  readonly call?: CliNodeCall;
  readonly cancelRunQuestion: (
    input: Parameters<OrchestrationClient["cancelRunQuestion"]>[0],
  ) => CliNodeEffect<OrchestrationQuestionCancelResult>;
  readonly cancelTurn?: (
    input: CancelTurnInput,
  ) => CliNodeEffect<TurnCancelResult>;
  readonly checkAttachedSessionInbox?: (
    input: Parameters<SessionClient["checkAttachedSessionInbox"]>[0],
  ) => CliNodeEffect<SessionInboxCheckResult>;
  readonly checkRunInbox: (
    input: Parameters<OrchestrationClient["checkRunInbox"]>[0],
  ) => CliNodeEffect<OrchestrationInboxCheckResult>;
  readonly closeTerminal: (
    input: Parameters<TerminalClient["closeTerminal"]>[0],
  ) => CliNodeEffect<LiveTerminalCloseResult>;
  readonly configureWorkspaceExecution?: (
    input: ConfigureWorkspaceExecutionInput,
  ) => CliNodeEffect<WorkspaceExecutionConfigureResult>;
  readonly confirmAgentPermission?: (
    input: AgentPermissionConfirmParameters,
  ) => CliNodeEffect<AgentPermissionConfirmResult>;
  readonly createExecutionCheckpoint?: (
    input: CreateExecutionCheckpointInput,
  ) => CliNodeEffect<ExecutionWorktreeCheckpointCreateResult>;
  readonly createExecutionPlacement?: (
    input: CreateExecutionPlacementInput,
  ) => CliNodeEffect<ExecutionPlacementCreateResult>;
  readonly createExecutionWorktree?: (
    input: CreateExecutionWorktreeInput,
  ) => CliNodeEffect<ExecutionWorktreeCreateResult>;
  readonly createMonitorBootstrap?: () => CliNodeEffect<MonitorBootstrapCreateResult>;
  readonly createRun: (
    input: Parameters<OrchestrationClient["createRun"]>[0],
  ) => CliNodeEffect<OrchestrationRunCreateResult>;
  readonly createSession: (
    input: CreateSessionInput,
  ) => CliNodeEffect<SessionCreateResult>;
  readonly createTerminal: (
    input: CreateTerminalInput,
  ) => CliNodeEffect<TerminalCreateResult>;
  readonly diffSession?: (
    input: DiffSessionInput,
  ) => CliNodeEffect<SessionDiffResult>;
  readonly editQueuedTurn?: (
    input: EditTurnInput,
  ) => CliNodeEffect<TurnQueueEditResult>;
  readonly getReceipt: (commandId: string) => CliNodeEffect<ReceiptGetResult>;
  readonly importExecutionWorktree?: (
    input: ImportExecutionWorktreeInput,
  ) => CliNodeEffect<ExecutionWorktreeImportResult>;
  readonly interruptTurn: (
    input: InterruptTurnInput,
  ) => CliNodeEffect<TurnInterruptResult>;
  readonly listProjectContext: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }) => CliNodeEffect<ProjectContextListResult>;
  readonly listProjects: (input: {
    readonly afterCursor: string;
    readonly limit: number;
  }) => CliNodeEffect<ProjectListResult>;
  readonly listProviderPools?: () => CliNodeEffect<ProviderPoolListResult>;
  readonly listReceipts: (
    parameters: ReceiptListParameters,
  ) => CliNodeEffect<ReceiptListResult>;
  readonly listRuns: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly workspaceId: string;
  }) => CliNodeEffect<OrchestrationRunListResult>;
  readonly listSessionEvents: (input: {
    readonly afterSessionCursor: string;
    readonly limit: number;
    readonly sessionId: string;
  }) => CliNodeEffect<SessionEventsListResult>;
  readonly listSessions: (
    input: ListSessionsInput,
  ) => CliNodeEffect<SessionListResult>;
  readonly listTasks: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly runId: string;
  }) => CliNodeEffect<OrchestrationTaskListResult>;
  readonly listTerminalEvents: (input: {
    readonly afterTerminalCursor: string;
    readonly limit: number;
    readonly terminalId: string;
  }) => CliNodeEffect<TerminalEventsListResult>;
  readonly listTerminals: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly workspaceId: string;
  }) => CliNodeEffect<TerminalListResult>;
  readonly listTurnQueue?: (
    sessionId: string,
  ) => CliNodeEffect<TurnQueueListResult>;
  readonly listWorkspaces: (input: {
    readonly afterCursor: string;
    readonly limit: number;
    readonly projectId: string;
  }) => CliNodeEffect<WorkspaceListResult>;
  readonly observeSessions?: (input: {
    readonly sessionIds?: readonly string[];
    readonly stallAfterSeconds?: number;
  }) => CliNodeEffect<SessionObserveResult>;
  readonly openRunQuestion: (
    input: Parameters<OrchestrationClient["openRunQuestion"]>[0],
  ) => CliNodeEffect<OrchestrationQuestionOpenResult>;
  readonly planExecutionRelocation?: (
    input: PlanExecutionRelocationInput,
  ) => CliNodeEffect<ExecutionRelocationPlanResult>;
  readonly planExecutionWorktreeRemove?: (
    workspaceId: string,
  ) => CliNodeEffect<ExecutionWorktreeRemovePlanResult>;
  readonly planSessions?: SessionClient["planSessions"];
  readonly previewAgentPermission?: (
    input: AgentPermissionPreviewParameters,
  ) => CliNodeEffect<AgentPermissionPreviewResult>;
  readonly promoteQueuedTurn?: (
    input: CancelTurnInput,
  ) => CliNodeEffect<TurnQueuePromoteResult>;
  readonly readExecutionCatalog?: () => CliNodeEffect<ExecutionCatalogGetResult>;
  readonly readExecutionFile?: (
    input: ReadExecutionFileInput,
  ) => CliNodeEffect<ExecutionFileReadResult>;
  readonly readStatus: (
    includeHostHealth?: true,
  ) => Effect.Effect<LocalNodeStatusResult, unknown, SecureRandom.SecureRandom>;
  readonly readTerminal: (input: {
    readonly afterChunkCursor: string;
    readonly limit: number;
    readonly terminalId: string;
  }) => CliNodeEffect<TerminalReadResult>;
  readonly readTerminalScreen?: TerminalClient["readTerminalScreen"];
  readonly readTurnAttachment?: (
    sessionId: string,
    sha256: string,
  ) => CliNodeEffect<TurnAttachmentReadResult>;
  readonly reconcileExecutionRelocation?: (
    input: ReconcileExecutionRelocationInput,
  ) => CliNodeEffect<ExecutionRelocationReconcileResult>;
  readonly reconcileExecutionWorktree?: (
    input: ReconcileExecutionWorktreeInput,
  ) => CliNodeEffect<ExecutionWorktreeReconcileResult>;
  readonly recordProjectContext: (
    input: RecordProjectContextInput,
  ) => CliNodeEffect<ProjectContextRecordResult>;
  readonly registerProject: (
    input: RegisterProjectInput,
  ) => CliNodeEffect<ProjectRegisterResult>;
  readonly releaseTerminalController: (
    input: Parameters<TerminalClient["releaseTerminalController"]>[0],
  ) => CliNodeEffect<LiveTerminalControllerReleaseResult>;
  readonly removeExecutionWorktree?: (
    input: RemoveExecutionWorktreeInput,
  ) => CliNodeEffect<ExecutionWorktreeRemoveApplyResult>;
  readonly replyRunQuestion: (
    input: Parameters<OrchestrationClient["replyRunQuestion"]>[0],
  ) => CliNodeEffect<OrchestrationQuestionReplyResult>;
  readonly requestTerminalController: (
    input: Parameters<TerminalClient["requestTerminalController"]>[0],
  ) => CliNodeEffect<LiveTerminalControllerRequestResult>;
  readonly resizeTerminal: (
    input: Parameters<TerminalClient["resizeTerminal"]>[0],
  ) => CliNodeEffect<LiveTerminalResizeResult>;
  readonly resumeSession?: (
    input: ResumeSessionInput,
  ) => CliNodeEffect<SessionResumeResult>;
  readonly runAgent?: (
    arguments_: readonly string[],
    io: CliIo,
  ) => Effect.Effect<number, unknown>;
  readonly runExecutionCommand?: (
    input: RunExecutionCommandInput,
  ) => CliNodeEffect<ExecutionCommandRunResult>;
  readonly runSessions?: SessionClient["runSessions"];
  readonly runVendorLogin?: VendorLogin;
  readonly selectWorkspace?: (
    input: SelectWorkspaceInput,
  ) => CliNodeEffect<WorkspaceSelectResult>;
  readonly sendAttachedSessionMessage?: (
    input: Parameters<SessionClient["sendAttachedSessionMessage"]>[0],
  ) => CliNodeEffect<SessionMessageSendResult>;
  readonly sendTurn: (input: SendTurnInput) => CliNodeEffect<TurnSendResult>;
  readonly setSessionUsageLimit?: SessionClient["setSessionUsageLimit"];
  readonly settleRunDispatchTerminal: (
    input: Parameters<OrchestrationClient["settleRunDispatchTerminal"]>[0],
  ) => CliNodeEffect<OrchestrationDispatchSettleTerminalResult>;
  readonly showAttachedCurrentContext?: () => CliNodeEffect<InvocationContextShowResult>;
  readonly showCurrentContext: () => CliNodeEffect<InvocationContextShowResult>;
  readonly showDispatch: (
    runId: string,
  ) => CliNodeEffect<OrchestrationDispatchShowResult>;
  readonly showExecutionCheckpoint?: (
    checkpointId: string,
  ) => CliNodeEffect<ExecutionWorktreeCheckpointShowResult>;
  readonly showExecutionPlacement?: (input: {
    readonly kind: "attempt" | "session";
    readonly ownerId: string;
  }) => CliNodeEffect<ExecutionPlacementShowResult>;
  readonly showExecutionRelocation?: (
    relocationId: string,
  ) => CliNodeEffect<ExecutionRelocationShowResult>;
  readonly showExecutionWorktreeStatus?: (
    workspaceId: string,
  ) => CliNodeEffect<ExecutionWorktreeStatusResult>;
  readonly showProject: (projectId: string) => CliNodeEffect<ProjectShowResult>;
  readonly showProjectContext: (
    noteId: string,
  ) => CliNodeEffect<ProjectContextShowResult>;
  readonly showRun: (
    runId: string,
  ) => CliNodeEffect<OrchestrationRunShowResult>;
  readonly showSession: (
    sessionId: string,
    includeWorktreePath?: true,
    includeContextBreakdown?: true,
  ) => CliNodeEffect<SessionShowResult>;
  readonly showSessionGitStatus?: SessionClient["showSessionGitStatus"];
  readonly showTask: (input: {
    readonly runId: string;
    readonly taskId: string;
  }) => CliNodeEffect<OrchestrationTaskShowResult>;
  readonly showTerminal: (
    terminalId: string,
  ) => CliNodeEffect<TerminalShowResult>;
  readonly showTerminalControllerRequest: (
    input: Parameters<TerminalClient["showTerminalControllerRequest"]>[0],
  ) => CliNodeEffect<LiveTerminalControllerRequestShowResult>;
  readonly showTurn: (turnId: string) => CliNodeEffect<TurnShowResult>;
  readonly showTurnAttachmentPolicy?: (
    sessionId: string,
  ) => CliNodeEffect<TurnAttachmentPolicyResult>;
  readonly showWorkspace: (
    workspaceId: string,
  ) => CliNodeEffect<WorkspaceShowResult>;
  readonly showWorkspaceContext?: () => CliNodeEffect<WorkspaceContextShowResult>;
  readonly showWorkspaceExecution?: (
    workspaceId: string,
  ) => CliNodeEffect<WorkspaceExecutionShowResult>;
  readonly signalTerminal: (
    input: Parameters<TerminalClient["signalTerminal"]>[0],
  ) => CliNodeEffect<LiveTerminalSignalResult>;
  /** What starts `ssh` for `node list`; defaults to the real process spawner. */
  readonly sshLayer?: SshLayer;
  /** Starts this machine's Node in the background for `node start`: through its service when the profile has one. */
  readonly startLocalNode?: StartLocalNode;
  readonly startSession: (
    input: StartSessionInput,
  ) => CliNodeEffect<SessionStartResult>;
  readonly stopSession?: (
    input: StartSessionInput,
  ) => CliNodeEffect<SessionStopResult>;
  readonly waitSession?: SessionClient["waitSession"];
  readonly waitTerminal?: TerminalClient["waitTerminal"];
  readonly waitTurns?: (input: WaitTurnsInput) => CliNodeEffect<TurnWaitResult>;
  readonly writeTerminalInput: (
    input: Parameters<TerminalClient["writeTerminalInput"]>[0],
  ) => CliNodeEffect<LiveTerminalWriteResult>;
};

/** The services every command may use: identifiers come from Crypto. */
export type CliServices = SecureRandom.SecureRandom;

/**
 * A command as an Effect: its exit code, or a usage error. Pure parsers throw
 * CliArgumentError; the dispatcher lifts a thrown one into this channel.
 */
export type CommandEffect = Effect.Effect<
  number,
  CliArgumentError,
  CliServices
>;

export type CommandContext = {
  /** The dependencies of a registered remote Node by name, in this invocation's scope. */
  readonly bindNode?: (name: string) => CliDependencies;
  readonly dependencies: CliDependencies;
  readonly io: CliIo;
  readonly json: boolean;
  /** The Node `--node` addresses, if any: `local` or a registered remote Node. */
  readonly node?: string;
  /** Set when a name or prefix resolves on this machine's Node while remote Nodes exist; a not-found prints it. */
  readonly notFoundHint?: string;
  /** The Node profile that `--profile` selected, if any. */
  readonly profile?: string;
  /** The references and defaults the CLI resolved before the leaf ran. */
  readonly resolved?: readonly CliResolution[];
  readonly version: string;
};
