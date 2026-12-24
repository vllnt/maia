import type { ManagedPiHistoryTurn } from "@maiaos/agent/managed-worker/protocol";
import type {
  CommandReceipt,
  FailureDetail,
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
} from "@maiaos/protocol";
import type { Effect, Scope } from "effect";

import type { ApprovalService } from "../../../approval/index.js";
import type { BoardStore } from "../../../board/index.js";
import type {
  BrowserService,
  BrowserServiceInput,
} from "../../../browser/index.js";
import type { AdmissionCaps } from "../../../configuration/index.js";
import type {
  EventJournalSnapshot,
  JournalReader,
} from "../../../events/index.js";
import type { InboxService } from "../../../inbox/index.js";
import type { PortLeaseStore } from "../../../port-lease/index.js";
import type {
  ProviderCredentialLeaseAuthority,
  ProviderPoolStore,
} from "../../../provider/index.js";
import type { ReferenceStore } from "../../../reference/index.js";
import type { RemoteNodeStore } from "../../../remote/registry/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  AuthorizationProjection,
  CodexIntegrationPlanRecord,
  CodexIntegrationPlanTarget,
  CodexPolicyRevisionSnapshot,
} from "../../../runtime/process/resource/integration-authorization/index.js";
import type { SecretRecords } from "../../../secret/index.js";
import type {
  readPlacement,
  SessionRuntimeActivation,
  SuccessorExecutor,
} from "../../../session/storage/index.js";
import type { deferUsageLimit } from "../../../session/usage-limit/index.js";
import type { ToolRulesService } from "../../../tool-rules/index.js";
import type { WebhookEngineStore } from "../../../webhooks/index.js";
import type {
  ObservationCommitSignal,
  PersistedCommand,
  PersistedCommandResult,
} from "../../journal/index.js";

/** The Node database's other operations that no domain module declares: commands, receipts, events, orchestration and integration plans. */
export type NodeCoreOperations = {
  readonly acknowledgeOrchestrationDelivery: (input: {
    readonly actorId: string;
    readonly parameters: OrchestrationInboxAckParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<OrchestrationInboxAckResult, NodeRuntimeError>;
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
  readonly checkOrchestrationInbox: (
    parameters: OrchestrationInboxCheckParameters,
  ) => Effect.Effect<OrchestrationInboxCheckResult, NodeRuntimeError>;
  readonly commit: (
    input: PersistedCommand,
  ) => Effect.Effect<PersistedCommandResult, NodeRuntimeError>;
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
  readonly deferUsageLimit: (
    input: Parameters<typeof deferUsageLimit>[1],
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly findCommand: (input: {
    readonly actorId: string;
    readonly commandId: string;
    readonly method: string;
    readonly requestDigest: string;
  }) => Effect.Effect<PersistedCommandResult | undefined, NodeRuntimeError>;
  readonly getReceipt: (
    commandId: string,
  ) => Effect.Effect<ReceiptGetResult, NodeRuntimeError>;
  /** What waits for each principal, answered, settled or snoozed (IN1). */
  readonly inbox: InboxService;
  /** The event journal, read by cursor. */
  readonly journalReader: JournalReader;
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
  /** The Node's browsers for the life of the caller's scope, receipted in this database. */
  readonly makeBrowserService: (
    input: Omit<BrowserServiceInput, "database" | "semaphore">,
  ) => Effect.Effect<BrowserService, never, Scope.Scope>;
  readonly makePortLeaseStore: (nodeEpoch: string) => PortLeaseStore;
  readonly makeProviderCredentialLeaseAuthority: (
    store: ProviderPoolStore,
  ) => ProviderCredentialLeaseAuthority;
  readonly observationCommits: ObservationCommitSignal;
  readonly openOrchestrationQuestion: (input: {
    readonly actorId: string;
    readonly parameters: OrchestrationQuestionOpenParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<OrchestrationQuestionOpenResult, NodeRuntimeError>;
  readonly readCodexIntegrationPlan: (
    planId: string,
  ) => Effect.Effect<CodexIntegrationPlanRecord | undefined, NodeRuntimeError>;
  readonly readEventJournalSnapshot: (
    identities: readonly {
      readonly aggregateId: string;
      readonly aggregateType: string;
    }[],
  ) => Effect.Effect<EventJournalSnapshot, NodeRuntimeError>;
  /** What this Node says of taking one more Session of an executor; it writes nothing. */
  readonly readPlacement: (input: {
    readonly executor: string;
    readonly recordedAt: string;
  }) => Effect.Effect<ReturnType<typeof readPlacement>, NodeRuntimeError>;
  /** Records, or with none clears, the synced Skills a Session's launch got and skipped. */
  readonly recordSyncedSkills: (
    sessionId: string,
    syncedSkills?: Session["syncedSkills"],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Names, ID prefixes and folders resolved to exact IDs. */
  readonly references: ReferenceStore;
  readonly release: Effect.Effect<void, NodeRuntimeError>;
  /** The remote Nodes this Node installed over SSH (S14). */
  readonly remoteNodes: RemoteNodeStore;
  readonly replyOrchestrationQuestion: (input: {
    readonly actorId: string;
    readonly parameters: OrchestrationQuestionReplyParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<OrchestrationQuestionReplyResult, NodeRuntimeError>;
  /** Fails with the error a fork's or switch's successor would meet at its create or start; it writes nothing. */
  readonly requireSuccessorStart: (input: {
    readonly executor: SuccessorExecutor;
    readonly recordedAt: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly secretRecords: SecretRecords;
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
  readonly showCodexIntegrationAuthorization: () => Effect.Effect<
    | undefined
    | {
        readonly activeUnsettledPermits: number;
        readonly authorization: AuthorizationProjection;
        readonly revokingUnsettledPermits: number;
      },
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
  /** A Project's allow, ask and deny rules for its agents' tools. */
  readonly toolRules: ToolRulesService;
  readonly webhookEngineStore: WebhookEngineStore;
};
