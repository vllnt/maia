import type {
  Session,
  SessionTurnStatus,
  Turn,
  TurnAttachmentMediaType,
  TurnTokenUsage,
} from "@maiaos/protocol";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Queue,
  Result,
  type Scope,
  Semaphore,
} from "effect";

import {
  failureDetailOf,
  isTransientRuntimeFailure,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { processResourcePolicy } from "../../runtime/process/resource/contract/index.js";
import {
  makeSessionRuntimeAdmission,
  releaseGeneration,
  retryAfterWait,
  type SessionRuntimeAdmission,
  waitForCapacity,
} from "../../session/runtime/index.js";
import type {
  SessionItemSink,
  SessionStreamHub,
  SessionStreamIngest,
} from "../../session/stream/index.js";
import type { SessionSkill } from "../../skills-sync/index.js";
import type {
  ClaimedTurn,
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../pi-managed/index.js";
import {
  dueTurnContext,
  markTurnContextDelivered,
  openTurnContext,
  reopenTurnContext,
  sendWithTurnContext,
} from "../turn-context/index.js";

import {
  type BackgroundJob,
  backgroundJobId,
  BackgroundJobs,
  type BackgroundJobSink,
} from "./background/index.js";
import type {
  ConversationObservation,
  RuntimeSessionObservation,
} from "./observation/index.js";
import {
  makeTurnSignalSink,
  noticeCompaction,
  type TurnSignalSink,
} from "./observation/index.js";
import {
  type ConversationWakeSink,
  makeWakeInbox,
  type QueueConversationWake,
  queuePendingWakes,
  type WakeInbox,
} from "./wake.js";

/**
 * What a launch's preparation gave the runtime: the Skills injected and, for
 * a coding Session whose Project's Git config holds no credential, the Git
 * directories its worker may read.
 */
export type ActivationPreparation = {
  readonly gitRead?: {
    readonly commonDirectory: string;
    readonly gitDirectory: string;
  };
  readonly skills: readonly {
    readonly digest: string;
    readonly name: string;
  }[];
  /**
   * The synced Skills this launch gets: Claude Code copies them into its
   * launch plugin; for Codex they already sit in the coding worktree.
   * Absent when it gets none.
   */
  readonly syncedSkills?: readonly SessionSkill[];
};

const noPreparation: ActivationPreparation = { skills: [] };

/**
 * Activation fields every runtime shares; each runtime adds its own selection.
 * `prepare` runs once before the runtime opens, inside the activation fiber,
 * such as a coding Session's Project setup and worker Skills; the runtime
 * opens with its result.
 */
export type ConversationActivation = Omit<
  PiManagedSessionActivationInput,
  "provider"
> & {
  /** Whether a turn's text is a command line its executor declares, which goes alone; absent, none is. */
  readonly isCommandLine?: (text: string) => boolean;
  /**
   * Drops every background mark of this Session but those on `jobIds`, the
   * jobs that still hold its wait; absent where the Session keeps no marks.
   */
  readonly keepBackgroundMarks?: (
    jobIds: readonly string[],
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Starts fresh when the runtime definitively cannot resume, after its failed scope and slot close. */
  readonly onResumeUnavailable?: Effect.Effect<void, NodeRuntimeError>;
  readonly onToolsRefreshed?: Effect.Effect<void, NodeRuntimeError>;
  readonly prepare?: Effect.Effect<ActivationPreparation, NodeRuntimeError>;
  /** Queues the wakes the runtime reports as turns on this Session; none takes no wake. */
  readonly queueWake?: QueueConversationWake;
  /** At a turn boundary, claims recovery if the runtime's tool set is stale. */
  readonly refreshTools?: (
    refuseWhen: () => boolean,
  ) => Effect.Effect<boolean, NodeRuntimeError>;
};

/** Terminal outcome of one accepted prompt, already mapped to Node errors. */
export type ConversationSettlement = {
  /** The model that answered, when the runtime reported it. */
  readonly model?: string;
  /** The vendor's running cost of its native session after the turn, when it reports one. */
  readonly reportedSessionCostUsd?: number;
  readonly responseText: string;
  /** The turn's tokens and model calls, when the runtime reported them. */
  readonly tokenUsage?: TurnTokenUsage;
};

export type ConversationPromptRun = {
  /** Optional runtime cancellation, sent before waiting for settlement. */
  readonly interrupt?: Effect.Effect<void, NodeRuntimeError>;
  /** The executor's own key of the turn (the turn ID Codex gives, the UUID of the person message Claude Code keeps), which the Node keeps so a history read can name the Maia turn of a native message. */
  readonly nativeTurnId?: string;
  readonly requestId: string;
  readonly settled: Effect.Effect<ConversationSettlement, NodeRuntimeError>;
  /**
   * Native steer: hands `message` to the running turn, which keeps its
   * in-flight work and settles once with the steered answer. Absent where the
   * runtime has none; the Node then takes the interrupt-and-restart path.
   */
  readonly steer?: (message: string) => Effect.Effect<void, NodeRuntimeError>;
};

/** A file an executor takes with a prompt: its bytes, the media type its bytes show and its name. */
export type ConversationAttachment = {
  readonly content: Uint8Array;
  readonly mediaType: TurnAttachmentMediaType;
  readonly name: string;
};

/**
 * The model and effort the Session holds when a turn dispatches, which a
 * running Claude Code or Codex Session takes for that turn on
 * (`session.settings.set`).
 */
export type ConversationTurnSettings = Pick<
  NonNullable<Session["executor"]>,
  "effort" | "model"
> & { readonly useDefaultEffort?: true };

/** The single port every Session runtime adapter implements. */
export type SessionConversation = {
  readonly binding: {
    readonly runtimeSessionId: string;
    readonly runtimeThreadId: string;
  };
  /** Runtime version reported at handshake, when the adapter learns it there. */
  readonly executableVersion?: string;
  readonly failure: Effect.Effect<never, NodeRuntimeError>;
  /** Native activity and process usage, when the adapter can observe them. */
  readonly observe?: Effect.Effect<ConversationObservation>;
  /** Model reported when the native thread opened, when the adapter learns it. */
  readonly openedModel?: string;
  readonly prompt: (input: {
    /**
     * The key of a wake the runtime reported as a run it already started:
     * the turn settles with that run and the runtime sends nothing. A
     * runtime that no longer holds the run sends `message` instead.
     */
    readonly adopt?: string;
    /** The files of the turn, present for an executor that declares `attachments`. */
    readonly attachments?: readonly ConversationAttachment[];
    readonly message: string;
    readonly requestId: string;
    /**
     * Set when a turn a Node stop cut continues as itself: `message` is its
     * resume note, and the runtime already holds the turn's first message.
     */
    readonly resumed?: "node_restart";
    /** What the Session holds now, read as the turn dispatches. */
    readonly settings?: ConversationTurnSettings;
    /** The Maia turn, which a worker's approval requests name. */
    readonly turnId: string;
  }) => Effect.Effect<ConversationPromptRun, NodeRuntimeError>;
  /**
   * Stops one background job alone by its harness key through the
   * harness's own stop, which ends that job's process tree alone. Absent where
   * the harness offers no such stop.
   */
  readonly stopBackgroundJob?: (
    nativeId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

export type ConversationRuntimeApplication<
  TActivation extends ConversationActivation,
> = {
  readonly executableVersion: string;
  readonly openConversation: (input: {
    readonly activation: TActivation;
    /** Where the adapter reports the background jobs its harness runs past a turn. */
    readonly background?: BackgroundJobSink;
    /** Where the adapter reports its native items, when the Node streams them. */
    readonly items?: SessionItemSink;
    /** What the activation's `prepare` step gave this launch. */
    readonly preparation?: ActivationPreparation;
    /** Where the adapter reports what its harness says about the running turn. */
    readonly signals?: TurnSignalSink;
    /** Where the adapter reports background work that ended between turns. */
    readonly wakes?: ConversationWakeSink;
  }) => Effect.Effect<SessionConversation, NodeRuntimeError, Scope.Scope>;
  /**
   * Fails with the fix-it step when this Node cannot launch the runtime now
   * at that access, such as a vendor binary nobody approved or a host
   * without the vendor's sandbox; Session creation checks it. `host` is a
   * host-authority Session, which needs the approved binary and no sandbox.
   */
  readonly requireUsable?: (
    access: "host" | "read" | "write",
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Stable name for supervision logs. */
  readonly runtimeName: string;
};

export type ConversationRuntimeService<
  TActivation extends ConversationActivation,
> = Omit<
  PiManagedRuntimeService,
  "activateSession" | "observeSessions" | "stopSession"
> & {
  readonly activateSession: (
    input: TActivation,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /**
   * A live Session's background jobs, and whether its harness stops one;
   * undefined when it runs no conversation here. Absent where the runtime
   * tracks no background job.
   */
  readonly listBackgroundJobs?: (sessionId: string) => Effect.Effect<
    | undefined
    | {
        readonly jobs: readonly BackgroundJob[];
        readonly stoppable: boolean;
      }
  >;
  readonly observeSessions: Effect.Effect<readonly RuntimeSessionObservation[]>;
  /** When a conversation is open, returns its native launch model if known. */
  readonly openedModelOf?: (
    sessionId: string,
  ) => Effect.Effect<undefined | { readonly model?: string }>;
  /** Absent where the runtime is always usable once enabled. */
  readonly requireUsable?: ConversationRuntimeApplication<TActivation>["requireUsable"];
  readonly steerRunningTurn: (input: {
    readonly commandId: string;
    readonly message: string;
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<
    { readonly delivery: "duplicate" | "new" },
    NodeRuntimeError
  >;
  /**
   * Hands the running turn the turn-context blocks now due, such as a goal
   * changed while it runs, under `commandId`, once. `none` means nothing
   * reached it: no turn runs, the runtime has no native steer or nothing is
   * due, so the next turn leads with the blocks. Absent where the runtime
   * keeps no live turn.
   */
  readonly steerTurnContext?: (input: {
    readonly commandId: string;
    readonly sessionId: string;
  }) => Effect.Effect<
    { readonly delivery: "duplicate" | "new" | "none" },
    NodeRuntimeError
  >;
  /**
   * Hands `message` to the running turn under `commandId`, once: a second
   * call with the same command ID on the same live turn delivers nothing and
   * reads `duplicate`. Fails when the turn is not running or the runtime has
   * no native steer.
   */
  /**
   * Stops one running background job of a live Session through its harness.
   * Fails when the Session runs no conversation here, the job does not run
   * or the harness offers no stop of one job. Absent where the runtime
   * tracks no background job.
   */
  readonly stopBackgroundJob?: (input: {
    readonly jobId: string;
    readonly sessionId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly stopSession: NonNullable<PiManagedRuntimeService["stopSession"]>;
};

/** Where an opened conversation reports; `onCompacted` runs when its harness ends a compaction. */
type ConversationSinks = {
  readonly background: BackgroundJobSink;
  readonly items?: SessionItemSink;
  readonly onCompacted: () => void;
  readonly wakes: ConversationWakeSink;
};
/** Opens the activation's conversation. */
type OpenConversation = (
  request: ConversationActivation["request"],
  sinks: ConversationSinks,
) => Effect.Effect<SessionConversation, NodeRuntimeError, Scope.Scope>;
type ActivationPlan = {
  readonly open: OpenConversation;
  readonly requestIdFor: (turnId: string) => string;
};

/** How one native steer delivery ended, which a retry under its command ID waits for. */
type SteerOutcome = Deferred.Deferred<void, NodeRuntimeError>;

type LiveTurn = {
  readonly activation: ConversationActivation;
  /** One steer of due turn-context blocks at a time, so two never hand the turn the same block. */
  readonly contextSteer: Semaphore.Semaphore;
  /** The conversation's received revisions, which a steer of due blocks moves too. */
  readonly delivered: Map<string, string>;
  readonly interruptOutcome: Deferred.Deferred<
    "acknowledged",
    NodeRuntimeError
  >;
  readonly prompt: ConversationPromptRun;
  readonly runtimeTurnId: string;
  settled: boolean;
  readonly startedAt: number;
  /**
   * The outcome of each steer this turn took or is taking, by command ID, so
   * each input lands once and a retry learns what the first delivery did.
   */
  readonly steers: Map<string, SteerOutcome>;
  readonly turn: Turn;
};

type LiveConversation = {
  readonly conversation: SessionConversation;
  readonly startedAt: number;
};

type SchedulerState = {
  /** The fiber that owns each live activation; interrupting it ends the runtime. */
  readonly activations: Map<string, Fiber.Fiber<unknown, NodeRuntimeError>>;
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  /** Each live activation's background jobs. */
  readonly background: Map<string, BackgroundJobs>;
  readonly conversations: Map<string, LiveConversation>;
  readonly executableVersion: string;
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
  /** Names each Session's newest activation, so an older wait cancels itself. */
  readonly generations: Map<string, symbol>;
  readonly liveTurns: Map<string, LiveTurn>;
  /** Stable runtime name for supervision logs. */
  readonly runtimeName: string;
  readonly sharedAdmission: SessionRuntimeAdmission;
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
};

type TurnContext = {
  readonly activation: ConversationActivation;
  readonly background: BackgroundJobs;
  readonly conversation: SessionConversation;
  /** The revision this live conversation last received from each turn-context source; a new activation starts with none. */
  readonly delivered: Map<string, string>;
  readonly ingest?: SessionStreamIngest;
  readonly requestIdFor: (turnId: string) => string;
  readonly state: SchedulerState;
  readonly wakes: WakeInbox;
};

const unavailableTurn = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The live Session turn is not available.",
  );
const interruptFailure = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Session turn interrupt outcome is unknown.",
  );
const turnNotRunning = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The turn is not running: send a turn to the Session instead of steering.",
    false,
  );
const noNativeSteer = () =>
  makeNodeRuntimeError(
    "command_not_implemented",
    "The runtime has no native steer for the running turn.",
  );

type TurnFailure = Parameters<ConversationActivation["turns"]["onFailed"]>[0];

/**
 * A runtime that refused the turn (policy, account limit) or reported why the
 * turn failed did no further work, so the failure is definite; every other
 * failure leaves the outcome unknown.
 */
const turnFailureState = (
  error: NodeRuntimeError,
): Pick<TurnFailure, "reason" | "state"> => {
  // A runtime that could not confirm its turn stopped leaves the outcome
  // unknown, even when it knows why it gave up on the turn.
  if (error.code === "deadline_exceeded")
    return { reason: "turn_deadline_exceeded", state: "outcome-unknown" };
  if (error.failure !== undefined)
    return { reason: "runtime_failed", state: "failed" };
  if (error.code === "command_not_implemented")
    return { reason: "turn_rejected", state: "failed" };
  if (error.code === "saturated")
    return { reason: "runtime_failed", state: "failed" };
  if (error.code === "frame_too_large")
    return { reason: "output_limit_exceeded", state: "outcome-unknown" };
  if (error.code === "frame_invalid")
    return { reason: "protocol_invalid", state: "outcome-unknown" };
  return { reason: "runtime_exited", state: "outcome-unknown" };
};

/**
 * The stream's `turn.completed` has no unknown status, so it carries why a
 * turn failed when the failure is definite and nothing otherwise.
 */
const definiteFailure = (error: NodeRuntimeError) =>
  turnFailureState(error).state === "failed"
    ? failureDetailOf(error)
    : undefined;

const superviseScheduler = (
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>,
  runtimeName: string,
) =>
  FiberSet.join(fibers).pipe(
    Effect.catch((error) =>
      Effect.logFatal(
        `maia.node.${runtimeName}_session_supervision_failed`,
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.forkScoped,
  );

const turnFailure = (
  error: NodeRuntimeError,
): Pick<TurnFailure, "failure" | "reason" | "state" | "usageLimit"> => ({
  ...turnFailureState(error),
  failure: failureDetailOf(error),
  ...(error.usageLimit === undefined ? {} : { usageLimit: error.usageLimit }),
});

const failTurn = (
  activation: ConversationActivation,
  turn: Turn,
  error: NodeRuntimeError,
) => activation.turns.onFailed({ ...turnFailure(error), turnId: turn.id });

/**
 * A runtime process that ends once the Node is stopping did not fail: its
 * activation stays for the next start to recover, and an in-flight turn is
 * reconciled as for a crash. A vendor error, a refusal or any other failure is
 * not an exit, so it still fails them.
 */
const endedByStop = (
  state: SchedulerState,
  failure: NodeRuntimeError,
): Effect.Effect<boolean> =>
  failure.processExit === true
    ? state.sharedAdmission.stopping
    : Effect.succeed(false);

const registerLiveTurn = Effect.fn("Conversation.registerLiveTurn")(function* (
  context: TurnContext,
  turn: Turn,
  prompt: ConversationPromptRun,
) {
  const live: LiveTurn = {
    activation: context.activation,
    contextSteer: yield* Semaphore.make(1),
    delivered: context.delivered,
    interruptOutcome: yield* Deferred.make<"acknowledged", NodeRuntimeError>(),
    prompt,
    runtimeTurnId: prompt.requestId,
    settled: false,
    startedAt: yield* Clock.currentTimeMillis,
    steers: new Map(),
    turn,
  };
  context.state.liveTurns.set(context.activation.sessionId, live);
  yield* context.activation.turns.onStarted({
    ...(prompt.nativeTurnId === undefined
      ? {}
      : { nativeTurnId: prompt.nativeTurnId }),
    runtimeTurnId: prompt.requestId,
    turnId: turn.id,
  });
  return live;
});

/** A turn may end without text after using tools, so this logs and never fails it. */
const warnTurnWithoutText = (
  context: TurnContext,
  live: LiveTurn,
  settlement: ConversationSettlement,
) =>
  settlement.responseText.length > 0
    ? Effect.void
    : Effect.logWarning(
        `maia.node.${context.state.runtimeName}_turn_completed_without_text`,
        new Map<string, unknown>([
          ["sessionId", context.activation.sessionId],
          ["turnId", live.turn.id],
          ...(settlement.tokenUsage === undefined
            ? []
            : ([
                ["modelCallCount", settlement.tokenUsage.modelCallCount],
                ["tokenUsage", settlement.tokenUsage],
              ] as const)),
        ]),
      );

const persistSettlement = (
  context: TurnContext,
  live: LiveTurn,
  settlement: ConversationSettlement,
) =>
  context.activation.turns
    .onCompleted({
      ...(settlement.model === undefined ? {} : { model: settlement.model }),
      ...(settlement.reportedSessionCostUsd === undefined
        ? {}
        : { reportedSessionCostUsd: settlement.reportedSessionCostUsd }),
      responseText: settlement.responseText,
      ...(settlement.tokenUsage === undefined
        ? {}
        : { tokenUsage: settlement.tokenUsage }),
      turnId: live.turn.id,
    })
    .pipe(Effect.tap(() => warnTurnWithoutText(context, live, settlement)));

/**
 * Reports a turn's start or end once the items the ingest still derives are
 * in. An interrupt ends the wait for those items at once and the report
 * still follows, so a stop never waits on a file and never leaves a turn
 * unreported.
 */
const streamTurn = (
  holder: { readonly ingest?: SessionStreamIngest },
  report: (ingest: SessionStreamIngest) => void,
): Effect.Effect<void> => {
  const ingest = holder.ingest;
  return ingest === undefined
    ? Effect.void
    : Effect.interruptible(ingest.settled ?? Effect.void).pipe(
        Effect.exit,
        Effect.andThen(
          Effect.sync(() => {
            report(ingest);
          }),
        ),
        Effect.uninterruptible,
      );
};

type TurnSettlement = Result.Result<ConversationSettlement, NodeRuntimeError>;

const recordSettlement = (
  context: TurnContext,
  live: LiveTurn,
  settled: TurnSettlement,
) =>
  Result.isFailure(settled)
    ? failTurn(context.activation, live.turn, settled.failure)
    : persistSettlement(context, live, settled.success);

/**
 * The status the stream reports once the ledger has recorded a settlement: a
 * refused ledger write fails the Session, and an interruption leaves the
 * turn to the ingest's close, which records it as interrupted.
 */
const recordedTurnStatus = (
  settled: TurnSettlement,
  exit: Exit.Exit<unknown, unknown>,
): SessionTurnStatus | undefined => {
  if (Exit.isFailure(exit))
    return Cause.hasInterruptsOnly(exit.cause) ? undefined : "failed";
  return Result.isSuccess(settled) ? "completed" : "failed";
};

/** Records the settlement, then reports it: the stream never leads the ledger. */
const settleAndReport = (
  context: TurnContext,
  live: LiveTurn,
  settled: TurnSettlement,
) =>
  recordSettlement(context, live, settled).pipe(
    Effect.onExit((exit) => {
      const status = recordedTurnStatus(settled, exit);
      return status === undefined
        ? Effect.void
        : streamTurn(context, (ingest) => {
            ingest.turnCompleted(
              status,
              Result.isFailure(settled)
                ? definiteFailure(settled.failure)
                : undefined,
            );
          });
    }),
  );

/**
 * A turn whose runtime process ended while the Node runs belongs to the
 * Session's recovery, which may continue it as itself: the worker ends with
 * the exit and leaves the live turn to {@link recoverStartedSession}.
 */
const leftToRecovery = (
  context: TurnContext,
  settled: Result.Failure<ConversationSettlement, NodeRuntimeError>,
): Effect.Effect<boolean> =>
  settled.failure.processExit === true &&
  context.activation.onRecovering !== undefined
    ? Effect.map(
        context.state.sharedAdmission.stopping,
        (stopping) => !stopping,
      )
    : Effect.succeed(false);

const settleTurn = Effect.fn("Conversation.settleTurn")(function* (
  context: TurnContext,
  live: LiveTurn,
) {
  const settled = yield* Effect.result(live.prompt.settled);
  // An interrupt that recorded the turn owns it, so the stream follows it.
  if (live.settled) {
    yield* streamTurn(context, (ingest) => {
      ingest.turnCompleted("interrupted");
    });
    return;
  }
  if (Result.isFailure(settled) && (yield* leftToRecovery(context, settled)))
    return yield* Effect.fail(settled.failure);
  live.settled = true;
  context.state.liveTurns.delete(context.activation.sessionId);
  // A process that the Node's stop ended leaves the turn to the next start:
  // neither the ledger nor the stream records it as failed.
  const ended =
    Result.isFailure(settled) &&
    (yield* endedByStop(context.state, settled.failure));
  if (ended) return;
  yield* settleAndReport(context, live, settled);
});

/**
 * The files a turn carries and the model and effort captured at claim time
 * (or read from the Session when a synthetic turn carries none).
 */
const dispatchedWith = (
  turns: TurnContext["activation"]["turns"],
  turn: ClaimedTurn,
) =>
  Effect.all([
    turns.readAttachments?.(turn.id) ?? Effect.succeed([]),
    turn.settings === undefined
      ? (turns.readSettings ?? Effect.undefined)
      : Effect.succeed(turn.settings),
  ]).pipe(
    Effect.map(([attachments, settings]) => ({
      ...(attachments.length === 0 ? {} : { attachments }),
      ...(settings === undefined ? {} : { settings }),
    })),
  );

/** Sends `message` as the turn, with the files and settings its dispatch holds. */
const sendTurnOf =
  (context: TurnContext, turn: ClaimedTurn) => (message: string) =>
    dispatchedWith(context.activation.turns, turn).pipe(
      Effect.flatMap((extras) =>
        context.conversation.prompt({
          ...extras,
          message,
          requestId: context.requestIdFor(turn.id),
          ...(turn.resumed === undefined ? {} : { resumed: turn.resumed }),
          turnId: turn.id,
        }),
      ),
    );

/**
 * Sends the turn to the runtime with the files it carries, led by the block of
 * each turn-context source that has one due. The stored turn stays unchanged.
 * One send carries both, so the files reach the runtime as on every turn, and
 * a revision counts as received after the runtime takes the prompt. A
 * command line the executor declares goes alone, since the executor reads a
 * command at the start of its text: the blocks stay due for the next turn.
 * The Node refuses such a line typed as plain text, so it came through a
 * confirmation; other text that starts with `/` stays text and gets them.
 */
const promptWithContext = Effect.fn("Conversation.promptWithContext")(
  function* (context: TurnContext, turn: ClaimedTurn) {
    const { turnContext } = context.activation;
    const adopt = context.wakes.adopted.get(turn.id);
    if (adopt !== undefined) {
      context.wakes.adopted.delete(turn.id);
      return yield* context.conversation.prompt({
        adopt,
        message: turn.input.text,
        requestId: context.requestIdFor(turn.id),
        turnId: turn.id,
      });
    }
    const send = sendTurnOf(context, turn);
    if (context.activation.isCommandLine?.(turn.input.text) === true)
      return yield* send(turn.input.text);
    return yield* sendWithTurnContext({
      delivered: context.delivered,
      send,
      sources: turnContext ?? [],
      text: turn.input.text,
    });
  },
);

/**
 * A change committed while the runtime opened the turn found no turn to
 * steer, so this steers what fell due since the turn read its context. A
 * failed steer leaves the blocks due for the next turn and never fails this
 * one.
 */
const steerContextChangedWhileOpening = (context: TurnContext, turn: Turn) =>
  steerTurnContext(context.state.liveTurns, {
    commandId: `turn-context:${turn.id}`,
    sessionId: context.activation.sessionId,
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `maia.node.${context.state.runtimeName}_turn_context_steer_failed`,
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", context.activation.sessionId],
          ["turnId", turn.id],
        ]),
      ),
    ),
  );

const executeTurn = Effect.fn("Conversation.executeTurn")(function* (
  context: TurnContext,
  turn: ClaimedTurn,
) {
  yield* streamTurn(context, (ingest) => {
    ingest.turnStarted(turn.id);
  });
  const opened = yield* Effect.result(promptWithContext(context, turn));
  if (opened._tag === "Failure") {
    if (yield* endedByStop(context.state, opened.failure)) return;
    yield* streamTurn(context, (ingest) => {
      ingest.turnCompleted("failed", definiteFailure(opened.failure));
    });
    yield* failTurn(context.activation, turn, opened.failure);
    return;
  }
  const live = yield* registerLiveTurn(context, turn, opened.success);
  yield* steerContextChangedWhileOpening(context, turn);
  yield* settleTurn(context, live);
});

/**
 * Drops the Session's marks on jobs that no longer hold its wait, after the
 * queue holds the wakes that report their ends, so the Session never reads as
 * done between a job's end and its wake turn. A failure goes to the log; the
 * next drain tries again.
 */
const keepHeldMarks = (
  activation: ConversationActivation,
  held: readonly string[],
): Effect.Effect<void> =>
  (activation.keepBackgroundMarks?.(held) ?? Effect.void).pipe(
    Effect.catch((error: NodeRuntimeError) =>
      Effect.logWarning(
        "maia.node.background_marks_unsettled",
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", activation.sessionId],
        ]),
      ),
    ),
  );

/** Queues the pending wakes, then releases the jobs whose ends they report and drops the marks no job holds. */
const queueWakesAndSettleMarks = (context: TurnContext) =>
  queuePendingWakes(
    context.wakes,
    context.activation.queueWake,
    context.activation.sessionId,
  ).pipe(
    Effect.andThen((reported) => {
      context.background.release(reported.map(backgroundJobId));
      return keepHeldMarks(context.activation, context.background.held());
    }),
  );

const drainNextTurn = Effect.fn("Conversation.drainNextTurn")(function* (
  context: TurnContext,
): Effect.fn.Return<boolean, NodeRuntimeError> {
  // A stopping Node claims nothing: a queued turn stays queued for the next start.
  if (yield* context.state.sharedAdmission.stopping) return false;
  yield* context.activation.turns.beforeDispatch();
  yield* queueWakesAndSettleMarks(context);
  // The validation above is asynchronous, so look again right before the claim.
  if (yield* context.state.sharedAdmission.stopping) return false;
  const turn = yield* context.activation.turns.claimNext(
    context.state.sharedAdmission.stopping,
    context.wakes.adopted.keys().next().value,
  );
  if (turn === undefined)
    return yield* context.activation.refreshTools?.(
      () => context.wakes.adopted.size > 0 || context.wakes.pending.length > 0,
    ) ?? Effect.succeed(false);
  const revalidated = yield* Effect.result(
    context.activation.turns.beforeDispatch(),
  );
  if (revalidated._tag === "Failure") {
    yield* failTurn(context.activation, turn, revalidated.failure);
    return yield* Effect.fail(revalidated.failure);
  }
  yield* executeTurn(context, turn);
  return yield* Effect.suspend(() => drainNextTurn(context));
});

const runTurnWorker = (context: TurnContext, wake: Queue.Queue<boolean>) =>
  Queue.take(wake).pipe(
    Effect.andThen(() => drainNextTurn(context)),
    Effect.repeat({ until: (refresh) => refresh }),
  );

type ActivationRun = {
  readonly activation: ConversationActivation;
  readonly background: BackgroundJobs;
  readonly ingest?: SessionStreamIngest;
  readonly plan: ActivationPlan;
  readonly state: SchedulerState;
  readonly wake: Queue.Queue<boolean>;
  readonly wakes: WakeInbox;
};

const openForRun = (run: ActivationRun, delivered: Map<string, string>) =>
  run.plan.open(run.activation.request, {
    background: run.background.sink,
    ...(run.ingest === undefined ? {} : { items: run.ingest.items }),
    onCompacted: () => {
      reopenTurnContext(delivered, run.activation.turnContext);
    },
    wakes: run.wakes.sink,
  });

/** What the activation's turn worker needs from its run and conversation. */
const turnContextOf = (
  run: ActivationRun,
  conversation: SessionConversation,
  delivered: Map<string, string>,
): TurnContext => ({
  activation: run.activation,
  background: run.background,
  conversation,
  delivered,
  ...(run.ingest === undefined ? {} : { ingest: run.ingest }),
  requestIdFor: run.plan.requestIdFor,
  state: run.state,
  wakes: run.wakes,
});

const runActivation = Effect.fn("Conversation.runActivation")(function* (
  run: ActivationRun,
) {
  const delivered = openTurnContext(run.activation.turnContext);
  const conversation = yield* openForRun(run, delivered);
  run.state.conversations.set(run.activation.sessionId, {
    conversation,
    startedAt: yield* Clock.currentTimeMillis,
  });
  yield* run.activation.onStarted({
    executableVersion:
      conversation.executableVersion ?? run.state.executableVersion,
    ...conversation.binding,
  });
  yield* Queue.offer(run.wake, true);
  yield* Effect.raceFirst(
    conversation.failure,
    runTurnWorker(turnContextOf(run, conversation, delivered), run.wake),
  );
  return "refresh-tools" as const;
});

type StartTracker = { invoked: boolean; started: boolean };

const trackStart = (
  activation: ConversationActivation,
  started: StartTracker,
): ConversationActivation => ({
  ...activation,
  onStarted: (binding) =>
    Effect.suspend(() => {
      started.invoked = true;
      return activation.onStarted(binding).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            started.started = true;
          }),
        ),
      );
    }),
});

/** Ends the live turn for its viewers, its ledger and its interrupt waiter. */
const failLiveTurn = Effect.fn("Conversation.failLiveTurn")(function* (
  run: ActivationRun,
  failure: NodeRuntimeError,
) {
  const live = run.state.liveTurns.get(run.activation.sessionId);
  if (live === undefined || live.settled) return;
  live.settled = true;
  yield* streamTurn(run, (ingest) => {
    ingest.turnCompleted("failed", definiteFailure(failure));
  });
  yield* failTurn(run.activation, live.turn, failure);
  yield* Deferred.fail(live.interruptOutcome, interruptFailure());
});

/** A turn the ledger cannot fail must not keep the Session from failing. */
const failLiveTurnOrLog = (run: ActivationRun, failure: NodeRuntimeError) =>
  failLiveTurn(run, failure).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `maia.node.${run.state.runtimeName}_live_turn_failure_unrecorded`,
        new Map<string, unknown>([
          ["code", error.code],
          ["sessionId", run.activation.sessionId],
        ]),
      ),
    ),
  );

