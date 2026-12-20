import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { ManagedPiHistoryTurn } from "@maiaos/agent/managed-worker/protocol";
import type {
  CommandReceipt,
  FailureDetail,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalCreateParameters,
  LiveTerminalCreateResult,
  LiveTerminalFailure,
  LiveTerminalMutationOutcomeUnknown,
  NodeApiObservationRecord,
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
  OrchestrationRunShowResult,
  OrchestrationTaskListParameters,
  OrchestrationTaskListResult,
  OrchestrationTaskShowParameters,
  OrchestrationTaskShowResult,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
  Session,
  SessionContextBreakdown,
  SessionCreateResult,
  SessionEventsListParameters,
  SessionEventsListResult,
  SessionListParameters,
  SessionListResult,
  SessionSearchParameters,
  SessionSearchResult,
  SessionShowResult,
  SessionStartParameters,
  SessionStartResult,
  TerminalCreateParameters,
  TerminalCreateResult,
  TerminalEventsListParameters,
  TerminalEventsListResult,
  TerminalListParameters,
  TerminalListResult,
  TerminalShowResult,
  Turn,
  TurnAttachmentLimits,
  TurnCancelParameters,
  TurnCancelResult,
  TurnQueueEditResult,
  TurnQueueListResult,
  TurnSendParameters,
  TurnSendResult,
  TurnShowResult,
  TurnTokenUsage,
} from "@maiaos/protocol";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  type Scope,
  Semaphore,
} from "effect";

import {
  type AgentPermissionDatabaseOperations,
  makeAgentPermissionDatabaseOperations,
} from "../../agent/index.js";
import {
  type AgentsDatabaseOperations,
  makeAgentsDatabaseOperations,
} from "../../agents/index.js";
import {
  type ApprovalService,
  makeApprovalService,
} from "../../approval/index.js";
import { type BoardStore, makeBoardStore } from "../../board/index.js";
import {
  type BrowserService,
  type BrowserServiceInput,
  makeBrowserService,
} from "../../browser/index.js";
import {
  listPersistedReceipts,
  receiptNotFound,
  receiptResultFromCommand,
} from "../../command-receipt/storage/index.js";
import {
  type AdmissionCaps,
  readAdmissionCaps,
  readAutoResumeLimit,
  readTurnAttachmentLimits,
} from "../../configuration/index.js";
import {
  connectionAccountsDirectory,
  type ConnectionDatabaseOperations,
  makeConnectionDatabaseOperations,
} from "../../connection/index.js";
import {
  type DiscoveryDatabaseOperations,
  makeDiscoveryDatabaseOperations,
} from "../../discovery/index.js";
import {
  type DriftDatabaseOperations,
  makeDriftDatabaseOperations,
} from "../../drift/index.js";
import {
  type EditorDatabaseOperations,
  makeEditorDatabaseOperations,
} from "../../editor/index.js";
import {
  type EventJournalSnapshot,
  type EventPrunerStore,
  guardJournal,
  type JournalReader,
  listObservationRecords,
  makeCursorKeyLoader,
  makeJournalReader,
  readEventJournalSnapshot,
} from "../../events/index.js";
import {
  type ExecutionDatabaseOperations,
  makeExecutionDatabaseOperations,
  makePlacementDatabaseOperations,
  type PlacementDatabaseOperations,
} from "../../execution/storage/index.js";
import {
  type GithubDatabaseOperations,
  makeGithubDatabaseOperations,
  requirePullRequestTarget,
} from "../../github/index.js";
import {
  type GoalDatabaseOperations,
  makeGoalDatabaseOperations,
} from "../../goal/index.js";
import { recoverPiRpcAuthorizationStorage } from "../../harness/pi-rpc/authorization/index.js";
import {
  type ActiveHoldMatch,
  type HoldDatabaseOperations,
  makeHoldDatabaseOperations,
} from "../../hold/index.js";
import {
  deniedProposalDecision,
  type InboxService,
  makeInboxService,
} from "../../inbox/index.js";
import {
  ensureInteractionCursorSecret,
  type InteractionDatabaseOperations,
  keepMetadataCursorSecret,
  makeInteractionDatabaseOperations,
} from "../../interaction/index.js";
import {
  makeMcpServersDatabaseOperations,
  type McpServersDatabaseOperations,
} from "../../mcp-servers/index.js";
import {
  makeNodeUpdateDatabaseOperations,
  type NodeUpdateDatabaseOperations,
} from "../../node-update/index.js";
import {
  acknowledgeOrchestrationDelivery,
  cancelOrchestrationQuestion,
  checkOrchestrationInbox,
  createOrchestrationRun,
  listOrchestrationRuns,
  listOrchestrationTasks,
  openOrchestrationQuestion,
  replyOrchestrationQuestion,
  settleOrchestrationDispatchTerminal,
  showOrchestrationDispatch,
  showOrchestrationRun,
  showOrchestrationTask,
} from "../../orchestration/index.js";
import {
  makePairingDatabaseOperations,
  type PairingDatabaseOperations,
} from "../../pairing/index.js";
import {
  makePortLeaseStore,
  type PortLeaseStore,
} from "../../port-lease/index.js";
import {
  makePrincipalDatabaseOperations,
  type PrincipalDatabaseOperations,
} from "../../principal/index.js";
import {
  makeProjectInstructionsDatabaseOperations,
  type ProjectInstructionsDatabaseOperations,
} from "../../project-instructions/index.js";
import {
  makeProjectKnowledgeDatabaseOperations,
  type ProjectKnowledgeDatabaseOperations,
} from "../../project-knowledge/index.js";
import {
  makeProjectLinksDatabaseOperations,
  type ProjectLinksDatabaseOperations,
} from "../../project-links/index.js";
import {
  makeProjectPageDatabaseOperations,
  type ProjectPageDatabaseOperations,
} from "../../project-page/index.js";
import {
  makeProjectWorkspaceDatabaseOperations,
  type ProjectWorkspaceDatabaseOperations,
} from "../../project-workspace/storage/index.js";
import {
  makeProviderCredentialLeaseAuthority,
  type ProviderCredentialLeaseAuthority,
  type ProviderPoolStore,
} from "../../provider/index.js";
import {
  makeReachDatabaseOperations,
  type ReachDatabaseOperations,
} from "../../reach/index.js";
import {
  makeReferenceStore,
  type ReferenceStore,
} from "../../reference/index.js";
import {
  makeRemoteNodeStore,
  type RemoteNodeStore,
} from "../../remote/registry/index.js";
import {
  makeRoutineDatabaseOperations,
  oldestUnjudgedEvent,
  type RoutineDatabaseOperations,
} from "../../routine/index.js";
import {
  makeRunLedgerStore,
  readRunTaskStates,
  type RunLedgerStore,
} from "../../run-ledger/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  makeStorageIncompatibleError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ResolvedProfilePaths } from "../../runtime/index.js";
import type {
  AuthorizationProjection,
  CodexIntegrationPlanRecord,
  CodexIntegrationPlanTarget,
  CodexPolicyRevisionSnapshot,
} from "../../runtime/process/resource/integration-authorization/index.js";
import { makeSecretRecords, type SecretRecords } from "../../secret/index.js";
import type { TurnSignalChange } from "../../session/activity/index.js";
import {
  makeSessionBackgroundDatabaseOperations,
  type SessionBackgroundDatabaseOperations,
} from "../../session/background/index.js";
import {
  type ChildWakeDatabaseOperations,
  makeChildWakeDatabaseOperations,
} from "../../session/parent-wake/storage/index.js";
import {
  makePreviewProofs,
  type PreviewProofs,
} from "../../session/preview-proof/index.js";
import {
  AUTO_RESUME_ACTOR_ID,
  type AutoResumeOperation,
  type AutoResumeOutcome,
  logAutoResumeOutcome,
  queueResumesAfterAgentExit,
  queueResumesAfterStop,
  type ResumeSender,
  resumeWaitingTurn,
  type ResumeWriters,
} from "../../session/resume/index.js";
import {
  makeSpawnCapsDatabaseOperations,
  type SpawnCapsDatabaseOperations,
} from "../../session/spawn-caps/index.js";
import {
  acknowledgeHandoff,
  claimQueuedSessionActivation,
  claimReadySessionRecovery,
  claimRecoveryAfterExit,
  claimSessionToolRefresh,
  completeSessionActivation,
  createSession,
  type CreateSessionInput,
  failSessionActivation,
  failSessionActivationRejectingTurns,
  isStaleActivationAttempt,
  listSessionActivations,
  listSessionEvents,
  makeSessionLifecycleDatabaseOperations,
  makeSessionTriageDatabaseOperations,
  makeSessionWorktreeStore,
  makeToolSelectionDatabaseOperations,
  queueSessionRestart,
  readPlacement,
  readSessionActivation,
  readSessionDefaults,
  readSessionRestartHandoff,
  readSessionStopRevision,
  recordSyncedSkills,
  requireSuccessorStart,
  searchSessions,
  type SessionActivationFailureReason,
  type SessionLifecycleDatabaseOperations,
  type SessionPiProviderSelection,
  type SessionRuntimeActivation,
  type SessionTriageDatabaseOperations,
  type SessionWorktreeStore,
  setRecoveryExhausted,
  startSession,
  stopSessionForHold,
  stopSessionsForRestore,
  type SuccessorExecutor,
  type ToolSelectionDatabaseOperations,
} from "../../session/storage/index.js";
import {
  makeSessionMailboxDatabaseOperations,
  type SessionMailboxDatabaseOperations,
} from "../../session/storage/mailbox/index.js";
import {
  type PersistedSessionIdentity,
  readSessionContextBreakdown,
} from "../../session/storage/projection/index.js";
import {
  findSessionGrantRefusal,
  findSessionHold,
  listHoldFenceSessions,
  listSessions,
  readSession,
  reportUnreadableFailures,
  type SessionListAttentionContext,
  sessionRuntimeProfile,
  showSession,
} from "../../session/storage/record/index.js";
import {
  makeSessionStreamDatabaseOperations,
  type SessionStreamDatabaseOperations,
} from "../../session/stream/index.js";
import {
  makeSupervisionDatabaseOperations,
  type SupervisionDatabaseOperations,
} from "../../session/supervision/index.js";
import {
  acknowledgeTurnInterrupt,
  cancelQueuedTurn,
  checkTurnSend,
  claimAdoptedQueuedTurn,
  claimNextQueuedTurn,
  claimPreparedTurnInterrupt,
  completeTurn,
  continueCutTurn,
  editQueuedTurn,
  failPendingSessionTurns,
  failPendingSessionTurnsForRepositoryChange,
  failTurn,
  fenceTurnInterruptUnknown,
  holdsContinuedTurn,
  interruptTurn,
  listCompletedTurns,
  listManagedPiHistory,
  markTurnRunning,
  type PreparedTurnAttachment,
  prepareTurnInterrupt,
  type PromotedTurn,
  promoteQueuedTurn,
  readDueUsageLimitTurns,
  readForkTurn,
  readRerunTurn,
  readSessionAttachment,
  readTurnAttachmentContent,
  readTurnInterrupt,
  readTurnQueue,
  reconcileInFlightTurnInterrupts,
  reconcileInFlightTurns,
  recordTurnCompaction,
  requireContinuableSession,
  rewriteResumeText,
  sendTurn,
  settleRuntimeTurnInterrupt,
  settleTurnInterrupt,
  setTurnSignal,
  showTurn,
  type TurnAttachmentContent,
  type TurnCompactionRecord,
  type TurnInterruptClaim,
  type TurnInterruptCommand,
  type TurnInterruptParameters,
  type TurnInterruptResult,
  type TurnInterruptRuntimeSettlement,
  turnSendRequestDigest,
} from "../../session/turn/storage/index.js";
import { deferUsageLimit } from "../../session/usage-limit/index.js";
import {
  makeSessionCredentialDatabaseOperations,
  type SessionCredentialDatabaseOperations,
} from "../../session-credential/index.js";
import {
  makeProjectGuardDatabaseOperations,
  type ProjectGuardDatabaseOperations,
} from "../../session-guard/index.js";
import {
  makeShipDatabaseOperations,
  type ShipDatabaseOperations,
} from "../../ship/storage/index.js";
import {
  makeSkillsSyncDatabaseOperations,
  type SkillsSyncDatabaseOperations,
} from "../../skills-sync/index.js";
import {
  coordinationStoreHistory,
  sqliteCoordinationStoreLayer,
} from "../../store/index.js";
import {
  makeTeamWorkspaceDatabaseOperations,
  type TeamWorkspaceDatabaseOperations,
} from "../../team-workspace/index.js";
import {
  acknowledgeLiveTerminalCreate,
  acknowledgeLiveTerminalNativeMutation,
  acquireLiveTerminalController,
  type LiveTerminalLaunchContext,
  type LiveTerminalNativeMutationResult,
  type LiveTerminalNativePreparation,
  type LiveTerminalProcessSettlement,
  type NativeAcknowledgement,
  type PreparedLiveTerminalCreate,
  prepareLiveTerminalCreate,
  prepareLiveTerminalNativeMutation,
  readLiveTerminalLaunchContext,
  reconcileLiveTerminalControllerPolicy,
  recordLiveTerminalNativeOutcomeUnknown,
  recordLiveTerminalProcessSettlement,
  releaseLiveTerminalController,
  requestLiveTerminalController,
  showLiveTerminalControllerRequest,
} from "../../terminal/storage/commands/index.js";
import {
  createTerminal,
  type TerminalPlatform,
} from "../../terminal/storage/index.js";
import {
  claimLiveTerminalMutationDispatch,
  type LiveTerminalAdoptionPoint,
  type LiveTerminalMutationIdentity,
  type LiveTerminalMutationRecord,
  markLiveTerminalMutationAttempted,
  prepareLiveTerminalRestart,
  type PrepareLiveTerminalRestartInput,
  readLiveTerminalAdoptionPoint,
  recordLiveTerminalRestartSourceCleanup,
} from "../../terminal/storage/live/index.js";
import {
  listTerminalEvents,
  listTerminals,
  readLiveTerminalSession,
  showTerminal,
} from "../../terminal/storage/record/index.js";
import {
  makeToolRulesService,
  type ToolRulesService,
} from "../../tool-rules/index.js";
import {
  makeTriggerDatabaseOperations,
  type TriggerDatabaseOperations,
} from "../../trigger/index.js";
import {
  makeWebhookEngineStore,
  makeWebhooksDatabaseOperations,
  prepareHooksForPrune,
  SOURCE_KINDS,
  type WebhookEngineStore,
  type WebhooksDatabaseOperations,
} from "../../webhooks/index.js";
import {
  acquireObservationCommits,
  commitCommand,
  findPersistedCommand,
  getPersistedCommand,
  type ObservationCommitResource,
  type ObservationCommitSignal,
  type PersistedCommand,
  type PersistedCommandResult,
  withProposer,
} from "../journal/index.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
  readPragmaNumber,
  readPragmaString,
  readSchemaTag,
  rewriteIfScrubPending,
  schemaTagForVersion,
  verifyIntegrity,
} from "../schema/index.js";
import {
  inImmediateTransaction,
  storeConnection,
} from "../transaction/index.js";

