import type {
  FailureDetail,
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
import type { Effect } from "effect";

import type { ActiveHoldMatch } from "../../../hold/index.js";
import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type { TurnSignalChange } from "../../../session/activity/index.js";
import type {
  AutoResumeOperation,
  AutoResumeOutcome,
} from "../../../session/resume/index.js";
import type {
  claimSessionToolRefresh,
  CreateSessionInput,
  readSessionDefaults,
  readSessionRestartHandoff,
  SessionActivationFailureReason,
  SessionPiProviderSelection,
  SessionRuntimeActivation,
  SessionWorktreeStore,
} from "../../../session/storage/index.js";
import type { PersistedSessionIdentity } from "../../../session/storage/projection/index.js";
import type { SessionListAttentionContext } from "../../../session/storage/record/index.js";
import type {
  claimNextQueuedTurn,
  editQueuedTurn,
  failTurn,
  listCompletedTurns,
  PreparedTurnAttachment,
  PromotedTurn,
  promoteQueuedTurn,
  readDueUsageLimitTurns,
  readForkTurn,
  readRerunTurn,
  TurnAttachmentContent,
  TurnCompactionRecord,
  TurnInterruptClaim,
  TurnInterruptCommand,
  TurnInterruptParameters,
  TurnInterruptResult,
  TurnInterruptRuntimeSettlement,
} from "../../../session/turn/storage/index.js";

/** The Node database's Session and turn operations that no domain module declares. */
export type NodeSessionOperations = {
  readonly acknowledgeTurnInterrupt: (
    commandId: string,
  ) => Effect.Effect<TurnInterruptCommand, NodeRuntimeError>;
  readonly cancelTurn: (input: {
    readonly actorId: string;
    readonly parameters: TurnCancelParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<TurnCancelResult, NodeRuntimeError>;
  /** Fails with the refusal `sendTurn` would give, writing nothing; see `checkTurnSend`. */
  readonly checkTurnSend: (
    parameters: TurnSendParameters,
    /** The stop revision at which the send woke the Session. */
    resumeStopRevision?: string,
    usageLimitTurnId?: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly claimNextQueuedTurn: (
    sessionId: string,
    /** Claims nothing when this reads true, read inside the database lock. */
    refuseWhen?: Effect.Effect<boolean, NodeRuntimeError>,
    adoptedTurnId?: string,
  ) => Effect.Effect<ReturnType<typeof claimNextQueuedTurn>, NodeRuntimeError>;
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
    refresh: Omit<Parameters<typeof claimSessionToolRefresh>[2], "recordedAt">,
  ) => Effect.Effect<SessionRuntimeActivation | undefined, NodeRuntimeError>;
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
  readonly createSession: (
    input: CreateSessionInput,
  ) => Effect.Effect<SessionCreateResult, NodeRuntimeError>;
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
  /** Why no grant offers a Session's account to its Project any more; launch and recovery stop on it. */
  readonly findSessionGrantRefusal: (
    sessionId: string,
  ) => Effect.Effect<NodeRuntimeError | undefined, NodeRuntimeError>;
  /** The active hold on a Session's Project or account; recovery skips held work. */
  readonly findSessionHold: (
    sessionId: string,
  ) => Effect.Effect<ActiveHoldMatch | undefined, NodeRuntimeError>;
  /** Whether the Session holds a cut turn that continues as itself, so its runtime conversation is not empty. */
  readonly holdsContinuedTurn: (
    sessionId: string,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  readonly interruptTurn: (
    turnId: string,
  ) => Effect.Effect<Turn, NodeRuntimeError>;
  readonly listCompletedTurns: (
    input: Parameters<typeof listCompletedTurns>[1],
  ) => Effect.Effect<ReturnType<typeof listCompletedTurns>, NodeRuntimeError>;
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
  readonly markTurnRunning: (input: {
    /** The activation's commands: an ordinary turn's start delivers the Session's pending handoff. */
    readonly isDeclaredCommand?: (text: string) => boolean;
    readonly nativeTurnId?: string;
    readonly runtimeTurnId: string;
    readonly turnId: string;
  }) => Effect.Effect<Turn, NodeRuntimeError>;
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
  /** The completed turn a fork stops at; none when the Session has no such turn. */
  readonly readForkTurn: (
    input: Parameters<typeof readForkTurn>[1],
  ) => Effect.Effect<ReturnType<typeof readForkTurn>, NodeRuntimeError>;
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
  ) => Effect.Effect<ReturnType<typeof readSessionDefaults>, NodeRuntimeError>;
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
  /** Records one compaction the harness reported for a running turn as `turn.compacted`. */
  readonly recordTurnCompaction: (
    input: TurnCompactionRecord,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
  /**
   * Queues a resume note behind each Session whose turn a stop cut at or
   * after `since`, within `limit` automatic resumes per Session in a rolling
   * hour.
   */
  readonly resumeCutSessions: AutoResumeOperation;
  /** Secret requests and the record that a person set a value, never the value (SEC). */
  readonly searchSessions: (
    input: SessionSearchParameters,
  ) => Effect.Effect<SessionSearchResult, NodeRuntimeError>;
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
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
  readonly showTurn: (
    turnId: string,
  ) => Effect.Effect<TurnShowResult, NodeRuntimeError>;
  readonly startSession: (input: {
    readonly actorId: string;
    readonly parameters: SessionStartParameters;
    readonly provider?: SessionPiProviderSelection;
    readonly requestDigest: string;
  }) => Effect.Effect<SessionStartResult, NodeRuntimeError>;
  /** What `turn.send` accepts as attachments; read once at acquisition. */
  readonly turnAttachmentLimits?: TurnAttachmentLimits;
};

/** What the recovery of a Session whose agent process ended decided. */
export type RecoveryAfterExit = {
  /** The cut turns that continue as themselves, now queued. */
  readonly continued: readonly string[];
  readonly outcomes: readonly AutoResumeOutcome[];
};