/** Records why an activation ended and fails its Session, unless the Node is stopping. */
const settleFailedActivation = Effect.fn("Conversation.settleFailedActivation")(
  function* (run: ActivationRun, failure: NodeRuntimeError, started: boolean) {
    const fields = new Map<string, unknown>([
      ["code", failure.code],
      ["sessionId", run.activation.sessionId],
    ]);
    if (yield* endedByStop(run.state, failure)) {
      yield* Effect.logInfo(
        `maia.node.${run.state.runtimeName}_runtime_ended_while_stopping`,
        fields,
      );
      return;
    }
    yield* Effect.logWarning(
      `maia.node.${run.state.runtimeName}_activation_failed`,
      new Map([...fields, ["message", failure.message], ["started", started]]),
    );
    yield* failLiveTurnOrLog(run, failure);
    yield* run.activation.onFailed(
      started ? "runtime_exited" : "activation_failed",
      failureDetailOf(failure),
    );
  },
);

/**
 * Whether a failed activation leaves its Session recovering for another try:
 * the failure is transient (its runtime process ended, or its transport
 * failed), and either the Session had started and its activation records the
 * recovery, or it resumes an existing thread and the owner takes the retry. A
 * new thread's start is never tried again, because its outcome may be unknown.
 * Everything else fails the Session.
 */