import {
  type EventJournalHealth,
  type EventJournalStatus,
  makeEventJournalDatabaseOperations,
  makeEventJournalStatus,
} from "./event-journal-operations.js";
import {
  createMigrationBackup,
  ensureOwnedRegularFile,
  prepareDatabaseFile,
  scrubMigrationBackups,
} from "./files.js";
import { inspectDatabaseFile } from "./inspect.js";
import {
  type AcpIntegrationDatabaseOperations,
  type ClaudeCodeIntegrationDatabaseOperations,
  type MaiaAgentIntegrationDatabaseOperations,
  makeIntegrationAuthorizationOperations,
  type PiIntegrationDatabaseOperations,
} from "./integration-authorization-operations.js";
import {
  makePiRpcAuthorizationDatabaseOperations,
  type PiRpcAuthorizationDatabaseOperations,
} from "./pi-rpc-authorization-operations.js";
import { recoverNodeRuntimeStorage } from "./recovery.js";
import { releaseDatabase } from "./release.js";
import {
  makeSnapshotDatabaseOperations,
  type SnapshotDatabaseOperations,
} from "./snapshot.js";
import {
  type AppliedRestore,
  applyPendingRestore,
  clearPendingRestore,
  readHeldApprovals,
  recordAppliedRestore,
  undoAppliedRestore,
} from "./snapshot-restore.js";
import {
  makeVoicePiRelayDatabaseOperations,
  type VoicePiRelayDatabaseOperations,
} from "./voice-pi-relay-operations.js";
export {
  type PersistedCommand,
  type PersistedCommandResult,
  persistedCommandSchema,
} from "../journal/index.js";

export type DatabaseHealth = {
  /** Retention state; absent when the connection has closed, the schema has no counters or the caller gave no time. */
  readonly events?: EventJournalHealth;
  /** `unavailable` once the connection closes, for instance when a failed rollback retired it. */
  readonly integrity: "ok" | "unavailable";
  readonly journalMode: "wal";
  readonly schemaTag: string;
  readonly schemaVersion: number;
};

/** The proofs of the confirmation previews (a Session switch or fork, a turn steer); the Node makes one set, so each Node verifies its own. */
type PreviewProofOperations = { readonly previewProofs: PreviewProofs };