const staysRecovering = (
  run: ActivationRun,
  failure: NodeRuntimeError,
  started: boolean,
) =>
  Effect.map(
    endedByStop(run.state, failure),
    (stopping) =>
      !stopping &&
      isTransientRuntimeFailure(failure) &&
      (started
        ? run.activation.onRecovering !== undefined
        : run.activation.request.kind === "resume" &&
          run.activation.onUnavailable !== undefined),
  );

/**
 * A started Session whose runtime ended: its work stays queued, and its cut
 * turn either continues as itself or fails. The recovery decides and records
 * it first; the stream then leaves a continuing turn open, its items closed
 * with what they streamed, or completes it as failed.
 */
const recoverStartedSession = Effect.fn("Conversation.recoverStartedSession")(
  function* (run: ActivationRun, failure: NodeRuntimeError) {
    const { activation, state } = run;
    const { onRecovering = Effect.succeed([]), sessionId } = activation;
    const live = state.liveTurns.get(sessionId);
    const cut = live === undefined || live.settled ? undefined : live;
    if (cut !== undefined) cut.settled = true;
    state.liveTurns.delete(sessionId);
    state.conversations.delete(sessionId);
    const recovered = yield* Effect.exit(onRecovering);
    if (cut === undefined) return yield* recovered;
    const continues =
      Exit.isSuccess(recovered) && recovered.value.includes(cut.turn.id);
    yield* streamTurn(run, (ingest) => {
      if (continues) ingest.turnSuspended();
      else ingest.turnCompleted("failed", definiteFailure(failure));
    });
    yield* Deferred.fail(cut.interruptOutcome, interruptFailure());
    return yield* recovered;
  },
);

/** A launch the Session no longer wants ends here, before any runtime opens. */
const runWantedActivation = Effect.fn("Conversation.runWantedActivation")(
  function* (run: ActivationRun) {
    const wanted = yield* run.activation.stillWanted ?? Effect.succeed(true);
    if (wanted) return yield* runActivation(run);
    yield* Effect.logInfo(
      `maia.node.${run.state.runtimeName}_launch_withdrawn`,
      new Map([["sessionId", run.activation.sessionId]]),
    );
    return;
  },
);

/**
 * Runs one try. Answers the error that leaves the Session recovering for
 * another, so the retry can say why; nothing when no retry follows.
 */
const runScheduledActivation = Effect.fn("Conversation.runScheduledActivation")(
  function* (run: ActivationRun) {
    const tracker: StartTracker = { invoked: false, started: false };
    const outcome = yield* Effect.result(
      runWantedActivation({
        ...run,
        activation: trackStart(run.activation, tracker),
      }),
    );
    if (outcome._tag === "Success") return outcome.success;
    const { invoked, started } = tracker;
    if (
      !invoked &&
      run.activation.request.kind === "resume" &&
      outcome.failure.code === "native_resume_unavailable" &&
      run.activation.onResumeUnavailable !== undefined
    )
      return outcome.failure;
    if (yield* staysRecovering(run, outcome.failure, started)) {
      if (started) yield* recoverStartedSession(run, outcome.failure);
      return outcome.failure;
    }
    yield* settleFailedActivation(run, outcome.failure, started);
    return void 0;
  },
);