export type NodeDatabaseResource = AgentsDatabaseOperations &
  DriftDatabaseOperations &
  GithubDatabaseOperations &
  GoalDatabaseOperations &
  ShipDatabaseOperations &
  ProjectKnowledgeDatabaseOperations &
  ProjectPageDatabaseOperations &
  PairingDatabaseOperations &
  PrincipalDatabaseOperations &
  NodeUpdateDatabaseOperations &
  SnapshotDatabaseOperations &
  ReachDatabaseOperations &
  SkillsSyncDatabaseOperations &
  WebhooksDatabaseOperations &
  McpServersDatabaseOperations &
  ProjectLinksDatabaseOperations &
  EditorDatabaseOperations &
  ToolSelectionDatabaseOperations &
  AcpIntegrationDatabaseOperations &
  ClaudeCodeIntegrationDatabaseOperations &
  MaiaAgentIntegrationDatabaseOperations &
  PiIntegrationDatabaseOperations &
  ConnectionDatabaseOperations &
  DiscoveryDatabaseOperations &
  SessionLifecycleDatabaseOperations &
  SessionTriageDatabaseOperations &
  ExecutionDatabaseOperations &
  HoldDatabaseOperations &
  InteractionDatabaseOperations &
  PiRpcAuthorizationDatabaseOperations &
  PlacementDatabaseOperations &
  ProjectInstructionsDatabaseOperations &
  SpawnCapsDatabaseOperations &
  SessionBackgroundDatabaseOperations &
  SupervisionDatabaseOperations &
  ChildWakeDatabaseOperations &
  TriggerDatabaseOperations &
  ProjectWorkspaceDatabaseOperations &
  ProjectGuardDatabaseOperations &
  RoutineDatabaseOperations &
  EventPrunerStore &
  SessionCredentialDatabaseOperations &
  AgentPermissionDatabaseOperations &
  SessionMailboxDatabaseOperations &
  SessionStreamDatabaseOperations &
  PreviewProofOperations &
  TeamWorkspaceDatabaseOperations &
  VoicePiRelayDatabaseOperations & {
    readonly acknowledgeLiveTerminalCreate: (input: {
      readonly commandId: string;
      readonly requestDigest: string;
    }) => Effect.Effect<LiveTerminalCreateResult, NodeRuntimeError>;
    readonly acknowledgeLiveTerminalNativeMutation: (input: {
      readonly acknowledgement: NativeAcknowledgement;
      readonly commandId: string;
      readonly requestDigest: string;
    }) => Effect.Effect<LiveTerminalNativeMutationResult, NodeRuntimeError>;
    readonly acknowledgeOrchestrationDelivery: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationInboxAckParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<OrchestrationInboxAckResult, NodeRuntimeError>;
    readonly acknowledgeTurnInterrupt: (
      commandId: string,
    ) => Effect.Effect<TurnInterruptCommand, NodeRuntimeError>;
    readonly acquireLiveTerminalController: (input: {
      readonly parameters: LiveTerminalControllerAcquireParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<LiveTerminalControllerAcquireResult, NodeRuntimeError>;
    readonly admissionCaps?: AdmissionCaps;
    readonly applyCodexIntegrationAuthorization: (input: {
      readonly commandId: string;
      readonly planId: string;
      readonly policy: CodexPolicyRevisionSnapshot;
      readonly requestDigest: string;
      readonly verifyTargetIdentity: () => void;
    }) => Effect.Effect<
      {
        readonly authorization: AuthorizationProjection;
        readonly delivery: "duplicate" | "new";
        readonly receipt: CommandReceipt;
        readonly recordedAt: string;
      },
      NodeRuntimeError
    >;
    /** Worker requests a person answers, and the waits of their workers (S4b). */
    readonly approvals: ApprovalService;
    readonly beginCodexIntegrationRevocation: (input: {
      readonly commandId: string;
      readonly requestDigest: string;
    }) => Effect.Effect<
      {
        readonly authorization: AuthorizationProjection;
        readonly delivery: "duplicate" | "new";
        readonly invalidatedIssuedPermits: number;
        readonly receipt: CommandReceipt;
        readonly recordedAt: string;
      },
      NodeRuntimeError
    >;
    /** The Workspace boards' tasks with claim and lease (BRD-1b). */
    readonly board: BoardStore;
    readonly cancelOrchestrationQuestion: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationQuestionCancelParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<OrchestrationQuestionCancelResult, NodeRuntimeError>;
    readonly cancelTurn: (input: {
      readonly actorId: string;
      readonly parameters: TurnCancelParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<TurnCancelResult, NodeRuntimeError>;
    readonly checkOrchestrationInbox: (
      parameters: OrchestrationInboxCheckParameters,
    ) => Effect.Effect<OrchestrationInboxCheckResult, NodeRuntimeError>;
    /** Fails with the refusal `sendTurn` would give, writing nothing; see `checkTurnSend`. */
    readonly checkTurnSend: (
      parameters: TurnSendParameters,
      /** The stop revision at which the send woke the Session. */
      resumeStopRevision?: string,
      usageLimitTurnId?: string,
    ) => Effect.Effect<void, NodeRuntimeError>;
    readonly claimLiveTerminalMutationDispatch: (
      input: LiveTerminalMutationIdentity & {
        readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
      },
    ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
    readonly claimNextQueuedTurn: (
      sessionId: string,
      /** Claims nothing when this reads true, read inside the database lock. */
      refuseWhen?: Effect.Effect<boolean, NodeRuntimeError>,
      adoptedTurnId?: string,
    ) => Effect.Effect<
      ReturnType<typeof claimNextQueuedTurn>,
      NodeRuntimeError
    >;
    readonly claimPreparedTurnInterrupt: (
      commandId: string,
    ) => Effect.Effect<TurnInterruptClaim, NodeRuntimeError>;
    readonly claimQueuedSessionActivation: (
      sessionId: string,
    ) => Effect.Effect<SessionRuntimeActivation | undefined, NodeRuntimeError>;
    readonly claimReadySessionRecovery: (
      sessionId: string,
    ) => Effect.Effect<SessionRuntimeActivation | undefined, NodeRuntimeError>;
    /**
     * Claims the recovery of a started Session whose agent process ended
     * while the Node runs: it first continues the in-flight turns that may
     * resume, within `limit` automatic resumes an hour, and settles the rest
     * as cut. Answers each resume decision and the turns that continue.
     */
    readonly claimSessionRecoveryAfterExit: (input: {
      readonly limit: number;
      readonly sessionId: string;
    }) => Effect.Effect<RecoveryAfterExit, NodeRuntimeError>;
    readonly claimSessionToolRefresh: (
      sessionId: string,
      refresh: Omit<
        Parameters<typeof claimSessionToolRefresh>[2],
        "recordedAt"
      >,
    ) => Effect.Effect<SessionRuntimeActivation | undefined, NodeRuntimeError>;
    readonly commit: (
      input: PersistedCommand,
    ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
    readonly completeSessionActivation: (input: {
      readonly executableVersion: string;
      readonly runtimeSessionId: string;
      readonly runtimeThreadId: string;
      readonly sessionId: string;
      readonly stopRevision?: string;
    }) => Effect.Effect<void, NodeRuntimeError>;
    readonly completeTurn: (input: {
      readonly responseText: string;
      readonly tokenUsage?: TurnTokenUsage;
      readonly turnId: string;
    }) => Effect.Effect<Turn, NodeRuntimeError>;
    readonly createCodexIntegrationPlan: (input: {
      readonly commandId: string;
      readonly planId: string;
      readonly requestDigest: string;
      readonly target: CodexIntegrationPlanTarget;
    }) => Effect.Effect<CodexIntegrationPlanRecord, NodeRuntimeError>;
    readonly createOrchestrationRun: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationRunCreateParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<OrchestrationRunCreateResult, NodeRuntimeError>;
    readonly createSession: (
      input: CreateSessionInput,
    ) => Effect.Effect<SessionCreateResult, NodeRuntimeError>;
    readonly createTerminal: (input: {
      readonly actorId: string;
      readonly parameters: TerminalCreateParameters;
      readonly platform: TerminalPlatform;
      readonly requestDigest: string;
    }) => Effect.Effect<TerminalCreateResult, NodeRuntimeError>;
    readonly deferUsageLimit: (
      input: Parameters<typeof deferUsageLimit>[1],
    ) => Effect.Effect<void, NodeRuntimeError>;
    readonly dueUsageLimitTurns: Effect.Effect<
      ReturnType<typeof readDueUsageLimitTurns>,
      NodeRuntimeError
    >;
    readonly editTurn: (
      input: Parameters<typeof editQueuedTurn>[1],
    ) => Effect.Effect<TurnQueueEditResult, NodeRuntimeError>;
    readonly failPendingSessionTurns: (
      sessionId: string,
    ) => Effect.Effect<number, NodeRuntimeError>;
    readonly failPendingSessionTurnsForRepositoryChange: (
      sessionId: string,
    ) => Effect.Effect<number, NodeRuntimeError>;
    /**
     * Answers whether it applied: a `stopRevision` that a later stop moved
     * past marks a stale attempt, which changes nothing.
     */
    readonly failSessionActivation: (input: {
      readonly failure?: FailureDetail;
      readonly reason: SessionActivationFailureReason;
      readonly sessionId: string;
      readonly stopRevision?: string;
    }) => Effect.Effect<boolean, NodeRuntimeError>;
    /** Fails the activation and rejects its queued turns in one transaction. */
    readonly failSessionActivationRejectingTurns: (input: {
      readonly failure?: FailureDetail;
      readonly reason: SessionActivationFailureReason;
      readonly sessionId: string;
      readonly stopRevision?: string;
    }) => Effect.Effect<void, NodeRuntimeError>;
    readonly failTurn: (
      input: Parameters<typeof failTurn>[1],
    ) => Effect.Effect<Turn, NodeRuntimeError>;
    readonly fenceTurnInterruptUnknown: (
      commandId: string,
    ) => Effect.Effect<TurnInterruptCommand, NodeRuntimeError>;
    readonly findCommand: (input: {
      readonly actorId: string;
      readonly commandId: string;
      readonly method: string;
      readonly requestDigest: string;
    }) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
    /** Why no grant offers a Session's account to its Project any more; launch and recovery stop on it. */
    readonly findSessionGrantRefusal: (
      sessionId: string,
    ) => Effect.Effect<NodeRuntimeError | undefined, NodeRuntimeError>;
    /** The active hold on a Session's Project or account; recovery skips held work. */
    readonly findSessionHold: (
      sessionId: string,
    ) => Effect.Effect<ActiveHoldMatch | undefined, NodeRuntimeError>;
    readonly getReceipt: (
      commandId: string,
    ) => Effect.Effect<ReceiptGetResult, NodeRuntimeError>;
    /** Reads the connection now: a closed one is not healthy. */
    readonly health: (nowMs?: number) => DatabaseHealth;
    /** Whether the Session holds a cut turn that continues as itself, so its runtime conversation is not empty. */
    readonly holdsContinuedTurn: (
      sessionId: string,
    ) => Effect.Effect<boolean, NodeRuntimeError>;
    /** What waits for each principal, answered, settled or snoozed (IN1). */
    readonly inbox: InboxService;
    readonly interruptTurn: (
      turnId: string,
    ) => Effect.Effect<Turn, NodeRuntimeError>;
    /** The event journal, read by cursor. */
    readonly journalReader: JournalReader;
    readonly listCompletedTurns: (
      input: Parameters<typeof listCompletedTurns>[1],
    ) => Effect.Effect<ReturnType<typeof listCompletedTurns>, NodeRuntimeError>;
    readonly listManagedPiHistory: (
      sessionId: string,
    ) => Effect.Effect<readonly ManagedPiHistoryTurn[], NodeRuntimeError>;
    readonly listObservationRecords: (input: {
      readonly afterCursor: string;
      readonly limit: number;
    }) => Effect.Effect<readonly NodeApiObservationRecord[], NodeRuntimeError>;
    readonly listOrchestrationRuns: (
      input: OrchestrationRunListParameters,
    ) => Effect.Effect<OrchestrationRunListResult, NodeRuntimeError>;
    readonly listOrchestrationTasks: (
      input: OrchestrationTaskListParameters,
    ) => Effect.Effect<OrchestrationTaskListResult, NodeRuntimeError>;
    readonly listReceipts: (
      input: ReceiptListParameters,
    ) => Effect.Effect<ReceiptListResult, NodeRuntimeError>;
    readonly listSessionActivations: (
      status: "launching" | "queued" | "ready" | "recovering",
      limit: number,
    ) => Effect.Effect<readonly SessionRuntimeActivation[], NodeRuntimeError>;
    readonly listSessionEvents: (
      input: SessionEventsListParameters,
    ) => Effect.Effect<SessionEventsListResult, NodeRuntimeError>;
    readonly listSessions: (
      input: SessionListParameters,
      attention?: SessionListAttentionContext,
    ) => Effect.Effect<SessionListResult, NodeRuntimeError>;
    readonly listTerminalEvents: (
      input: TerminalEventsListParameters,
    ) => Effect.Effect<TerminalEventsListResult, NodeRuntimeError>;
    readonly listTerminals: (
      input: TerminalListParameters,
    ) => Effect.Effect<TerminalListResult, NodeRuntimeError>;
    /** The Node's browsers for the life of the caller's scope, receipted in this database. */
    readonly makeBrowserService: (
      input: Omit<BrowserServiceInput, "database" | "semaphore">,
    ) => Effect.Effect<BrowserService, never, Scope.Scope>;
    readonly makePortLeaseStore: (nodeEpoch: string) => PortLeaseStore;
    readonly makeProviderCredentialLeaseAuthority: (
      store: ProviderPoolStore,
    ) => ProviderCredentialLeaseAuthority;
    readonly markLiveTerminalMutationAttempted: (
      input: LiveTerminalMutationIdentity,
    ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
    readonly markTurnRunning: (input: {
      /** The activation's commands: an ordinary turn's start delivers the Session's pending handoff. */
      readonly isDeclaredCommand?: (text: string) => boolean;
      readonly nativeTurnId?: string;
      readonly runtimeTurnId: string;
      readonly turnId: string;
    }) => Effect.Effect<Turn, NodeRuntimeError>;
    readonly observationCommits: ObservationCommitSignal;
    readonly openOrchestrationQuestion: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationQuestionOpenParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<OrchestrationQuestionOpenResult, NodeRuntimeError>;
    readonly prepareLiveTerminalCreate: (input: {
      readonly parameters: LiveTerminalCreateParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<PreparedLiveTerminalCreate, NodeRuntimeError>;
    readonly prepareLiveTerminalNativeMutation: (
      input: Omit<LiveTerminalNativePreparation, "recordedAt">,
    ) => Effect.Effect<
      ReturnType<typeof prepareLiveTerminalNativeMutation>,
      NodeRuntimeError
    >;
    readonly prepareLiveTerminalRestart: (
      input: Omit<PrepareLiveTerminalRestartInput, "recordedAt">,
    ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
    readonly prepareTurnInterrupt: (input: {
      readonly actorId: string;
      readonly parameters: TurnInterruptParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<TurnInterruptResult, NodeRuntimeError>;
    readonly promoteTurn: (
      input: Parameters<typeof promoteQueuedTurn>[1],
    ) => Effect.Effect<PromotedTurn, NodeRuntimeError>;
    readonly queueSessionRestart: (
      activation: Pick<
        SessionRuntimeActivation,
        "sessionId" | "stopRevision" | "updatedAt"
      >,
    ) => Effect.Effect<boolean, NodeRuntimeError>;
    readonly readCodexIntegrationPlan: (
      planId: string,
    ) => Effect.Effect<
      CodexIntegrationPlanRecord | undefined,
      NodeRuntimeError
    >;
    readonly readEventJournalSnapshot: (
      identities: readonly {
        readonly aggregateId: string;
        readonly aggregateType: string;
      }[],
    ) => Effect.Effect<EventJournalSnapshot, NodeRuntimeError>;
    /** The completed turn a fork stops at; none when the Session has no such turn. */
    readonly readForkTurn: (
      input: Parameters<typeof readForkTurn>[1],
    ) => Effect.Effect<ReturnType<typeof readForkTurn>, NodeRuntimeError>;
    /** Where a running live Terminal stands for adoption; none for one that does not run. */
    readonly readLiveTerminalAdoptionPoint: (
      terminalId: string,
    ) => Effect.Effect<LiveTerminalAdoptionPoint | undefined, NodeRuntimeError>;
    readonly readLiveTerminalLaunchContext: (
      workspaceId: string,
    ) => Effect.Effect<LiveTerminalLaunchContext, NodeRuntimeError>;
    readonly readLiveTerminalSession: (
      terminalId: string,
    ) => Effect.Effect<
      ReturnType<typeof readLiveTerminalSession>,
      NodeRuntimeError
    >;
    /** What this Node says of taking one more Session of an executor; it writes nothing. */
    readonly readPlacement: (input: {
      readonly executor: string;
      readonly recordedAt: string;
    }) => Effect.Effect<ReturnType<typeof readPlacement>, NodeRuntimeError>;
    /** The settled turn a fork reruns, with its prompt; none when the Session has no such turn. */
    readonly readRerunTurn: (
      input: Parameters<typeof readRerunTurn>[1],
    ) => Effect.Effect<ReturnType<typeof readRerunTurn>, NodeRuntimeError>;
    readonly readSessionActivation: (
      sessionId: string,
    ) => Effect.Effect<SessionRuntimeActivation | undefined, NodeRuntimeError>;
    readonly readSessionAttachment: (
      sessionId: string,
      sha256: string,
    ) => Effect.Effect<PreparedTurnAttachment, NodeRuntimeError>;
    readonly readSessionContextBreakdown?: (
      sessionId: string,
    ) => Effect.Effect<SessionContextBreakdown | undefined, NodeRuntimeError>;
    /** What a create that names no selection takes: the Project of a directory and the person's last-used executor there. */
    readonly readSessionDefaults: (
      input: Parameters<typeof readSessionDefaults>[1],
    ) => Effect.Effect<
      ReturnType<typeof readSessionDefaults>,
      NodeRuntimeError
    >;
    /** The harness version the Session's runtime last reported, if it reported one. */
    readonly readSessionHarnessVersion: (
      sessionId: string,
    ) => Effect.Effect<string | undefined, NodeRuntimeError>;
    readonly readSessionIdentity: (
      sessionId: string,
    ) => Effect.Effect<PersistedSessionIdentity, NodeRuntimeError>;
    readonly readSessionRestartHandoff: (
      input: Parameters<typeof readSessionRestartHandoff>[1],
    ) => Effect.Effect<
      ReturnType<typeof readSessionRestartHandoff>,
      NodeRuntimeError
    >;
    readonly readSessionRuntimeSettings: (sessionId: string) => Effect.Effect<
      {
        readonly executor?: Session["executor"];
        readonly revision: string;
        readonly useDefaultEffort?: true;
      },
      NodeRuntimeError
    >;
    /** The Session's current stop revision; an activation attempt holds the one it read. */
    readonly readSessionStopRevision: (
      sessionId: string,
    ) => Effect.Effect<string | undefined, NodeRuntimeError>;
    /** The folder the Session's last activation runs in: its worktree or its Workspace's checkout. */
    readonly readSessionWorkingDirectory: (
      sessionId: string,
    ) => Effect.Effect<string | undefined, NodeRuntimeError>;
    /** The files of a turn, as the executor takes them. */
    readonly readTurnAttachments: (
      turnId: string,
    ) => Effect.Effect<readonly TurnAttachmentContent[], NodeRuntimeError>;
    readonly readTurnInterrupt: (
      commandId: string,
    ) => Effect.Effect<TurnInterruptCommand, NodeRuntimeError>;
    readonly readTurnQueue: (
      sessionId: string,
    ) => Effect.Effect<TurnQueueListResult, NodeRuntimeError>;
    readonly reconcileInFlightTurns: () => Effect.Effect<
      number,
      NodeRuntimeError
    >;
    readonly reconcileLiveTerminalControllerPolicy: (input: {
      readonly terminalGeneration: number;
      readonly terminalId: string;
    }) => Effect.Effect<void, NodeRuntimeError>;
    readonly recordLiveTerminalNativeOutcomeUnknown: (input: {
      readonly commandId: string;
      readonly failure?: LiveTerminalFailure;
      readonly reason:
        | "deadline_exceeded"
        | "host_failed"
        | "interrupted"
        | "native_acknowledgement_lost"
        | "transport_failed";
      readonly requestDigest: string;
      readonly settlement?: {
        readonly cleanup: "known_identity_members_complete" | "unknown";
        readonly exit:
          | { readonly code: null | number; readonly signal: null | string }
          | { readonly failed: true };
      };
    }) => Effect.Effect<LiveTerminalMutationOutcomeUnknown, NodeRuntimeError>;
    readonly recordLiveTerminalProcessSettlement: (
      input: Omit<LiveTerminalProcessSettlement, "recordedAt">,
    ) => Effect.Effect<
      ReturnType<typeof readLiveTerminalSession>,
      NodeRuntimeError
    >;
    readonly recordLiveTerminalRestartSourceCleanup: (
      input: LiveTerminalMutationIdentity & {
        readonly acknowledgementDigest: string;
      },
    ) => Effect.Effect<LiveTerminalMutationRecord, NodeRuntimeError>;
    /** Records, or with none clears, the synced Skills a Session's launch got and skipped. */
    readonly recordSyncedSkills: (
      sessionId: string,
      syncedSkills?: Session["syncedSkills"],
    ) => Effect.Effect<void, NodeRuntimeError>;
    /** Records one compaction the harness reported for a running turn as `turn.compacted`. */
    readonly recordTurnCompaction: (
      input: TurnCompactionRecord,
    ) => Effect.Effect<boolean, NodeRuntimeError>;
    /** Names, ID prefixes and folders resolved to exact IDs. */
    readonly references: ReferenceStore;
    readonly release: Effect.Effect<void, NodeRuntimeError>;
    readonly releaseLiveTerminalController: (input: {
      readonly parameters: LiveTerminalControllerReleaseParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<LiveTerminalControllerReleaseResult, NodeRuntimeError>;
    /** The remote Nodes this Node installed over SSH (S14). */
    readonly remoteNodes: RemoteNodeStore;
    readonly replyOrchestrationQuestion: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationQuestionReplyParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<OrchestrationQuestionReplyResult, NodeRuntimeError>;
    readonly requestLiveTerminalController: (input: {
      readonly parameters: LiveTerminalControllerRequestParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<LiveTerminalControllerRequestResult, NodeRuntimeError>;
    /** Fails with the error a fork's or switch's successor would meet at its create or start; it writes nothing. */
    readonly requireSuccessorStart: (input: {
      readonly executor: SuccessorExecutor;
      readonly recordedAt: string;
    }) => Effect.Effect<void, NodeRuntimeError>;
    /**
     * Queues a resume note behind each Session whose turn a stop cut at or
     * after `since`, within `limit` automatic resumes per Session in a rolling
     * hour.
     */
    readonly resumeCutSessions: AutoResumeOperation;
    /** The Run ledger over executor Sessions (S19). */
    readonly runLedger: RunLedgerStore;
    /** Secret requests and the record that a person set a value, never the value (SEC). */
    readonly searchSessions: (
      input: SessionSearchParameters,
    ) => Effect.Effect<SessionSearchResult, NodeRuntimeError>;
    readonly secretRecords: SecretRecords;
    readonly sendTurn: (input: {
      readonly actorId: string;
      /** With `delivery: "now"`: interrupt the turn found running. */
      readonly interruptRunning?: boolean;
      readonly parameters: TurnSendParameters;
      readonly requestDigest: string;
      /** The send's wake proof, fenced by this stop revision. */
      readonly resumeStopRevision?: string;
      /** A declared command line: a successor keeps its source's turns for the next message. */
      readonly runsCommand?: boolean;
    }) => Effect.Effect<TurnSendResult, NodeRuntimeError>;
    /** Coding Session worktrees: source, setup, archive and pruning. */
    readonly sessionWorktrees: SessionWorktreeStore;
    /**
     * Records, or with no failure clears, why a recovering Session stopped
     * retrying, in the recovery cycle of `activation`.
     */
    readonly setRecoveryExhausted: (
      activation: Pick<SessionRuntimeActivation, "sessionId" | "updatedAt">,
      failure?: FailureDetail,
    ) => Effect.Effect<void, NodeRuntimeError>;
    readonly settleCodexIntegrationRevocation: (input: {
      readonly commandId: string;
      readonly outcome: "cleanup_unknown" | "revoked";
      readonly requestDigest: string;
    }) => Effect.Effect<
      {
        readonly authorization: AuthorizationProjection;
        readonly delivery: "duplicate" | "new";
        readonly recordedAt: string;
        readonly remainingUnsettledPermits: number;
      },
      NodeRuntimeError
    >;
    readonly settleOrchestrationDispatchTerminal: (input: {
      readonly actorId: string;
      readonly parameters: OrchestrationDispatchSettleTerminalParameters;
      readonly requestDigest: string;
    }) => Effect.Effect<
      OrchestrationDispatchSettleTerminalResult,
      NodeRuntimeError
    >;
    readonly settleRuntimeTurnInterrupt: (
      turnId: string,
    ) => Effect.Effect<TurnInterruptRuntimeSettlement, NodeRuntimeError>;
    readonly settleTurnInterrupt: (
      commandId: string,
    ) => Effect.Effect<TurnInterruptCommand, NodeRuntimeError>;
    /** Records or clears what the harness reported about a running turn. */
    readonly setTurnSignal: (
      input: TurnSignalChange & { readonly turnId: string },
    ) => Effect.Effect<boolean, NodeRuntimeError>;
    readonly showCodexIntegrationAuthorization: () => Effect.Effect<
      | undefined
      | {
          readonly activeUnsettledPermits: number;
          readonly authorization: AuthorizationProjection;
          readonly revokingUnsettledPermits: number;
        },
      NodeRuntimeError
    >;
    readonly showLiveTerminalControllerRequest: (
      parameters: LiveTerminalControllerRequestShowParameters,
    ) => Effect.Effect<
      LiveTerminalControllerRequestShowResult,
      NodeRuntimeError
    >;
    readonly showOrchestrationDispatch: (
      input: OrchestrationDispatchShowParameters,
    ) => Effect.Effect<OrchestrationDispatchShowResult, NodeRuntimeError>;
    readonly showOrchestrationRun: (
      runId: string,
    ) => Effect.Effect<OrchestrationRunShowResult, NodeRuntimeError>;
    readonly showOrchestrationTask: (
      input: OrchestrationTaskShowParameters,
    ) => Effect.Effect<OrchestrationTaskShowResult, NodeRuntimeError>;
    readonly showSession: (
      sessionId: string,
    ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
    readonly showTerminal: (
      terminalId: string,
    ) => Effect.Effect<TerminalShowResult, NodeRuntimeError>;
    readonly showTurn: (
      turnId: string,
    ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
    readonly startSession: (input: {
      readonly actorId: string;
      readonly parameters: SessionStartParameters;
      readonly provider?: SessionPiProviderSelection;
      readonly requestDigest: string;
    }) => Effect.Effect<SessionStartResult, NodeRuntimeError>;
    /** A Project's allow, ask and deny rules for its agents' tools. */
    readonly toolRules: ToolRulesService;
    /** What `turn.send` accepts as attachments; read once at acquisition. */
    readonly turnAttachmentLimits?: TurnAttachmentLimits;
    readonly webhookEngineStore: WebhookEngineStore;
  };

type NodeSqliteRuntime = readonly [database: typeof DatabaseSync];

const loadSqliteModule = Effect.tryPromise({
  catch: (error) =>
    asNodeRuntimeError(
      error,
      "storage_corrupt",
      "The Maia database runtime could not be loaded.",
    ),
  try: () => import("node:sqlite"),
}).pipe(
  Effect.map((sqlite) => [sqlite.DatabaseSync] satisfies NodeSqliteRuntime),
);

const makeOpenDatabase =
  (load: Effect.Effect<NodeSqliteRuntime, NodeRuntimeError>) =>
  (path: string) =>
    load.pipe(
      Effect.flatMap(([databaseConstructor]) =>
        Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_corrupt",
              "The Maia database could not be opened.",
            ),
          try: () =>
            new databaseConstructor(path, {
              allowExtension: false,
              enableDoubleQuotedStringLiterals: false,
              enableForeignKeyConstraints: true,
            }),
        }),
      ),
    );

const configureAndInspect = (database: DatabaseSync) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The Maia database could not be configured or inspected.",
      ),
    try: () => {
      configureDatabase(database);
      verifyIntegrity(database);
      return readPragmaNumber(database, "PRAGMA user_version");
    },
  });

/**
 * Refuses data this build cannot use before the writable open, so a newer,
 * diverged or unreadable database keeps its bytes, permissions, journal mode
 * and log: the check reads through its own connection that cannot write,
 * before `configureDatabase`, the backup, the permission change and the
 * instance's other first steps.
 */
const requireCompatibleStorage = (
  databasePath: string,
  targetVersion: number,
) =>
  inspectDatabaseFile(databasePath, targetVersion).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.flatMap(({ schemaVersion, verdict }) => {
      if (verdict === "unreadable") {
        return Effect.fail(
          asNodeRuntimeError(
            undefined,
            "storage_corrupt",
            "The Maia database could not be read before opening it.",
          ),
        );
      }
      return verdict === "newer" || verdict === "diverged"
        ? Effect.fail(
            makeStorageIncompatibleError({
              databaseSchemaVersion: schemaVersion ?? 0,
              reason: verdict,
              supportedSchemaVersion: targetVersion,
            }),
          )
        : Effect.void;
    }),
  );

type MigrationBackupInput = {
  readonly currentVersion: number;
  readonly database: DatabaseSync;
  readonly paths: ResolvedProfilePaths;
  /** The coordination store has migrations to apply at this start. */
  readonly storeMigrates: boolean;
  readonly targetVersion: number;
};

/** A Node opens and migrates the coordination store at the latest schema alone. */
const storeMigrates = (database: DatabaseSync, targetVersion: number) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The coordination store's migration history could not be read.",
      ),
    try: () =>
      targetVersion === LATEST_SCHEMA_VERSION &&
      coordinationStoreHistory(storeConnection(database)) === "migrates",
  });

const backUpIfRequired = (input: MigrationBackupInput) =>
  input.currentVersion > 0 &&
  (input.currentVersion < input.targetVersion || input.storeMigrates)
    ? Effect.tryPromise({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia database migration backup could not be created.",
          ),
        try: () =>
          createMigrationBackup(
            input.database,
            input.paths,
            input.currentVersion,
          ),
      })
    : Effect.void;

const scrubBackupsIfPending = (
  database: DatabaseSync,
  paths: ResolvedProfilePaths,
) =>
  scrubMigrationBackups(database, paths).pipe(
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The terminal output could not be scrubbed from the Maia migration backups. The next start retries.",
      ),
    ),
  );

const migrateAndVerify = (
  database: DatabaseSync,
  targetVersion: number,
  appliedAt: string,
) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_corrupt",
        "The Maia database migration could not be applied.",
      ),
    try: () => {
      applyMigrations(database, targetVersion, appliedAt);
      rewriteIfScrubPending(database);
      verifyIntegrity(database);
      if (readPragmaString(database, "PRAGMA journal_mode") !== "wal") {
        throw new TypeError(
          "The Maia database did not enter WAL journal mode.",
        );
      }
      if (readSchemaTag(database) !== schemaTagForVersion(targetVersion)) {
        throw new TypeError("The Maia database schema tag is invalid.");
      }
    },
  });

const makeCommit = (database: DatabaseSync, semaphore: Semaphore.Semaphore) =>
  Effect.fn("NodeDatabase.commit")(function* (
    input: PersistedCommand,
  ): Effect.fn.Return<PersistedCommandResult, NodeRuntimeError> {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* semaphore.withPermit(
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia command could not be persisted.",
          ),
        try: () => commitCommand(database, input, recordedAt),
      }),
    );
  });