const cleanupActivation = Effect.fn("Conversation.cleanupActivation")(
  function* (state: SchedulerState, activation: ConversationActivation) {
    const wake = state.wakeups.get(activation.sessionId);
    state.wakeups.delete(activation.sessionId);
    state.liveTurns.delete(activation.sessionId);
    state.conversations.delete(activation.sessionId);
    state.background.delete(activation.sessionId);
    state.activations.delete(activation.sessionId);
    state.active.delete(activation.sessionId);
    yield* state.sharedAdmission.release(activation.sessionId);
    if (wake !== undefined) yield* Queue.shutdown(wake);
    // A closed conversation runs no job, so no mark of it holds a wait.
    yield* keepHeldMarks(activation, []);
  },
);

/**
 * A Session without a stream still runs; its viewers see durable history.
 * The stream also carries the HTML pages the agent writes where it works.
 */
const openStreamIngest = (
  state: SchedulerState,
  { sessionId, workingDirectory }: ConversationActivation,
): Effect.Effect<
  { readonly ingest?: SessionStreamIngest },
  never,
  Scope.Scope
> =>
  state.streams === undefined
    ? Effect.succeed({})
    : state.streams.openIngest(sessionId, workingDirectory).pipe(
        Effect.map((ingest) => ({ ingest })),
        Effect.catch((error) =>
          Effect.logWarning(
            `maia.node.${state.runtimeName}_stream_unavailable`,
            new Map<string, unknown>([
              ["code", error.code],
              ["sessionId", sessionId],
            ]),
          ).pipe(Effect.as({})),
        ),
      );

const startActivation = Effect.fn("Conversation.startActivation")(function* (
  state: SchedulerState,
  activation: ConversationActivation,
  plan: ActivationPlan,
) {
  const wake = yield* Queue.dropping<boolean>(1);
  state.wakeups.set(activation.sessionId, wake);
  const background = new BackgroundJobs(() => {
    Queue.offerUnsafe(wake, true);
  });
  state.background.set(activation.sessionId, background);
  const stream = yield* openStreamIngest(state, activation);
  return yield* runScheduledActivation({
    activation,
    background,
    ...stream,
    plan,
    state,
    wake,
    wakes: makeWakeInbox(wake),
  });
});

type ActivationTarget = {
  readonly activation: ConversationActivation;
  readonly plan: ActivationPlan;
  readonly state: SchedulerState;
};

/** A newer activation, a withdrawn launch or a stopping Node cancels the native-resume handoff. */
const handoffResumeUnavailable = Effect.fn(
  "Conversation.handoffResumeUnavailable",
)(function* ({ activation, state }: ActivationTarget, token: symbol) {
  if (
    state.generations.get(activation.sessionId) !== token ||
    (yield* state.sharedAdmission.stopping)
  )
    return;
  const wanted = yield* activation.stillWanted ?? Effect.succeed(true);
  if (
    wanted &&
    state.generations.get(activation.sessionId) === token &&
    !(yield* state.sharedAdmission.stopping)
  )
    yield* activation.onResumeUnavailable ?? Effect.void;
});

/** Ends the try; `token` still names the Session's newest activation while it stands. */
const runTry = (target: ActivationTarget, token: symbol) =>
  Effect.scoped(
    startActivation(target.state, target.activation, target.plan),
  ).pipe(
    Effect.ensuring(cleanupActivation(target.state, target.activation)),
    Effect.flatMap((unavailable) => {
      if (unavailable === undefined) return Effect.void;
      if (unavailable === "refresh-tools")
        return Effect.gen(function* () {
          const { activation, state } = target;
          if (
            state.generations.get(activation.sessionId) === token &&
            !(yield* state.sharedAdmission.stopping)
          )
            yield* activation.onToolsRefreshed ?? Effect.void;
        });
      if (unavailable.code === "native_resume_unavailable")
        return handoffResumeUnavailable(target, token);
      return retryAfterWait(target.state, target.activation, {
        cause: unavailable,
        token,
      });
    }),
  );

/**
 * Starts the activation fiber and registers it, with nothing that waits in
 * between, so a cancelled launch never leaves a Session marked active with
 * no fiber a stop could find. The fiber waits for the registration to finish,
 * so its launch check always follows it. A stop that ends the fiber before
 * its try begins, or a Node that is stopping, still frees the Session's slot.
 * A try that began frees its own slot, so the retry that follows keeps the
 * slot of the activation it registers.
 */