const makeObservationRecordReader = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.listObservationRecords")(
    (input: { readonly afterCursor: string; readonly limit: number }) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia observation page could not be read.",
          ),
        try: () => listObservationRecords(database, input),
      }),
  );

const makeEventJournalSnapshotReader = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.readEventJournalSnapshot")(
    (
      identities: readonly {
        readonly aggregateId: string;
        readonly aggregateType: string;
      }[],
    ) =>
      semaphore.withPermit(
        Effect.try({
          catch: (error) =>
            asNodeRuntimeError(
              error,
              "storage_failed",
              "The Maia event-journal snapshot could not be read.",
            ),
          try: () => readEventJournalSnapshot(database, identities),
        }),
      ),
  );

const makeCommandReader = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.findCommand")(
    (input: {
      readonly actorId: string;
      readonly commandId: string;
      readonly method: string;
      readonly requestDigest: string;
    }) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The Maia command receipt could not be read.",
          ),
        try: () => findPersistedCommand(database, input),
      }),
  );

const makeReceiptLister = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.listReceipts")((input: ReceiptListParameters) =>
    Effect.try({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "storage_failed",
          "The Maia command receipt page could not be read.",
        ),
      try: () => listPersistedReceipts(database, input),
    }),
  );

const readOldestEventCursor = (database: DatabaseSync) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia event journal bounds could not be read.",
      ),
    try: () =>
      readEventJournalSnapshot(database, []).oldestAvailableEventCursor,
  });

/** The receipt of a command ID; a denied bot proposal's command ID, which never runs, gives the person's decision. */
const readReceipt = (database: DatabaseSync, commandId: string) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia command receipt could not be read.",
      ),
    try: () => {
      const persisted = getPersistedCommand(database, commandId);
      return persisted === undefined
        ? deniedProposalDecision(database, commandId)
        : { commandId, result: withProposer(database, persisted) };
    },
  });

const makeReceiptReader = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.getReceipt")(function* (commandId: string) {
    const found = yield* readReceipt(database, commandId);
    if (found === undefined) return yield* Effect.fail(receiptNotFound());
    const oldestEventCursor = yield* readOldestEventCursor(database);
    return yield* Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted command receipt result is invalid.",
        ),
      try: () =>
        receiptResultFromCommand(
          found.commandId,
          found.result,
          oldestEventCursor,
        ),
    });
  });

const wrapSessionRead = <TValue>(
  operation: () => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia session store could not be read.",
      ),
    try: operation,
  });

const writeSession = <TValue>(
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.gen(function* () {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    return yield* Effect.try({
      catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
      try: () => operation(recordedAt),
    });
  });

const withSessionWrite = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(writeSession(message, operation));

type SessionActivationOperations = Pick<
  NodeDatabaseResource,
  | "claimQueuedSessionActivation"
  | "claimReadySessionRecovery"
  | "claimSessionRecoveryAfterExit"
  | "claimSessionToolRefresh"
  | "completeSessionActivation"
  | "failSessionActivation"
  | "failSessionActivationRejectingTurns"
  | "listSessionActivations"
  | "queueSessionRestart"
  | "readSessionActivation"
  | "readSessionHarnessVersion"
  | "readSessionRestartHandoff"
  | "readSessionStopRevision"
  | "readSessionWorkingDirectory"
  | "recordSyncedSkills"
  | "setRecoveryExhausted"
>;

type SessionActivationMutationOperations = Omit<
  SessionActivationOperations,
  | "listSessionActivations"
  | "readSessionActivation"
  | "readSessionHarnessVersion"
  | "readSessionRestartHandoff"
  | "readSessionStopRevision"
  | "readSessionWorkingDirectory"
>;

/** What the recovery of a Session whose agent process ended decided. */
export type RecoveryAfterExit = {
  /** The cut turns that continue as themselves, now queued. */
  readonly continued: readonly string[];
  readonly outcomes: readonly AutoResumeOutcome[];
};

/** A cut turn that continues waits in its queue with its note. */
const queuedAgain = (database: DatabaseSync, turnId: string): boolean =>
  database
    .prepare(
      `SELECT 1 AS found FROM session_turns
       WHERE turn_id = ? AND state = 'queued' AND resume_text IS NOT NULL`,
    )
    .get(turnId) !== undefined;

const recoverAfterExit = (
  database: DatabaseSync,
  input: { limit: number; recordedAt: string; sessionId: string },
): RecoveryAfterExit => {
  const outcomes = claimRecoveryAfterExit(database, {
    continueCut: () =>
      queueResumesAfterAgentExit(
        database,
        input,
        resumeWritersOf(database, input.recordedAt),
      ),
    recordedAt: input.recordedAt,
    sessionId: input.sessionId,
  });
  return {
    continued: outcomes
      .map(({ turnId }) => turnId)
      .filter((turnId) => queuedAgain(database, turnId)),
    outcomes,
  };
};

const makeSessionRecoveryAfterExitOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "claimSessionRecoveryAfterExit"
> => ({
  claimSessionRecoveryAfterExit: ({ limit, sessionId }) =>
    withSessionWrite(
      semaphore,
      "The session recovery could not be claimed.",
      (recordedAt) =>
        recoverAfterExit(database, { limit, recordedAt, sessionId }),
    ),
});

const makeSessionActivationClaimOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  | "claimQueuedSessionActivation"
  | "claimReadySessionRecovery"
  | "queueSessionRestart"
> => ({
  claimQueuedSessionActivation: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The session activation could not be claimed.",
      (recordedAt) =>
        claimQueuedSessionActivation(database, sessionId, recordedAt),
    ),
  claimReadySessionRecovery: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The session recovery could not be claimed.",
      (recordedAt) =>
        claimReadySessionRecovery(database, sessionId, recordedAt),
    ),
  queueSessionRestart: (activation) =>
    withSessionWrite(
      semaphore,
      "The Session restart could not be queued.",
      (recordedAt) => queueSessionRestart(database, activation, recordedAt),
    ),
});

const makeSyncedSkillsOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "recordSyncedSkills"> => ({
  recordSyncedSkills: (sessionId, syncedSkills) =>
    withSessionWrite(
      semaphore,
      "The Session's synced Skills could not be recorded.",
      (recordedAt) => {
        recordSyncedSkills(database, {
          recordedAt,
          sessionId,
          ...(syncedSkills === undefined ? {} : { syncedSkills }),
        });
      },
    ),
});

const makeSessionToolRefresh = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "claimSessionToolRefresh"> => ({
  claimSessionToolRefresh: (sessionId, refresh) =>
    withSessionWrite(
      semaphore,
      "The Session tool refresh could not be claimed.",
      (recordedAt) =>
        claimSessionToolRefresh(database, sessionId, {
          ...refresh,
          recordedAt,
        }),
    ),
});

const makeSessionRecoveryOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionActivationOperations, "setRecoveryExhausted"> => ({
  setRecoveryExhausted: (activation, failure) =>
    withSessionWrite(
      semaphore,
      "The session recovery reason could not be recorded.",
      (recordedAt) => {
        setRecoveryExhausted({
          activation,
          database,
          ...(failure === undefined ? {} : { failure }),
          recordedAt,
        });
      },
    ),
});

/** Fails the activation unless a later stop replaced its attempt; answers whether it did. */
const failCurrentActivation = (
  database: DatabaseSync,
  input: Parameters<typeof failSessionActivation>[1],
  recordedAt: string,
): boolean => {
  if (isStaleActivationAttempt(database, input.sessionId, input.stopRevision))
    return false;
  failSessionActivation(database, input, recordedAt);
  return true;
};

const makeSessionActivationCompletionOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "completeSessionActivation" | "failSessionActivation"
> => ({
  completeSessionActivation: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation could not be completed.",
      (recordedAt) => {
        completeSessionActivation(database, input, recordedAt);
      },
    ),
  failSessionActivation: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation failure could not be persisted.",
      (recordedAt) => failCurrentActivation(database, input, recordedAt),
    ),
});

const makeSessionActivationRejectionOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionActivationMutationOperations,
  "failSessionActivationRejectingTurns"
> => ({
  failSessionActivationRejectingTurns: (input) =>
    withSessionWrite(
      semaphore,
      "The session activation failure could not be persisted.",
      (recordedAt) => {
        failSessionActivationRejectingTurns(database, input, recordedAt);
      },
    ),
});

const makeSessionActivationReadOperations = (database: DatabaseSync) => ({
  readSessionActivation: (sessionId: string) =>
    wrapSessionRead(() => readSessionActivation(database, sessionId)),
  readSessionWorkingDirectory: (sessionId: string) =>
    wrapSessionRead(
      () => readSessionActivation(database, sessionId)?.workingDirectory,
    ),
});

const makeSessionActivationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionActivationOperations => ({
  ...makeSessionActivationClaimOperations(database, semaphore),
  ...makeSessionRecoveryAfterExitOperation(database, semaphore),
  ...makeSessionActivationCompletionOperations(database, semaphore),
  ...makeSessionActivationRejectionOperation(database, semaphore),
  ...makeSessionRecoveryOperations(database, semaphore),
  ...makeSessionToolRefresh(database, semaphore),
  ...makeSyncedSkillsOperation(database, semaphore),
  ...makeSessionActivationReadOperations(database),
  listSessionActivations: (status, limit) =>
    wrapSessionRead(() => listSessionActivations(database, status, limit)),
  readSessionHarnessVersion: (sessionId) =>
    wrapSessionRead(
      () => readSessionActivation(database, sessionId)?.executableVersion,
    ),
  readSessionRestartHandoff: (input) =>
    wrapSessionRead(() =>
      readSessionRestartHandoff(
        database,
        input,
        (turnId) => showTurn(database, turnId).turn,
      ),
    ),
  readSessionStopRevision: (sessionId) =>
    wrapSessionRead(() => readSessionStopRevision(database, sessionId)),
});

type SessionTurnLifecycleOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeTurnInterrupt"
  | "claimNextQueuedTurn"
  | "claimPreparedTurnInterrupt"
  | "completeTurn"
  | "failPendingSessionTurns"
  | "failPendingSessionTurnsForRepositoryChange"
  | "failTurn"
  | "fenceTurnInterruptUnknown"
  | "interruptTurn"
  | "markTurnRunning"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "reconcileInFlightTurns"
  | "recordTurnCompaction"
  | "resumeCutSessions"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
  | "setTurnSignal"
>;

const noTurn: ReturnType<typeof claimNextQueuedTurn> = undefined;

/** Reads the refusal after taking the lock, so a claim that waited for the lock obeys it. */
const makeClaimNextTurn =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): SessionTurnLifecycleOperations["claimNextQueuedTurn"] =>
  (sessionId, refuseWhen = Effect.succeed(false), adoptedTurnId) =>
    semaphore.withPermit(
      refuseWhen.pipe(
        Effect.flatMap((refused) =>
          refused
            ? Effect.succeed(noTurn)
            : writeSession(
                "The queued turn could not be claimed.",
                (recordedAt) =>
                  adoptedTurnId === undefined
                    ? claimNextQueuedTurn(database, sessionId, recordedAt)
                    : claimAdoptedQueuedTurn(database, sessionId, {
                        adoptedTurnId,
                        recordedAt,
                      }),
              ),
        ),
      ),
    );

const makeTurnDispatchOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "claimNextQueuedTurn" | "markTurnRunning" | "reconcileInFlightTurns"
> => ({
  claimNextQueuedTurn: makeClaimNextTurn(database, semaphore),
  markTurnRunning: ({ isDeclaredCommand, ...input }) =>
    withSessionWrite(
      semaphore,
      "The running turn could not be persisted.",
      (recordedAt) =>
        // An ordinary turn's start delivers the Session's pending handoff, in one commit.
        inImmediateTransaction(database, () => {
          const turn = markTurnRunning(database, input, recordedAt);
          if (isDeclaredCommand?.(turn.input.text) === false)
            acknowledgeHandoff(database, turn.sessionId);
          return turn;
        }),
    ),
  reconcileInFlightTurns: () =>
    withSessionWrite(
      semaphore,
      "The in-flight turns could not be reconciled.",
      (recordedAt) =>
        reconcileInFlightTurns(database, recordedAt) +
        reconcileInFlightTurnInterrupts(database, recordedAt),
    ),
});

/** An automatic resume is a turn the Node sends as itself. */
const sendResumeAsNode =
  (database: DatabaseSync, recordedAt: string): ResumeSender =>
  ({ commandId, expectedRevision, first, sessionId, text }) => {
    const parameters = {
      commandId,
      // `now` puts the note first in the queue; with no turn running it interrupts nothing.
      ...(first ? { delivery: "now" as const } : {}),
      expectedRevision,
      input: { text, type: "text" as const },
      sessionId,
    };
    return sendTurn(
      database,
      {
        actorId: AUTO_RESUME_ACTOR_ID,
        parameters,
        requestDigest: turnSendRequestDigest(parameters),
      },
      recordedAt,
    ).turn.id;
  };

/** How an automatic resume writes, as the Node: the cut turn continues as itself; a settled one gets a note turn. */
const resumeWritersOf = (
  database: DatabaseSync,
  recordedAt: string,
): ResumeWriters => ({
  continueTurn: ({ sessionId, text, turnId }) => {
    requireContinuableSession(database, {
      actorId: AUTO_RESUME_ACTOR_ID,
      recordedAt,
      sessionId,
    });
    continueCutTurn(database, { text, turnId }, recordedAt);
  },
  rewriteNote: (input) => rewriteResumeText(database, input),
  send: sendResumeAsNode(database, recordedAt),
});

const makeTurnResumeOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "resumeCutSessions"> => ({
  resumeCutSessions: (input) =>
    withSessionWrite(
      semaphore,
      "The automatic resumes could not be persisted.",
      (recordedAt) =>
        queueResumesAfterStop(
          database,
          { ...input, recordedAt },
          resumeWritersOf(database, recordedAt),
        ),
    ),
});

const makeTurnSignalOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "recordTurnCompaction" | "setTurnSignal"
> => ({
  recordTurnCompaction: (input) =>
    withSessionWrite(
      semaphore,
      "The turn compaction could not be persisted.",
      (recordedAt) => recordTurnCompaction(database, input, recordedAt),
    ),
  setTurnSignal: (input) =>
    withSessionWrite(
      semaphore,
      "The turn signal could not be persisted.",
      (recordedAt) => setTurnSignal(database, input, recordedAt),
    ),
});

const makePendingTurnFailureOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "failPendingSessionTurns" | "failPendingSessionTurnsForRepositoryChange"
> => ({
  failPendingSessionTurns: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The failed session turns could not be reconciled.",
      (recordedAt) => failPendingSessionTurns(database, sessionId, recordedAt),
    ),
  failPendingSessionTurnsForRepositoryChange: (sessionId) =>
    withSessionWrite(
      semaphore,
      "The repository-changed session turns could not be reconciled.",
      (recordedAt) =>
        failPendingSessionTurnsForRepositoryChange(
          database,
          sessionId,
          recordedAt,
        ),
    ),
});

const makeTurnFailureOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "failTurn"> => ({
  failTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The failed turn outcome could not be persisted.",
      (recordedAt) => failTurn(database, input, recordedAt),
    ),
});

const makeTurnCompletionOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "completeTurn" | "interruptTurn"> => ({
  completeTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The completed turn could not be persisted.",
      (recordedAt) => completeTurn(database, input, recordedAt),
    ),
  interruptTurn: (turnId) =>
    withSessionWrite(
      semaphore,
      "The interrupted turn outcome could not be persisted.",
      (recordedAt) => interruptTurn(database, turnId, recordedAt),
    ),
});

const makeTurnInterruptPrepareOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "prepareTurnInterrupt" | "readTurnInterrupt"
> => ({
  prepareTurnInterrupt: Effect.fn("Turn.interrupt")(function* (input) {
    return yield* withSessionWrite(
      semaphore,
      "The Maia turn interrupt could not be persisted.",
      (recordedAt) => prepareTurnInterrupt(database, input, recordedAt),
    );
  }),
  readTurnInterrupt: Effect.fn("Turn.interrupt.read")(function* (commandId) {
    return yield* wrapSessionRead(() => readTurnInterrupt(database, commandId));
  }),
});

const makeTurnInterruptClaimOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  "acknowledgeTurnInterrupt" | "claimPreparedTurnInterrupt"
> => ({
  acknowledgeTurnInterrupt: Effect.fn("Turn.interrupt.acknowledge")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt acknowledgement could not be persisted.",
        (recordedAt) =>
          acknowledgeTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
  claimPreparedTurnInterrupt: Effect.fn("Turn.interrupt.claim")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be claimed.",
        (recordedAt) =>
          claimPreparedTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptFenceOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "fenceTurnInterruptUnknown"> => ({
  fenceTurnInterruptUnknown: Effect.fn("Turn.interrupt.fenceUnknown")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be fenced.",
        (recordedAt) =>
          fenceTurnInterruptUnknown(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptRuntimeSettleOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "settleRuntimeTurnInterrupt"> => ({
  settleRuntimeTurnInterrupt: Effect.fn("Turn.interrupt.settleRuntime")(
    function* (turnId) {
      return yield* withSessionWrite(
        semaphore,
        "The runtime turn interrupt could not be settled.",
        (recordedAt) =>
          settleRuntimeTurnInterrupt(database, turnId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptCommandSettleOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<SessionTurnLifecycleOperations, "settleTurnInterrupt"> => ({
  settleTurnInterrupt: Effect.fn("Turn.interrupt.settle")(
    function* (commandId) {
      return yield* withSessionWrite(
        semaphore,
        "The turn interrupt could not be settled.",
        (recordedAt) => settleTurnInterrupt(database, commandId, recordedAt),
      );
    },
  ),
});

const makeTurnInterruptSettleOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  | "fenceTurnInterruptUnknown"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptFenceOperation(database, semaphore),
  ...makeTurnInterruptRuntimeSettleOperation(database, semaphore),
  ...makeTurnInterruptCommandSettleOperation(database, semaphore),
});

const makeTurnInterruptProgressOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptClaimOperations(database, semaphore),
  ...makeTurnInterruptSettleOperations(database, semaphore),
});

const makeTurnInterruptOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  SessionTurnLifecycleOperations,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "fenceTurnInterruptUnknown"
  | "prepareTurnInterrupt"
  | "readTurnInterrupt"
  | "settleRuntimeTurnInterrupt"
  | "settleTurnInterrupt"
> => ({
  ...makeTurnInterruptPrepareOperations(database, semaphore),
  ...makeTurnInterruptProgressOperations(database, semaphore),
});

const makeSessionTurnLifecycleOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): SessionTurnLifecycleOperations => ({
  ...makeTurnDispatchOperations(database, semaphore),
  ...makeTurnResumeOperation(database, semaphore),
  ...makeTurnSignalOperations(database, semaphore),
  ...makeTurnCompletionOperations(database, semaphore),
  ...makeTurnInterruptOperations(database, semaphore),
  ...makePendingTurnFailureOperations(database, semaphore),
  ...makeTurnFailureOperation(database, semaphore),
});

type SessionLedgerOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeSessionDelivery"
  | "checkSessionInbox"
  | "checkTurnSend"
  | "createSession"
  | "findSessionGrantRefusal"
  | "findSessionHold"
  | "listCompletedTurns"
  | "listManagedPiHistory"
  | "listSessionEvents"
  | "listSessions"
  | "readForkTurn"
  | "readPlacement"
  | "readRerunTurn"
  | "readSessionAttachment"
  | "readSessionContextBreakdown"
  | "readSessionDefaults"
  | "readSessionIdentity"
  | "readSessionRuntimeSettings"
  | "requireSuccessorStart"
  | "searchSessions"
  | "sendSessionMessage"
  | "sendTurn"
  | "showSession"
  | "showTurn"
  | "startSession"
>;

const makeSessionLedgerReadOperations = (database: DatabaseSync) => ({
  findSessionGrantRefusal: (sessionId: string) =>
    wrapSessionRead(() => findSessionGrantRefusal(database, sessionId)),
  findSessionHold: (sessionId: string) =>
    wrapSessionRead(() => findSessionHold(database, sessionId)),
  listCompletedTurns: (input: Parameters<typeof listCompletedTurns>[1]) =>
    wrapSessionRead(() => listCompletedTurns(database, input)),
  listManagedPiHistory: (sessionId: string) =>
    wrapSessionRead(() => listManagedPiHistory(database, sessionId)),
  listSessionEvents: (input: SessionEventsListParameters) =>
    wrapSessionRead(() => listSessionEvents(database, input)),
  listSessions: (
    input: SessionListParameters,
    attention?: SessionListAttentionContext,
  ) => wrapSessionRead(() => listSessions(database, input, attention)),
  readForkTurn: (input: Parameters<typeof readForkTurn>[1]) =>
    wrapSessionRead(() => readForkTurn(database, input)),
  readRerunTurn: (input: Parameters<typeof readRerunTurn>[1]) =>
    wrapSessionRead(() => readRerunTurn(database, input)),
  readSessionDefaults: (input: Parameters<typeof readSessionDefaults>[1]) =>
    wrapSessionRead(() => readSessionDefaults(database, input)),
  readSessionIdentity: (sessionId: string) =>
    wrapSessionRead(() =>
      sessionRuntimeProfile(readSession(database, sessionId)),
    ),
  showSession: (sessionId: string) =>
    wrapSessionRead(() => showSession(database, sessionId)),
  showTurn: (turnId: string) =>
    wrapSessionRead(() => showTurn(database, turnId)),
});

/** A file a turn of the Session carried, by the digest of its bytes (HTML-ATTACH). */
const makeSessionAttachmentOperations = (database: DatabaseSync) => ({
  readSessionAttachment: (sessionId: string, sha256: string) =>
    wrapSessionRead(() => readSessionAttachment(database, sessionId, sha256)),
  readSessionContextBreakdown: (sessionId: string) =>
    wrapSessionRead(() => readSessionContextBreakdown(database, sessionId)),
});

/** The full-text search over Session titles and turn text (THREAD-SEARCH). */
const makeSessionSearchOperations = (database: DatabaseSync) => ({
  searchSessions: (input: SessionSearchParameters) =>
    wrapSessionRead(() => searchSessions(database, input)),
});

/** What the Node reads once at acquisition and the Session operations apply. */
type SessionSettings = {
  readonly attachmentLimits: TurnAttachmentLimits;
  readonly autoResumeLimit: number;
  readonly caps: AdmissionCaps;
};

const readSessionSettings = Effect.all({
  attachmentLimits: readTurnAttachmentLimits,
  autoResumeLimit: readAutoResumeLimit,
  caps: readAdmissionCaps,
});

const makeSessionStartOperation =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["startSession"] =>
  (input) =>
    withSessionWrite(
      semaphore,
      "The Maia session start could not be persisted.",
      (recordedAt) =>
        startSession(
          database,
          { ...input, maximumActiveSessions: caps.maximumActiveSessions },
          recordedAt,
        ),
    );

const makeSessionPlacementOperation =
  (
    database: DatabaseSync,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["readPlacement"] =>
  (input) =>
    wrapSessionRead(() =>
      readPlacement(database, {
        ...input,
        maximumActiveSessions: caps.maximumActiveSessions,
      }),
    );

const makeSuccessorStartCheck =
  (
    database: DatabaseSync,
    caps: AdmissionCaps,
  ): SessionLedgerOperations["requireSuccessorStart"] =>
  (input) =>
    wrapSessionRead(() => {
      requireSuccessorStart(database, {
        ...input,
        maximumActiveSessions: caps.maximumActiveSessions,
      });
    });

const makeTurnSendCheck =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): NodeDatabaseResource["checkTurnSend"] =>
  (parameters, resumeStopRevision, usageLimitTurnId) =>
    withSessionWrite(
      semaphore,
      "The Maia turn could not be checked.",
      (recordedAt) => {
        checkTurnSend(
          database,
          { parameters, resumeStopRevision, usageLimitTurnId },
          recordedAt,
        );
      },
    );

const makeSessionLedgerOperations: (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => SessionLedgerOperations = (
  database,
  semaphore,
  { attachmentLimits, caps },
) => ({
  ...makeSessionMailboxDatabaseOperations(database, semaphore),
  ...makeSessionLedgerReadOperations(database),
  readSessionRuntimeSettings: (sessionId) =>
    wrapSessionRead(() => readSession(database, sessionId)),
  ...makeSessionAttachmentOperations(database),
  ...makeSessionSearchOperations(database),
  checkTurnSend: makeTurnSendCheck(database, semaphore),
  createSession: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia session could not be persisted.",
      (recordedAt) => createSession(database, input, recordedAt),
    ),
  readPlacement: makeSessionPlacementOperation(database, caps),
  requireSuccessorStart: makeSuccessorStartCheck(database, caps),
  sendTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn could not be persisted.",
      (recordedAt) =>
        sendTurn(database, { ...input, attachmentLimits }, recordedAt),
    ),
  startSession: makeSessionStartOperation(database, semaphore, caps),
});

type TurnQueueOperations = Pick<
  NodeDatabaseResource,
  | "cancelTurn"
  | "editTurn"
  | "holdsContinuedTurn"
  | "promoteTurn"
  | "readTurnAttachments"
  | "readTurnQueue"
>;

const makeTurnQueueOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): TurnQueueOperations => ({
  cancelTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn cancel could not be persisted.",
      (recordedAt) => cancelQueuedTurn(database, input, recordedAt),
    ),
  editTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn edit could not be persisted.",
      (recordedAt) => editQueuedTurn(database, input, recordedAt),
    ),
  holdsContinuedTurn: (sessionId) =>
    wrapSessionRead(() => holdsContinuedTurn(database, sessionId)),
  promoteTurn: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia turn promote could not be persisted.",
      (recordedAt) => promoteQueuedTurn(database, input, recordedAt),
    ),
  readTurnAttachments: (turnId) =>
    wrapSessionRead(() => readTurnAttachmentContent(database, turnId)),
  readTurnQueue: (sessionId) =>
    wrapSessionRead(() => readTurnQueue(database, sessionId)),
});

type SessionOperations = SessionActivationOperations &
  SessionLedgerOperations &
  SessionTurnLifecycleOperations &
  TurnQueueOperations;

const makeSessionOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
): SessionOperations => ({
  ...makeSessionActivationOperations(database, semaphore),
  ...makeSessionLedgerOperations(database, semaphore, settings),
  ...makeSessionTurnLifecycleOperations(database, semaphore),
  ...makeTurnQueueOperations(database, semaphore),
});

const makeTerminalOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  NodeDatabaseResource,
  "createTerminal" | "listTerminalEvents" | "listTerminals" | "showTerminal"
> => ({
  createTerminal: (input) =>
    withSessionWrite(
      semaphore,
      "The Maia terminal request could not be persisted.",
      (recordedAt) => createTerminal(database, input, recordedAt),
    ),
  listTerminalEvents: (input) =>
    wrapSessionRead(() => listTerminalEvents(database, input)),
  listTerminals: (input) =>
    wrapSessionRead(() => listTerminals(database, input)),
  showTerminal: (terminalId) =>
    wrapSessionRead(() => showTerminal(database, terminalId)),
});

type LiveTerminalStorageOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeLiveTerminalCreate"
  | "acknowledgeLiveTerminalNativeMutation"
  | "acquireLiveTerminalController"
  | "claimLiveTerminalMutationDispatch"
  | "markLiveTerminalMutationAttempted"
  | "prepareLiveTerminalCreate"
  | "prepareLiveTerminalNativeMutation"
  | "prepareLiveTerminalRestart"
  | "readLiveTerminalAdoptionPoint"
  | "readLiveTerminalLaunchContext"
  | "readLiveTerminalSession"
  | "reconcileLiveTerminalControllerPolicy"
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
  | "recordLiveTerminalRestartSourceCleanup"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
>;

type LiveTerminalAcknowledgementOperations = Pick<
  LiveTerminalStorageOperations,
  "acknowledgeLiveTerminalCreate" | "acknowledgeLiveTerminalNativeMutation"
>;

type LiveTerminalPreparationOperations = Pick<
  LiveTerminalStorageOperations,
  "prepareLiveTerminalCreate" | "prepareLiveTerminalNativeMutation"
>;

type LiveTerminalControllerOperations = Pick<
  LiveTerminalStorageOperations,
  | "acquireLiveTerminalController"
  | "reconcileLiveTerminalControllerPolicy"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
>;

type LiveTerminalControllerMutationOperations = Pick<
  LiveTerminalControllerOperations,
  | "acquireLiveTerminalController"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
>;

type LiveTerminalControllerPolicyOperations = Pick<
  LiveTerminalControllerOperations,
  "reconcileLiveTerminalControllerPolicy" | "showLiveTerminalControllerRequest"
>;

type LiveTerminalSettlementOperations = Pick<
  LiveTerminalStorageOperations,
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
>;

const makeLiveTerminalAcknowledgementOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalAcknowledgementOperations => ({
  acknowledgeLiveTerminalCreate: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal creation acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeLiveTerminalCreate(database, { ...input, recordedAt }),
    ),
  acknowledgeLiveTerminalNativeMutation: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal native acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeLiveTerminalNativeMutation(database, {
          ...input,
          recordedAt,
        }),
    ),
});

const makeLiveTerminalPreparationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalPreparationOperations => ({
  prepareLiveTerminalCreate: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal creation could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalCreate(database, { ...input, recordedAt }),
    ),
  prepareLiveTerminalNativeMutation: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal native mutation could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalNativeMutation(database, { ...input, recordedAt }),
    ),
});

const makeLiveTerminalControllerMutationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalControllerMutationOperations => ({
  acquireLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller could not be acquired.",
      (recordedAt) =>
        acquireLiveTerminalController(database, { ...input, recordedAt }),
    ),
  releaseLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller could not be released.",
      (recordedAt) =>
        releaseLiveTerminalController(database, { ...input, recordedAt }),
    ),
  requestLiveTerminalController: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller request could not be persisted.",
      (recordedAt) =>
        requestLiveTerminalController(database, { ...input, recordedAt }),
    ),
});

const makeLiveTerminalControllerPolicyOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalControllerPolicyOperations => ({
  reconcileLiveTerminalControllerPolicy: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller policy could not be reconciled.",
      (recordedAt) => {
        reconcileLiveTerminalControllerPolicy(database, {
          ...input,
          recordedAt,
        });
      },
    ),
  showLiveTerminalControllerRequest: (parameters) =>
    withSessionWrite(
      semaphore,
      "The live Terminal controller request could not be read.",
      (recordedAt) =>
        showLiveTerminalControllerRequest(database, parameters, recordedAt),
    ),
});

const makeLiveTerminalSettlementOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalSettlementOperations => ({
  recordLiveTerminalNativeOutcomeUnknown: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal unknown native outcome could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalNativeOutcomeUnknown(database, {
          ...input,
          recordedAt,
        }),
    ),
  recordLiveTerminalProcessSettlement: (input) =>
    withSessionWrite(
      semaphore,
      "The live Terminal process settlement could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalProcessSettlement(database, {
          ...input,
          recordedAt,
        }),
    ),
});

const makeLiveTerminalCommandOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  LiveTerminalStorageOperations,
  | "acknowledgeLiveTerminalCreate"
  | "acknowledgeLiveTerminalNativeMutation"
  | "acquireLiveTerminalController"
  | "prepareLiveTerminalCreate"
  | "prepareLiveTerminalNativeMutation"
  | "reconcileLiveTerminalControllerPolicy"
  | "recordLiveTerminalNativeOutcomeUnknown"
  | "recordLiveTerminalProcessSettlement"
  | "releaseLiveTerminalController"
  | "requestLiveTerminalController"
  | "showLiveTerminalControllerRequest"
> => ({
  ...makeLiveTerminalAcknowledgementOperations(database, semaphore),
  ...makeLiveTerminalPreparationOperations(database, semaphore),
  ...makeLiveTerminalControllerMutationOperations(database, semaphore),
  ...makeLiveTerminalControllerPolicyOperations(database, semaphore),
  ...makeLiveTerminalSettlementOperations(database, semaphore),
});

const persistLiveTerminalDispatchClaim = (
  database: DatabaseSync,
  input: LiveTerminalMutationIdentity,
  recordedAt: string,
) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The live Terminal mutation could not cross its dispatch boundary.",
      ),
    try: () =>
      claimLiveTerminalMutationDispatch(database, { ...input, recordedAt }),
  });

const makeClaimLiveTerminalMutationDispatch = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.claimLiveTerminalMutationDispatch")(function* (
    input: LiveTerminalMutationIdentity & {
      readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
    },
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* semaphore.withPermit(
      Effect.gen(function* () {
        yield* input.verifyAuthority;
        const recordedAt = DateTime.formatIso(yield* DateTime.now);
        return yield* persistLiveTerminalDispatchClaim(
          database,
          input,
          recordedAt,
        );
      }),
    );
  });

const makeMarkLiveTerminalMutationAttempted = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.markLiveTerminalMutationAttempted")(function* (
    input: LiveTerminalMutationIdentity,
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal mutation attempt could not be persisted.",
      (recordedAt) =>
        markLiveTerminalMutationAttempted(database, { ...input, recordedAt }),
    );
  });

const makePrepareLiveTerminalRestart = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.prepareLiveTerminalRestart")(function* (
    input: Omit<PrepareLiveTerminalRestartInput, "recordedAt">,
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal restart could not be prepared.",
      (recordedAt) =>
        prepareLiveTerminalRestart(database, { ...input, recordedAt }),
    );
  });

const makeReadLiveTerminalSession = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.readLiveTerminalSession")(function* (
    terminalId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalSession(database, terminalId),
    );
  });