const registerActivation = (target: ActivationTarget, token: symbol) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const { activation, state } = target;
      const { sessionId } = activation;
      state.active.add(sessionId);
      state.generations.set(sessionId, token);
      const registered = yield* Deferred.make<boolean>();
      const fiber = yield* FiberSet.run(
        state.fibers,
        Deferred.await(registered).pipe(
          Effect.andThen(state.sharedAdmission.stopping),
          Effect.onInterrupt(() => cleanupActivation(state, activation)),
          Effect.flatMap((stopping) =>
            stopping
              ? cleanupActivation(state, activation)
              : runTry(target, token),
          ),
          Effect.ensuring(releaseGeneration(state, sessionId, token)),
        ),
      );
      if (state.active.has(sessionId)) state.activations.set(sessionId, fiber);
      yield* Deferred.succeed(registered, true);
    }),
  );

const schedule = (
  state: SchedulerState,
  activation: ConversationActivation,
  plan: ActivationPlan,
) =>
  state.admission.withPermit(
    Effect.gen(function* () {
      const { sessionId } = activation;
      if (state.active.has(sessionId)) return;
      const token = Symbol(sessionId);
      const admitted = yield* state.sharedAdmission
        .admit(sessionId)
        .pipe(Effect.catch(waitForCapacity(state, activation, token)));
      if (!admitted) return;
      yield* registerActivation({ activation, plan, state }, token);
    }),
  );

/** How long a stop waits for the worker's teardown before it answers. */
const STOP_TEARDOWN_DEADLINE = Duration.millis(
  processResourcePolicy.sessionStopWaitMilliseconds,
);

/**
 * Ends a live Session's runtime: interrupting its activation fiber closes the
 * conversation scope, which terminates the runtime process tree. The fiber is
 * selected before `confirm` runs and `confirm` answering false leaves it
 * running. Answers whether the runtime ended; a slower teardown continues
 * after the deadline so a stuck finalizer never holds the caller's request.
 */
const stopSession = (
  state: SchedulerState,
  sessionId: string,
  confirm: Effect.Effect<boolean, NodeRuntimeError> = Effect.succeed(true),
): Effect.Effect<boolean, NodeRuntimeError> =>
  Effect.suspend(() => {
    const fiber = state.activations.get(sessionId);
    return fiber === undefined
      ? Effect.succeed(true)
      : confirm.pipe(
          Effect.flatMap((confirmed) =>
            confirmed
              ? Fiber.interrupt(fiber).pipe(
                  Effect.timeoutOption(STOP_TEARDOWN_DEADLINE),
                  Effect.map(Option.isSome),
                )
              : Effect.succeed(true),
          ),
        );
  });

const backgroundJobUnavailable = (message: string) =>
  Effect.fail(makeNodeRuntimeError("resource_not_found", message));

/** Stops one running job through the harness that runs it; never by pattern or by process ID. */
const stopBackgroundJob = (
  state: SchedulerState,
  input: { readonly jobId: string; readonly sessionId: string },
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() => {
    const stop = state.conversations.get(input.sessionId)?.conversation
      .stopBackgroundJob;
    const job = state.background.get(input.sessionId)?.find(input.jobId);
    if (job?.state !== "running")
      return backgroundJobUnavailable(
        "This Session runs no such background job now.",
      );
    return stop === undefined
      ? Effect.fail(
          makeNodeRuntimeError(
            "command_not_implemented",
            "This Session's harness offers no way to stop one background job; stop the Session instead.",
          ),
        )
      : stop(job.nativeId);
  });

const wake = Effect.fn("Conversation.wake")(function* (
  wakeups: Map<string, Queue.Queue<boolean>>,
  sessionId: string,
) {
  const queue = wakeups.get(sessionId);
  if (queue !== undefined) yield* Queue.offer(queue, true);
});

/**
 * Records the interrupt, then stops the runtime turn and waits for it. Once
 * recorded, the turn counts as settled, so the worker that wakes on the same
 * runtime settlement leaves it alone instead of settling it again (which the
 * turn ledger rejects, failing the Session).
 */
const abortLiveTurn = (live: LiveTurn) =>
  live.activation.turns.onInterrupted(live.turn.id).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        live.settled = true;
      }),
    ),
    Effect.andThen(live.prompt.interrupt ?? Effect.void),
    Effect.andThen(
      live.prompt.settled.pipe(
        Effect.catch(() => Effect.void),
        Effect.asVoid,
      ),
    ),
  );

const interrupt = Effect.fn("Conversation.interrupt")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly runtimeTurnId: string; readonly sessionId: string },
) {
  const live = liveTurns.get(input.sessionId);
  if (live?.runtimeTurnId !== input.runtimeTurnId || live.settled) {
    return yield* Effect.fail(unavailableTurn());
  }
  const aborted = yield* Effect.result(abortLiveTurn(live));
  if (aborted._tag === "Failure") {
    yield* Deferred.fail(live.interruptOutcome, aborted.failure);
    return yield* Effect.fail(interruptFailure());
  }
  if (liveTurns.get(input.sessionId) === live)
    liveTurns.delete(input.sessionId);
  yield* Deferred.succeed(live.interruptOutcome, "acknowledged");
  return { acknowledged: true as const };
});

const steerOutcomeUnknown = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The steer stopped before the runtime answered; its input may have landed.",
  );

/**
 * Records how one delivery ended. A typed failure means the runtime did not
 * take the input, so the ID is free for a retry; an interruption leaves the
 * outcome unknown, so the ID stays and no retry delivers twice.
 */
const settleSteer = (
  live: LiveTurn,
  steer: { readonly commandId: string; readonly outcome: SteerOutcome },
  exit: Exit.Exit<void, NodeRuntimeError>,
) =>
  Effect.suspend(() => {
    if (Exit.isSuccess(exit)) return Deferred.done(steer.outcome, exit);
    if (Option.isSome(Exit.findErrorOption(exit))) {
      live.steers.delete(steer.commandId);
      return Deferred.done(steer.outcome, exit);
    }
    return Deferred.fail(steer.outcome, steerOutcomeUnknown());
  });

/**
 * Hands the message to the live turn's native steer, once per command ID. The
 * scheduler records the delivery before the hand-off, in the same synchronous
 * step as the check. A retry under the same ID waits for that delivery and
 * reads `duplicate` when it landed; otherwise it fails as the delivery did,
 * so nothing records a steer whose input never arrived.
 */
const steerLiveTurn = Effect.fn("Conversation.steer")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: {
    readonly commandId: string;
    readonly message: string;
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  },
) {
  const live = liveTurns.get(input.sessionId);
  if (live?.runtimeTurnId !== input.runtimeTurnId || live.settled)
    return yield* Effect.fail(turnNotRunning());
  const { steer } = live.prompt;
  if (steer === undefined) return yield* Effect.fail(noNativeSteer());
  const earlier = live.steers.get(input.commandId);
  if (earlier !== undefined) {
    yield* Deferred.await(earlier);
    return { delivery: "duplicate" as const };
  }
  const outcome: SteerOutcome = Deferred.makeUnsafe();
  live.steers.set(input.commandId, outcome);
  yield* steer(input.message).pipe(
    Effect.onExit((exit) =>
      settleSteer(live, { commandId: input.commandId, outcome }, exit),
    ),
  );
  return { delivery: "new" as const };
});