const makeReadLiveTerminalAdoptionPoint = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.readLiveTerminalAdoptionPoint")(function* (
    terminalId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalAdoptionPoint(database, terminalId),
    );
  });

const makeReadLiveTerminalLaunchContext = (database: DatabaseSync) =>
  Effect.fn("NodeDatabase.readLiveTerminalLaunchContext")(function* (
    workspaceId: string,
  ) {
    return yield* wrapSessionRead(() =>
      readLiveTerminalLaunchContext(database, workspaceId),
    );
  });

const makeRecordLiveTerminalRestartSourceCleanup = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) =>
  Effect.fn("NodeDatabase.recordLiveTerminalRestartSourceCleanup")(function* (
    input: LiveTerminalMutationIdentity & {
      readonly acknowledgementDigest: string;
    },
  ): Effect.fn.Return<LiveTerminalMutationRecord, NodeRuntimeError> {
    return yield* withSessionWrite(
      semaphore,
      "The live Terminal restart cleanup could not be persisted.",
      (recordedAt) =>
        recordLiveTerminalRestartSourceCleanup(database, {
          ...input,
          recordedAt,
        }),
    );
  });

const makeLiveTerminalStorageOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): LiveTerminalStorageOperations => ({
  ...makeLiveTerminalCommandOperations(database, semaphore),
  claimLiveTerminalMutationDispatch: makeClaimLiveTerminalMutationDispatch(
    database,
    semaphore,
  ),
  markLiveTerminalMutationAttempted: makeMarkLiveTerminalMutationAttempted(
    database,
    semaphore,
  ),
  prepareLiveTerminalRestart: makePrepareLiveTerminalRestart(
    database,
    semaphore,
  ),
  readLiveTerminalAdoptionPoint: makeReadLiveTerminalAdoptionPoint(database),
  readLiveTerminalLaunchContext: makeReadLiveTerminalLaunchContext(database),
  readLiveTerminalSession: makeReadLiveTerminalSession(database),
  recordLiveTerminalRestartSourceCleanup:
    makeRecordLiveTerminalRestartSourceCleanup(database, semaphore),
});

type OrchestrationOperations = Pick<
  NodeDatabaseResource,
  | "acknowledgeOrchestrationDelivery"
  | "cancelOrchestrationQuestion"
  | "checkOrchestrationInbox"
  | "createOrchestrationRun"
  | "listOrchestrationRuns"
  | "listOrchestrationTasks"
  | "openOrchestrationQuestion"
  | "replyOrchestrationQuestion"
  | "settleOrchestrationDispatchTerminal"
  | "showOrchestrationDispatch"
  | "showOrchestrationRun"
  | "showOrchestrationTask"
>;

const makeOrchestrationMailboxOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  "acknowledgeOrchestrationDelivery" | "checkOrchestrationInbox"
> => ({
  acknowledgeOrchestrationDelivery: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Delivery acknowledgement could not be persisted.",
      (recordedAt) =>
        acknowledgeOrchestrationDelivery(database, input, recordedAt),
    ),
  checkOrchestrationInbox: (parameters) =>
    withSessionWrite(
      semaphore,
      "The orchestration inbox could not be checked.",
      (recordedAt) => checkOrchestrationInbox(database, parameters, recordedAt),
    ),
});

const makeOrchestrationRunOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  | "createOrchestrationRun"
  | "listOrchestrationRuns"
  | "settleOrchestrationDispatchTerminal"
  | "showOrchestrationRun"
> => ({
  createOrchestrationRun: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Run could not be persisted.",
      (recordedAt) => createOrchestrationRun(database, input, recordedAt),
    ),
  listOrchestrationRuns: (parameters) =>
    wrapSessionRead(() => listOrchestrationRuns(database, parameters)),
  settleOrchestrationDispatchTerminal: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Dispatch settlement could not be persisted.",
      (recordedAt) =>
        settleOrchestrationDispatchTerminal(database, input, recordedAt),
    ),
  showOrchestrationRun: (runId) =>
    wrapSessionRead(() => showOrchestrationRun(database, runId)),
});

const makeOrchestrationDispatchShowOperation = (
  database: DatabaseSync,
): Pick<OrchestrationOperations, "showOrchestrationDispatch"> => ({
  showOrchestrationDispatch: (parameters) =>
    wrapSessionRead(() => showOrchestrationDispatch(database, parameters)),
});

const makeOrchestrationTaskOperations = (
  database: DatabaseSync,
): Pick<
  OrchestrationOperations,
  "listOrchestrationTasks" | "showOrchestrationTask"
> => ({
  listOrchestrationTasks: (parameters) =>
    wrapSessionRead(() => listOrchestrationTasks(database, parameters)),
  showOrchestrationTask: (parameters) =>
    wrapSessionRead(() => showOrchestrationTask(database, parameters)),
});

const makeOrchestrationQuestionOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  OrchestrationOperations,
  | "cancelOrchestrationQuestion"
  | "openOrchestrationQuestion"
  | "replyOrchestrationQuestion"
> => ({
  cancelOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question cancellation could not be persisted.",
      (recordedAt) => cancelOrchestrationQuestion(database, input, recordedAt),
    ),
  openOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question could not be opened.",
      (recordedAt) => openOrchestrationQuestion(database, input, recordedAt),
    ),
  replyOrchestrationQuestion: (input) =>
    withSessionWrite(
      semaphore,
      "The orchestration Question reply could not be persisted.",
      (recordedAt) => replyOrchestrationQuestion(database, input, recordedAt),
    ),
});

const makeOrchestrationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): OrchestrationOperations => ({
  ...makeOrchestrationMailboxOperations(database, semaphore),
  ...makeOrchestrationQuestionOperations(database, semaphore),
  ...makeOrchestrationDispatchShowOperation(database),
  ...makeOrchestrationRunOperations(database, semaphore),
  ...makeOrchestrationTaskOperations(database),
});

const databaseHealth = (
  database: DatabaseSync,
  schemaVersion: number,
  /** Given when the caller asked for retention: none then means the journal is unreadable. */
  events?: Option.Option<EventJournalHealth>,
): DatabaseHealth => ({
  ...(events && Option.isSome(events) ? { events: events.value } : {}),
  integrity:
    database.isOpen && (events === undefined || Option.isSome(events))
      ? "ok"
      : "unavailable",
  journalMode: "wal",
  schemaTag: schemaTagForVersion(schemaVersion),
  schemaVersion,
});

/** What the Node that opens the resource tells it about itself. */
type AcquireOptions = {
  /** Reads the Node's stop request; absent, the Node never stops. */
  readonly stopping?: Effect.Effect<boolean>;
};

/** The schema version a resource opens at, with what the Node tells it. */
type OpenTarget = AcquireOptions & { readonly schemaVersion: number };

type ResourceCoreInput = AcquireOptions & {
  readonly database: DatabaseSync;
  readonly eventStatus: EventJournalStatus;
  readonly paths: ResolvedProfilePaths;
  readonly schemaVersion: number;
  readonly semaphore: Semaphore.Semaphore;
};

// Stop waking readers before the connection closes.
const releaseResource = (
  input: ResourceCoreInput,
  observation: ObservationCommitResource,
) =>
  observation.close.pipe(
    Effect.andThen(releaseDatabase(input.database, input.paths.databasePath)),
  );

/** The board reads a Run ledger task's state through the ledger's own derivation. */
const boardStore = (input: ResourceCoreInput): BoardStore =>
  makeBoardStore({
    ...input,
    readLedgerRun: (runId) => readRunTaskStates(input.database, runId),
  });

/** The Node's browsers, receipted in this database on the Node semaphore. */
const browserServiceOf =
  (input: ResourceCoreInput) =>
  (browser: Omit<BrowserServiceInput, "database" | "semaphore">) =>
    makeBrowserService({
      ...browser,
      database: input.database,
      semaphore: input.semaphore,
    });

/** A settled request, answered or expired, resumes the cut turn that waited for it, as a start would. */
const resumeKeptTurn =
  (input: ResourceCoreInput, limit: number) =>
  ({ turnId }: { readonly turnId: string }) =>
    withSessionWrite(
      input.semaphore,
      "The automatic resume could not be persisted.",
      (recordedAt) =>
        resumeWaitingTurn(
          input.database,
          { limit, recordedAt, turnId },
          resumeWritersOf(input.database, recordedAt),
        ),
    ).pipe(
      Effect.flatMap((outcome) =>
        outcome === undefined ? Effect.void : logAutoResumeOutcome(outcome),
      ),
    );

/** Worker requests a person answers; a cut turn that waited on one resumes once it settles. */
const approvalStore = (input: ResourceCoreInput, autoResumeLimit: number) =>
  makeApprovalService({
    afterKeptSettled: resumeKeptTurn(input, autoResumeLimit),
    database: input.database,
    rules: makeToolRulesService(input).verdict,
    semaphore: input.semaphore,
    ...(input.stopping === undefined ? {} : { stopping: input.stopping }),
  });

/** Stores that own a domain's tables and serialize writes on the Node semaphore. */
const resourceStores = (input: ResourceCoreInput, autoResumeLimit: number) => ({
  approvals: approvalStore(input, autoResumeLimit),
  board: boardStore(input),
  makeBrowserService: browserServiceOf(input),
  makePortLeaseStore: (nodeEpoch: string) =>
    makePortLeaseStore({
      database: input.database,
      nodeEpoch,
      semaphore: input.semaphore,
    }),
  makeProviderCredentialLeaseAuthority: (store: ProviderPoolStore) =>
    makeProviderCredentialLeaseAuthority({
      database: input.database,
      semaphore: input.semaphore,
      store,
    }),
  references: makeReferenceStore({ database: input.database }),
  remoteNodes: makeRemoteNodeStore({
    database: input.database,
    semaphore: input.semaphore,
  }),
  runLedger: makeRunLedgerStore({
    database: input.database,
    semaphore: input.semaphore,
  }),
  toolRules: makeToolRulesService(input),
});

const resourceCore = (
  input: ResourceCoreInput,
  observation: ObservationCommitResource,
  autoResumeLimit: number,
) => {
  const stores = resourceStores(input, autoResumeLimit);
  return {
    ...stores,
    ...makeSnapshotDatabaseOperations(input.database, input.paths.databasePath),
    commit: makeCommit(input.database, input.semaphore),
    findCommand: makeCommandReader(input.database),
    getReceipt: makeReceiptReader(input.database),
    health: (nowMs?: number) =>
      databaseHealth(
        input.database,
        input.schemaVersion,
        nowMs === undefined ? undefined : input.eventStatus.health(nowMs),
      ),
    inbox: makeInboxService({ ...input, approvals: stores.approvals }),
    listObservationRecords: makeObservationRecordReader(input.database),
    listReceipts: makeReceiptLister(input.database),
    observationCommits: observation.signal,
    readEventJournalSnapshot: makeEventJournalSnapshotReader(
      input.database,
      input.semaphore,
    ),
    release: releaseResource(input, observation),
    secretRecords: makeSecretRecords(input),
  };
};

/** Session storage stays the owner of each stop an emergency hold makes. */
const makeEmergencyHoldOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): HoldDatabaseOperations =>
  makeHoldDatabaseOperations(database, semaphore, {
    list: listHoldFenceSessions,
    stop: stopSessionForHold,
  });

const makeSessionStorageOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => {
  const previewProofs = makePreviewProofs();
  return {
    deferUsageLimit: (input: Parameters<typeof deferUsageLimit>[1]) =>
      withSessionWrite(
        semaphore,
        "The Session usage limit could not be rescheduled.",
        (now) => {
          deferUsageLimit(database, input, now);
        },
      ),
    dueUsageLimitTurns: Effect.flatMap(DateTime.now, (now) =>
      wrapSessionRead(() =>
        readDueUsageLimitTurns(database, DateTime.formatIso(now)),
      ),
    ),
    ...makeSessionOperations(database, semaphore, settings),
    ...makeSessionLifecycleDatabaseOperations(database, semaphore, {
      maximumActiveSessions: settings.caps.maximumActiveSessions,
      proofs: previewProofs,
    }),
    ...makeSessionTriageDatabaseOperations(database, semaphore),
    ...makeSessionStreamDatabaseOperations(database, semaphore),
    previewProofs,
  };
};

/** Project instructions and spawn caps confirm with the Session storage's one set of preview proofs: a second set would retire its open previews. */
const makeSessionContextOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  settings: SessionSettings,
) => {
  const session = makeSessionStorageOperations(database, semaphore, settings);
  const withProofs = {
    database,
    previewProofs: session.previewProofs,
    semaphore,
  };
  return {
    ...session,
    ...makeProjectInstructionsDatabaseOperations(withProofs),
    ...makeSpawnCapsDatabaseOperations(withProofs),
    ...makeSessionBackgroundDatabaseOperations(withProofs),
    ...makeSupervisionDatabaseOperations({ database, semaphore }),
    ...makeChildWakeDatabaseOperations({ database, semaphore }),
    ...makeTriggerDatabaseOperations({
      database,
      requirePullRequestTarget,
      semaphore,
    }),
    ...makeGoalDatabaseOperations(withProofs),
    ...makeShipDatabaseOperations(withProofs),
  };
};

/** Guards, holds, routines and Agent definitions: what a Project allows and schedules. */
const makeProjectPolicyOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  ...makeProjectGuardDatabaseOperations(database, semaphore),
  ...makeEmergencyHoldOperations(database, semaphore),
  ...makeRoutineDatabaseOperations(database, semaphore),
  ...makeAgentsDatabaseOperations(database, semaphore),
  ...makeGithubDatabaseOperations({ database, semaphore }),
  ...makeDriftDatabaseOperations({ database, semaphore }),
  ...makeProjectKnowledgeDatabaseOperations({ database, semaphore }),
  ...makeProjectPageDatabaseOperations({ database, semaphore }),
  ...makePairingDatabaseOperations(database, semaphore),
  ...makePrincipalDatabaseOperations(database, semaphore),
  ...makeReachDatabaseOperations(database, semaphore),
  ...makeNodeUpdateDatabaseOperations(database, semaphore),
  ...makeSkillsSyncDatabaseOperations(database, semaphore),
  ...makeWebhooksDatabaseOperations(database, semaphore),
  ...makeMcpServersDatabaseOperations(database, semaphore),
  ...makeProjectLinksDatabaseOperations(database, semaphore),
  ...makeEditorDatabaseOperations(database, semaphore),
  ...makeToolSelectionDatabaseOperations(database, semaphore),
});