/** What a steer of due turn-context blocks says after them. */
const TURN_CONTEXT_STEER_NOTE =
  "This changed while the turn runs and replaces what the turn started with.";

/**
 * Hands the live turn the turn-context blocks now due through its native
 * steer, once per command ID, and counts them received once it took them. A
 * Session with no running turn, a runtime with no native steer or nothing due
 * gets nothing; the next turn leads with what is due.
 */
const steerTurnContext = Effect.fn("Conversation.steerTurnContext")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly commandId: string; readonly sessionId: string },
) {
  const live = liveTurns.get(input.sessionId);
  if (live === undefined || live.settled || live.prompt.steer === undefined)
    return { delivery: "none" as const };
  return yield* live.contextSteer.withPermits(1)(
    Effect.gen(function* () {
      const due = yield* dueTurnContext(
        live.delivered,
        live.activation.turnContext ?? [],
      );
      if (due.length === 0) return { delivery: "none" as const };
      const steered = yield* steerLiveTurn(liveTurns, {
        commandId: input.commandId,
        message: [
          ...due.map(({ block }) => block),
          TURN_CONTEXT_STEER_NOTE,
        ].join("\n\n"),
        runtimeTurnId: live.runtimeTurnId,
        sessionId: input.sessionId,
      });
      markTurnContextDelivered(live.delivered, due);
      return steered;
    }),
  );
});

const observeSession = (
  state: SchedulerState,
  sessionId: string,
  live: LiveConversation,
): Effect.Effect<RuntimeSessionObservation> =>
  (live.conversation.observe ?? Effect.void).pipe(
    Effect.map((observation) => {
      const turn = state.liveTurns.get(sessionId);
      return {
        ...(observation === undefined ? {} : { observation }),
        runtimeThreadId: live.conversation.binding.runtimeThreadId,
        sessionId,
        startedAt: live.startedAt,
        ...(turn === undefined || turn.settled
          ? {}
          : {
              turn: {
                runtimeTurnId: turn.runtimeTurnId,
                startedAt: turn.startedAt,
                turnId: turn.turn.id,
              },
            }),
      };
    }),
  );

const observeSessions = (
  state: SchedulerState,
): Effect.Effect<readonly RuntimeSessionObservation[]> =>
  Effect.suspend(() =>
    Effect.forEach([...state.conversations], ([sessionId, live]) =>
      observeSession(state, sessionId, live),
    ),
  );

const makeSchedulerState = Effect.fn("Conversation.makeSchedulerState")(
  function* (input: {
    readonly admission?: SessionRuntimeAdmission;
    readonly executableVersion: string;
    readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
    readonly runtimeName: string;
    readonly streams?: Pick<SessionStreamHub, "openIngest">;
  }): Effect.fn.Return<SchedulerState> {
    return {
      activations: new Map(),
      active: new Set<string>(),
      admission: yield* Semaphore.make(1),
      background: new Map(),
      conversations: new Map(),
      executableVersion: input.executableVersion,
      fibers: input.fibers,
      generations: new Map(),
      liveTurns: new Map(),
      runtimeName: input.runtimeName,
      sharedAdmission:
        input.admission ?? (yield* makeSessionRuntimeAdmission()),
      ...(input.streams === undefined ? {} : { streams: input.streams }),
      wakeups: new Map(),
    };
  },
);

/** Opens a conversation with the activation's preparation and its sinks. */
const openWith =
  <TActivation extends ConversationActivation>(
    application: ConversationRuntimeApplication<TActivation>,
    activation: TActivation,
  ): OpenConversation =>
  (request, { background, items, onCompacted, wakes }) =>
    Effect.all([
      activation.prepare ?? Effect.succeed(noPreparation),
      makeTurnSignalSink(activation.turns),
    ]).pipe(
      Effect.flatMap(([preparation, signals]) =>
        application.openConversation({
          activation: { ...activation, request },
          background,
          ...(items === undefined ? {} : { items }),
          preparation,
          signals: noticeCompaction(signals, onCompacted),
          wakes,
        }),
      ),
    );

/** The live conversation's jobs and whether its harness stops one alone; undefined with no live conversation. */
const listBackgroundJobs = (state: SchedulerState, sessionId: string) =>
  Effect.sync(() => {
    const jobs = state.background.get(sessionId);
    const live = state.conversations.get(sessionId);
    return jobs === undefined || live === undefined
      ? undefined
      : {
          jobs: jobs.list(),
          stoppable: live.conversation.stopBackgroundJob !== undefined,
        };
  });

const serviceFor = <TActivation extends ConversationActivation>(
  state: SchedulerState,
  application: ConversationRuntimeApplication<TActivation>,
  requestIdFor: (turnId: string) => string,
): ConversationRuntimeService<TActivation> => ({
  activateSession: (activation: TActivation) =>
    schedule(state, activation, {
      open: openWith(application, activation),
      requestIdFor,
    }),
  interruptRunningTurn: (input) => interrupt(state.liveTurns, input),
  listBackgroundJobs: (sessionId) => listBackgroundJobs(state, sessionId),
  observeSessions: observeSessions(state),
  openedModelOf: (sessionId) =>
    Effect.sync(() => {
      const live = state.conversations.get(sessionId);
      if (live === undefined) return;
      const { openedModel } = live.conversation;
      return openedModel === undefined ? {} : { model: openedModel };
    }),
  requireUsable: application.requireUsable ?? (() => Effect.void),
  steerRunningTurn: (input) => steerLiveTurn(state.liveTurns, input),
  steerTurnContext: (input) => steerTurnContext(state.liveTurns, input),
  stopBackgroundJob: (input) => stopBackgroundJob(state, input),
  stopSession: (sessionId, confirm) => stopSession(state, sessionId, confirm),
  wakeSession: (sessionId) => wake(state.wakeups, sessionId),
});

/**
 * Durable-Session scheduler shared by every runtime adapter: one conversation
 * per activation, serial turns, shared admission and exact interrupt settlement.
 */
export const makeConversationRuntimeService = <
  TActivation extends ConversationActivation,
>(
  application: ConversationRuntimeApplication<TActivation>,
  options: {
    readonly admission?: SessionRuntimeAdmission;
    readonly requestIdFor: (turnId: string) => string;
    /** The Node's item streams; a runtime without an adapter passes none. */
    readonly streams?: Pick<SessionStreamHub, "openIngest">;
  },
): Effect.Effect<ConversationRuntimeService<TActivation>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<unknown, NodeRuntimeError>();
    yield* superviseScheduler(fibers, application.runtimeName);
    const state = yield* makeSchedulerState({
      ...(options.admission === undefined
        ? {}
        : { admission: options.admission }),
      executableVersion: application.executableVersion,
      fibers,
      runtimeName: application.runtimeName,
      ...(options.streams === undefined ? {} : { streams: options.streams }),
    });
    return serviceFor(state, application, options.requestIdFor);
  });