type ContextConfiguration = SessionSettings & {
  /** Signs interaction list cursors; the coordination store keeps it. */
  readonly cursorSecret: string;
  readonly paths: ResolvedProfilePaths;
};

/** Each bounded context's storage operations over the one Node connection. */
const makeContextOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  { cursorSecret, paths, ...settings }: ContextConfiguration,
) => ({
  ...makeIntegrationAuthorizationOperations(database, semaphore),
  ...makePiRpcAuthorizationDatabaseOperations(database, semaphore),
  ...makeExecutionDatabaseOperations(database, semaphore),
  ...makePlacementDatabaseOperations(database, semaphore),
  ...makeProjectWorkspaceDatabaseOperations(database, semaphore),
  ...makeProjectPolicyOperations(database, semaphore),
  ...makeSessionCredentialDatabaseOperations(database, semaphore),
  ...makeDiscoveryDatabaseOperations(database, semaphore),
  ...makeInteractionDatabaseOperations(database, semaphore, { cursorSecret }),
  ...makeConnectionDatabaseOperations({
    accountsDirectory: connectionAccountsDirectory(paths.stateDirectory),
    database,
    defaultAccountSessions: settings.caps.defaultAccountSessions,
    semaphore,
  }),
  ...makeOrchestrationOperations(database, semaphore),
  ...makeSessionContextOperations(database, semaphore, settings),
  sessionWorktrees: makeSessionWorktreeStore(database, semaphore),
  ...makeAgentPermissionDatabaseOperations(database, semaphore),
  ...makeTeamWorkspaceDatabaseOperations(database, semaphore),
  ...makeVoicePiRelayDatabaseOperations(database, semaphore),
  ...makeTerminalOperations(database, semaphore),
  ...makeLiveTerminalStorageOperations(database, semaphore),
});

const UNREADABLE_FAILURE_EVENTS = {
  session: {
    event: "maia.node.session_failure_unreadable",
    field: "sessionId",
  },
  turn: { event: "maia.node.turn_failure_unreadable", field: "turnId" },
} as const;

/**
 * Every Session or turn read, public or inside a write, drops a stored
 * failure the protocol cannot carry and warns once per record.
 */
const registerUnreadableFailureReporter = (database: DatabaseSync) =>
  Effect.map(Effect.context(), (services) => {
    const run = Effect.runForkWith(services);
    reportUnreadableFailures(database, ({ id, kind }) => {
      const { event, field } = UNREADABLE_FAILURE_EVENTS[kind];
      run(Effect.logWarning(event, new Map([[field, id]])));
    });
  });

const makeEngineStore = (
  database: DatabaseSync,
  key: Parameters<typeof makeJournalReader>[0]["key"],
  semaphore: Semaphore.Semaphore,
) =>
  makeWebhookEngineStore({
    database,
    key,
    readSession,
    semaphore,
    sourceKinds: new Set(SOURCE_KINDS),
  });

/** Loaded on the first events read, so an unsafe key fails event reads and nothing else. */
const loadCursorKey = (paths: ResolvedProfilePaths) =>
  makeCursorKeyLoader(join(paths.stateDirectory, "event-cursor.key")).pipe(
    Effect.map(Effect.provide(NodeFileSystem.layer)),
  );

/**
 * At the latest schema the coordination store, on this connection and its
 * write lock, records the secret; an older schema has no store and keeps it in
 * `storage_metadata` alone.
 */
const keepCursorSecret = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
  schemaVersion: number,
) =>
  (schemaVersion === LATEST_SCHEMA_VERSION
    ? ensureInteractionCursorSecret(database, semaphore).pipe(
        Effect.provide(
          sqliteCoordinationStoreLayer({
            database: storeConnection(database),
            writeLock: semaphore,
          }),
        ),
      )
    : keepMetadataCursorSecret(database, semaphore)
  ).pipe(
    Effect.mapError((error) =>
      error._tag === "MigrationRefused"
        ? asNodeRuntimeError(
            error,
            "storage_incompatible",
            "The coordination store's migration history does not match this Node.",
          )
        : asNodeRuntimeError(
            error,
            "storage_failed",
            "The coordination store could not keep the interaction cursor secret.",
          ),
    ),
  );

/**
 * The journal's prune and checkpoint. Each batch keeps the events an active
 * event routine has not judged, then readies every webhook before it deletes.
 */
const eventJournal = (input: {
  readonly cursorKey: Effect.Effect<Buffer, NodeRuntimeError>;
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
  readonly status: EventJournalStatus;
}) =>
  makeEventJournalDatabaseOperations(input.database, input.semaphore, {
    status: input.status,
    steps: Effect.map(input.cursorKey, (key) => ({
      beforeDelete: (through: bigint) => {
        prepareHooksForPrune(input.database, key, through);
      },
      keepFrom: () => oldestUnjudgedEvent(input.database),
    })),
  });

const makeResource = Effect.fn("NodeDatabase.makeResource")(function* (
  database: DatabaseSync,
  paths: ResolvedProfilePaths,
  { schemaVersion, ...options }: OpenTarget,
) {
  const settings = yield* readSessionSettings;
  const semaphore = yield* Semaphore.make(1);
  yield* registerUnreadableFailureReporter(database);
  yield* recoverNodeRuntimeStorage(database, schemaVersion, paths);
  guardJournal(database);
  const cursorKey = yield* loadCursorKey(paths);
  const secret = yield* keepCursorSecret(database, semaphore, schemaVersion);
  const configuration = { ...settings, cursorSecret: secret, paths };
  const observation = yield* acquireObservationCommits(database);
  const eventStatus = makeEventJournalStatus(database);
  return {
    ...resourceCore(
      { ...options, database, eventStatus, paths, schemaVersion, semaphore },
      observation,
      settings.autoResumeLimit,
    ),
    admissionCaps: settings.caps,
    journalReader: makeJournalReader({ database, key: cursorKey }),
    turnAttachmentLimits: settings.attachmentLimits,
    webhookEngineStore: makeEngineStore(database, cursorKey, semaphore),
    ...eventJournal({ cursorKey, database, semaphore, status: eventStatus }),
    ...makeContextOperations(database, semaphore, configuration),
  } satisfies NodeDatabaseResource;
});

/**
 * Records a restore in the database it put in place, keeping the approvals
 * the database it replaced held, which sits beside the file this connection
 * opened.
 */
const recordRestore = (
  database: DatabaseSync,
  restore: AppliedRestore,
  appliedAt: string,
) =>
  readHeldApprovals(database.location(), restore).pipe(
    Effect.provide(NodeFileSystem.layer),
    Effect.flatMap((heldApprovals) =>
      Effect.try({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "storage_failed",
            "The restored database could not record the restore.",
          ),
        try: () => {
          recordAppliedRestore(database, restore, {
            heldApprovals,
            recordedAt: appliedAt,
            stopSessions: stopSessionsForRestore,
          });
        },
      }),
    ),
  );

const initializeDatabase = Effect.fn("NodeDatabase.initialize")(function* (
  database: DatabaseSync,
  paths: ResolvedProfilePaths,
  target: OpenTarget & { readonly restore?: AppliedRestore },
): Effect.fn.Return<NodeDatabaseResource, NodeRuntimeError> {
  const targetVersion = target.schemaVersion;
  const appliedAt = DateTime.formatIso(yield* DateTime.now);
  const currentVersion = yield* configureAndInspect(database);
  yield* backUpIfRequired({
    currentVersion,
    database,
    paths,
    storeMigrates: yield* storeMigrates(database, targetVersion),
    targetVersion,
  });
  yield* migrateAndVerify(database, targetVersion, appliedAt);
  if (target.restore !== undefined)
    yield* recordRestore(database, target.restore, appliedAt);
  yield* scrubBackupsIfPending(database, paths);
  if (targetVersion >= 14) {
    yield* Effect.try({
      catch: (error) =>
        asNodeRuntimeError(error, "storage_failed", "Pi recovery failed."),
      try: () => {
        recoverPiRpcAuthorizationStorage(database, appliedAt);
      },
    });
  }
  return yield* makeResource(database, paths, target);
});

const closeAfterFailedInitialization = (database: DatabaseSync) =>
  Effect.sync(() => {
    try {
      database.close();
    } catch {
      return;
    }
  });

const validateTargetVersion = (
  targetVersion: number,
): Effect.Effect<void, NodeRuntimeError> =>
  Number.isSafeInteger(targetVersion) &&
  targetVersion >= 1 &&
  targetVersion <= LATEST_SCHEMA_VERSION
    ? Effect.void
    : Effect.fail(
        asNodeRuntimeError(
          undefined,
          "storage_failed",
          "The requested Maia database schema version is invalid.",
        ),
      );

const prepareDatabase = (
  paths: ResolvedProfilePaths,
  step: (databasePath: string) => Promise<void>,
) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "The Maia database file could not be prepared.",
      ),
    try: () => step(paths.databasePath),
  });

/**
 * Opens a restored database. A failure to open, migrate or record it puts
 * the previous database back and names the step; success clears the
 * pending restore and keeps the replaced set as the rollback copy. When the
 * clear fails, the start releases the open database before it fails.
 */
const finishRestore = (
  databasePath: string,
  {
    restore,
    startedAt,
  }: { readonly restore: AppliedRestore; readonly startedAt: string },
  opened: Effect.Effect<NodeDatabaseResource, NodeRuntimeError>,
): Effect.Effect<NodeDatabaseResource, NodeRuntimeError> =>
  opened.pipe(
    Effect.catch((error) =>
      undoAppliedRestore(databasePath, restore, startedAt).pipe(
        Effect.andThen(
          Effect.fail(
            makeNodeRuntimeError(
              error.code,
              `The snapshot restore stopped at open; the Node put its previous database back. ${error.message}`,
            ),
          ),
        ),
      ),
    ),
    Effect.tap((resource) =>
      clearPendingRestore(databasePath).pipe(
        Effect.onError(() => Effect.ignore(resource.release)),
      ),
    ),
    Effect.provide(NodeFileSystem.layer),
  );

/** Applies a pending restore before `open` runs, then lets the open finish or undo it. */
const withPendingRestore = (
  databasePath: string,
  open: (
    restore?: AppliedRestore,
  ) => Effect.Effect<NodeDatabaseResource, NodeRuntimeError>,
) =>
  Effect.gen(function* () {
    const startedAt = DateTime.formatIso(yield* DateTime.now);
    const restore = yield* applyPendingRestore(databasePath, startedAt).pipe(
      Effect.provide(NodeFileSystem.layer),
    );
    if (restore === undefined) return yield* open();
    return yield* finishRestore(
      databasePath,
      { restore, startedAt },
      open(restore),
    );
  });

const makeAcquireAtVersion = (
  openDatabase: ReturnType<typeof makeOpenDatabase>,
) =>
  Effect.fn("NodeDatabase.acquireAtVersion")(function* (
    paths: ResolvedProfilePaths,
    targetVersion: number,
    options: AcquireOptions = {},
  ): Effect.fn.Return<NodeDatabaseResource, NodeRuntimeError> {
    yield* validateTargetVersion(targetVersion);
    return yield* withPendingRestore(paths.databasePath, (restore) =>
      Effect.gen(function* () {
        yield* prepareDatabase(paths, prepareDatabaseFile);
        yield* requireCompatibleStorage(paths.databasePath, targetVersion);
        yield* prepareDatabase(paths, ensureOwnedRegularFile);
        const database = yield* openDatabase(paths.databasePath);
        return yield* initializeDatabase(database, paths, {
          ...options,
          ...(restore === undefined ? {} : { restore }),
          schemaVersion: targetVersion,
        }).pipe(Effect.onError(() => closeAfterFailedInitialization(database)));
      }),
    );
  });

const makeNodeDatabase = Effect.gen(function* () {
  const load = yield* Effect.cached(loadSqliteModule);
  const acquireAtVersion = makeAcquireAtVersion(makeOpenDatabase(load));
  const acquire = Effect.fn("NodeDatabase.acquire")(
    (paths: ResolvedProfilePaths, options?: AcquireOptions) =>
      acquireAtVersion(paths, LATEST_SCHEMA_VERSION, options),
  );
  return {
    acquire,
    acquireAtVersion,
    preload: load.pipe(Effect.asVoid),
  };
});

export class NodeDatabase extends Context.Service<
  NodeDatabase,
  {
    readonly acquire: (
      paths: ResolvedProfilePaths,
      options?: AcquireOptions,
    ) => Effect.Effect<NodeDatabaseResource, NodeRuntimeError>;
    readonly preload: Effect.Effect<void, NodeRuntimeError>;
  }
>()("@maiaos/node/storage/NodeDatabase") {
  static readonly layer = Layer.effect(
    NodeDatabase,
    makeNodeDatabase.pipe(
      Effect.map(({ acquire, preload }) =>
        NodeDatabase.of({ acquire, preload }),
      ),
    ),
  );
}

export const nodeDatabaseInternals = {
  acquireAtVersion: (
    paths: ResolvedProfilePaths,
    targetVersion: number,
    options?: AcquireOptions,
  ) =>
    makeNodeDatabase.pipe(
      Effect.flatMap(({ acquireAtVersion }) =>
        acquireAtVersion(paths, targetVersion, options),
      ),
    ),
  databaseHealth,
  latestSchemaVersion: LATEST_SCHEMA_VERSION,
  schemaTagForVersion,
} as const;
