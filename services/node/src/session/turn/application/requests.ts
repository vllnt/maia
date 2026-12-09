import type {
  LocalNodeRequestPayload,
  Session,
  Turn,
  TurnAttachmentPolicyResult,
  TurnAttachmentReadResult,
  TurnInterruptResult,
  TurnQueueEditResult,
  TurnQueuePromoteResult,
  TurnResult,
  TurnSendParameters,
  TurnSendResult,
  TurnSteerConfirmResult,
  TurnSteerPreviewResult,
} from "@maiaos/protocol";
import {
  EXECUTOR_IDS,
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  parseSessionCommandLine,
} from "@maiaos/protocol";
import { Clock, Effect, Option, Result } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { defaultTurnAttachmentLimits } from "../../../configuration/index.js";
import type {
  ExecutorRegistry,
  ExecutorRuntimeService,
} from "../../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../../harness/pi-managed/index.js";
import {
  fenceUnknownOutcome,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { NodeDatabaseResource } from "../../../storage/database/index.js";
import type { PersistedCommandResult } from "../../../storage/journal/index.js";
import {
  denyHostSession,
  requireOperatorForHostSession,
  requirePrompterForHostSession,
} from "../../host-authority/index.js";
import {
  type CheckedTurnSendParameters,
  checkTurnText,
  nativeSendCommand,
  nativeSteerCommand,
  type TurnInterruptClaim,
  turnInterruptRequestDigest,
  turnPromoteDeliveryDigest,
  turnQueueEditRequestDigest,
  turnQueuePromoteRequestDigest,
  turnSendRequestDigest,
  turnSendResultFromCommand,
} from "../storage/index.js";

import {
  cancelQueuedTurnRequest,
  LOCAL_USER_ACTOR_ID,
  type TurnQueueDatabase,
} from "./queue.js";
import {
  STEER_PREVIEW_TTL_MS,
  type SteerBinding,
  steerDigest,
  steerProofBinding,
} from "./steer.js";
import { waitTurns } from "./wait.js";

type TurnRequest = Extract<
  LocalNodeRequestPayload,
  {
    readonly method:
      | "turn.attachment.policy"
      | "turn.attachment.read"
      | "turn.cancel"
      | "turn.interrupt"
      | "turn.queue.edit"
      | "turn.queue.list"
      | "turn.queue.promote"
      | "turn.send"
      | "turn.show"
      | "turn.steer.confirm"
      | "turn.steer.preview"
      | "turn.wait";
  }
>;

type TurnRequestDatabase = Pick<
  NodeDatabaseResource,
  | "acknowledgeTurnInterrupt"
  | "claimPreparedTurnInterrupt"
  | "commit"
  | "fenceTurnInterruptUnknown"
  | "findCommand"
  | "prepareTurnInterrupt"
  | "previewProofs"
  | "readTurnInterrupt"
  | "sendTurn"
  | "settleTurnInterrupt"
  | "showSession"
  | "showTurn"
> &
  Partial<
    Pick<
      NodeDatabaseResource,
      | "approvals"
      | "checkTurnSend"
      | "launches"
      | "readSessionAttachment"
      | "readSessionIdentity"
      | "requirePersonWhilePaused"
      | "spendGoalBudget"
      | "stopSessionByNode"
      | "turnAttachmentLimits"
    >
  > &
  TurnQueueDatabase;

type TurnInterruptRuntime = {
  readonly interruptRunningTurn: (input: {
    readonly runtimeTurnId: string;
    readonly sessionId: string;
  }) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
};

export type TurnRequestServices = {
  readonly database: TurnRequestDatabase;
  readonly executors?: ExecutorRegistry;
  /** Refuses a new turn when the host lacks memory; replays and interrupts never pass it. */
  readonly memoryHeadroom?: Effect.Effect<void, NodeRuntimeError>;
  readonly pi?: Pick<
    PiManagedRuntimeService,
    "interruptRunningTurn" | "wakeSession"
  >;
  /** Brings back a Session a send finds not running; without it the Node refuses such a send. */
  readonly resumeForSend?: ResumeForSend;
};

/**
 * Resumes or starts a Session that does not run before a send queues its
 * turn, once `requireHarness` holds. Returns its stop revision, now or on an
 * earlier try, so a later stop fences the send's wake proof.
 */
export type ResumeForSend = (
  parameters: TurnSendParameters,
  options: {
    readonly actorId: string;
    readonly requireHarness: Effect.Effect<unknown, NodeRuntimeError>;
    readonly usageLimitTurnId?: string;
  },
) => Effect.Effect<string | undefined, NodeRuntimeError>;

type SelectedTurnRuntime = {
  readonly interruptRunningTurn: TurnInterruptRuntime["interruptRunningTurn"];
  readonly wakeSession: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

const turnUnavailable = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("command_not_implemented", message);
const runtimeSelectionUnavailable = () =>
  turnUnavailable("Turn runtime selection is not available from this node.");
const managedPiUnavailable = () =>
  turnUnavailable("Managed Pi turns are not enabled by this node.");

const selectExecutorRuntime = Effect.fn("Turn.selectExecutorRuntime")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
    const { executor } = (yield* services.database.showSession(sessionId))
      .session;
    if (executor === undefined || services.executors === undefined)
      return yield* Effect.fail(
        turnUnavailable(
          executor === undefined
            ? "Legacy Session turns cannot be mutated by this node."
            : "The Session executor runtime is not enabled by this node.",
        ),
      );
    return yield* services.executors.runtime(executor.kind);
  },
);

const selectTurnRuntime = Effect.fn("Turn.selectRuntime")(function* (
  services: TurnRequestServices,
  sessionId: string,
): Effect.fn.Return<SelectedTurnRuntime, NodeRuntimeError> {
  const readSessionIdentity = services.database.readSessionIdentity;
  if (readSessionIdentity === undefined)
    return yield* Effect.fail(runtimeSelectionUnavailable());
  const identity = yield* readSessionIdentity(sessionId);
  if (identity.runtime === EXECUTOR_IDS.pi && identity.profile === "pi-rpc") {
    const pi = services.pi;
    if (pi !== undefined) return pi;
    return yield* Effect.fail(managedPiUnavailable());
  }
  return yield* selectExecutorRuntime(services, sessionId);
});

const requireReadableSession = Effect.fn("Turn.requireReadableSession")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const readSessionIdentity = services.database.readSessionIdentity;
    if (readSessionIdentity === undefined) {
      return yield* Effect.fail(runtimeSelectionUnavailable());
    }
    yield* readSessionIdentity(sessionId);
  },
);

/**
 * A Session takes attachments when its executor declares `attachments`; a
 * refusal names the executor, and the Node stores nothing for the turn.
 */
const requireAttachmentSupport = Effect.fn("Turn.requireAttachmentSupport")(
  function* (
    services: TurnRequestServices,
    sessionId: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const { executor } = (yield* services.database.showSession(sessionId))
      .session;
    if (executor === undefined || services.executors === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "turn_attachment_refused",
          "This node sends attachments to a Session that has an executor.",
        ),
      );
    yield* services.executors
      .require(executor.kind, "attachments")
      .pipe(
        Effect.mapError(({ message }) =>
          makeNodeRuntimeError("turn_attachment_refused", message),
        ),
      );
  },
);

const decodePersistedTurnSend = Effect.fn("Turn.decodePersistedSend")(
  (
    commandId: string,
    persisted: Parameters<typeof turnSendResultFromCommand>[1],
  ) =>
    Effect.try({
      catch: () =>
        makeNodeRuntimeError(
          "storage_corrupt",
          "The persisted turn-send result is invalid.",
        ),
      try: () => turnSendResultFromCommand(commandId, persisted),
    }),
);

/** The turn a `turn.send` already queued under its command ID for this input, as a retry reconciles with it; none before. */
export const findPersistedTurnSend = Effect.fn("Turn.findPersistedSend")(
  function* (
    database: TurnRequestDatabase,
    request: Extract<TurnRequest, { readonly method: "turn.send" }>,
    actorId: string,
  ) {
    const existing = yield* database.findCommand({
      actorId,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest: turnSendRequestDigest(request.parameters),
    });
    if (existing === undefined) return;
    return yield* decodePersistedTurnSend(
      request.parameters.commandId,
      existing,
    );
  },
);

type Sender = {
  readonly actorId: string;
  readonly interruptRunning: boolean;
  /** The stop revision at which this send woke its Session (`ResumeForSend`). */
  readonly resumeStopRevision?: string;
  /** The text is a declared command line, which runs alone. */
  readonly runsCommand?: boolean;
  /** `false` for a turn that does no work toward the goal: the Node's mirror of a person's goal change. */
  readonly spendsGoalBudget?: false;
  readonly usageLimitTurnId?: string;
};

const persistOrReplayTurn = Effect.fn("Turn.persistOrReplay")(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
  sender: Sender,
) {
  const existing = yield* findPersistedTurnSend(
    database,
    request,
    sender.actorId,
  );
  if (existing !== undefined) return existing;
  return yield* database.sendTurn({
    ...sender,
    parameters: request.parameters,
    requestDigest: turnSendRequestDigest(request.parameters),
  });
});

export const wakeQueuedTurn = Effect.fn("Turn.wakeQueued")(
  (runtime: Pick<SelectedTurnRuntime, "wakeSession">, sessionId: string) =>
    runtime
      .wakeSession(sessionId)
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "maia.node.turn_wakeup_unavailable",
            new Map<string, unknown>([["code", error.code]]),
          ),
        ),
      ),
);

/** Wakes the runtime that runs a Session's queue, if one does: a queued turn may run now. */
export const wakeSessionQueue = (
  services: TurnRequestServices,
  sessionId: string,
): Effect.Effect<void> =>
  selectTurnRuntime(services, sessionId).pipe(
    Effect.flatMap((runtime) => wakeQueuedTurn(runtime, sessionId)),
    Effect.ignore,
  );

/**
 * Selects the runtime that will run a turn queued outside turn.send, such as
 * a Run ledger dispatch. Call it before queueing, as turn.send does, so a
 * Node without that runtime refuses the work instead of leaving it queued.
 */
export const selectSessionTurnRuntime = Effect.fn("Turn.selectDispatchRuntime")(
  function* (services: TurnRequestServices, sessionId: string) {
    yield* denyHostSession(services.database, sessionId);
    return yield* selectTurnRuntime(services, sessionId);
  },
);

/**
 * The Session's text as turn text, or the declared-command refusal (D-327).
 * A line with a leading slash word reads the Session for its executor; other text does not.
 */
const checkTurnLine = Effect.fn("Turn.checkText")(function* (
  services: TurnRequestServices,
  text: string,
  session: Effect.Effect<Session, NodeRuntimeError>,
) {
  const kind =
    parseSessionCommandLine(text) === undefined ||
    services.executors === undefined
      ? undefined
      : (yield* session).executor?.kind;
  const checked = checkTurnText(services.executors, kind, text);
  return typeof checked === "string" ? checked : yield* Effect.fail(checked);
});

/**
 * Sends a turn as `actorId`: the operator, or a parent Session steering its
 * child (D-151). `delivery: "now"` reaches the running turn; any other send
 * queues behind it (D-437).
 */
export const sendTurnRequest = Effect.fn("Turn.send")(function* (
  services: TurnRequestServices,
  request: SendRequest,
  actor:
    Pick<Sender, "actorId" | "usageLimitTurnId"> | string = LOCAL_USER_ACTOR_ID,
): Effect.fn.Return<TurnSendResult, NodeRuntimeError> {
  const sender = typeof actor === "string" ? { actorId: actor } : actor;
  const { delivery, input, sessionId } = request.parameters;
  const text = yield* checkTurnLine(
    services,
    input.text,
    Effect.map(
      services.database.showSession(sessionId),
      ({ session }) => session,
    ),
  );
  const checked = {
    ...request,
    parameters: { ...request.parameters, input: { ...input, text } },
  };
  return delivery === "now"
    ? yield* sendNowRequest(services, checked, sender.actorId)
    : yield* queueCheckedTurn(services, checked, {
        ...sender,
        interruptRunning: false,
      });
});

/** The Session states a stop ends; a stopped or archived Session has nothing to end. */
const STOPPABLE_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "recovering",
  "running",
  "starting",
]);

/**
 * Stops a Session whose goal spent its budget, as a person's stop would: the
 * durable stop commits, then the runtime ends. The stop's command ID names
 * the Session revision, so a retry finds its receipt instead of a second stop.
 */
const stopForGoalBudget = Effect.fn("Turn.stopForGoalBudget")(function* (
  services: TurnRequestServices,
  session: Session,
  actorId: string,
) {
  const { launches, stopSessionByNode } = services.database;
  if (stopSessionByNode !== undefined && STOPPABLE_STATES.has(session.state))
    yield* stopSessionByNode({
      actorId,
      parameters: {
        commandId: `goal_budget_${session.id}_${session.revision}`,
        expectedRevision: session.revision,
        sessionId: session.id,
      },
    });
  const stillStopped = services.database
    .showSession(session.id)
    .pipe(Effect.map((shown) => shown.session.state === "stopped"));
  if (launches !== undefined) yield* launches.cancel(session.id, stillStopped);
  if (session.executor === undefined || services.executors === undefined)
    return;
  const runtime = yield* services.executors.runtime(session.executor.kind);
  yield* runtime.stopSession(session.id, stillStopped);
});

/**
 * Counts a new turn against the Session's goal budget (X2b). The Node refuses
 * a turn past the budget and stops the Session: the goal stands at `budget`
 * until a person or the parent clears it.
 */
export const admitGoalBudget = Effect.fn("Turn.admitGoalBudget")(function* (
  services: TurnRequestServices,
  sessionId: string,
  actorId: string,
) {
  const spend = services.database.spendGoalBudget;
  if (spend === undefined || (yield* spend(sessionId)) !== "exhausted") return;
  const { session } = yield* services.database.showSession(sessionId);
  yield* stopForGoalBudget(services, session, actorId);
  return yield* Effect.fail(
    makeNodeRuntimeError(
      GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
      "The Session's goal spent its budget, so the Node stopped the Session; clear the goal and set a new one to continue.",
    ),
  );
});

/**
 * Brings a Session that does not run back first, then selects the runtime
 * that runs the turn and checks the queue's refusals, writing no turn.
 */
const admitSend = Effect.fn("Turn.admitSend")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  { actorId, usageLimitTurnId }: Pick<Sender, "actorId" | "usageLimitTurnId">,
) {
  const { sessionId } = request.parameters;
  const resumeStopRevision =
    services.resumeForSend === undefined
      ? undefined
      : yield* services.resumeForSend(request.parameters, {
          actorId,
          requireHarness: selectTurnRuntime(services, sessionId),
          ...(usageLimitTurnId === undefined ? {} : { usageLimitTurnId }),
        });
  const runtime = yield* selectTurnRuntime(services, sessionId);
  yield* services.memoryHeadroom ?? Effect.void;
  yield* services.database.checkTurnSend?.(
    request.parameters,
    resumeStopRevision,
    usageLimitTurnId,
  ) ?? Effect.void;
  return { resumeStopRevision, runtime };
});

/**
 * Queues a turn whose text the guard checked, or replays the one its command
 * ID recorded. `interruptRunning` belongs to a `delivery: "now"` send whose
 * turn the Node then interrupts. It checks the queue's refusals before the
 * goal budget counts the turn, so a refused turn, retried or not, spends no
 * budget.
 */
const queueCheckedTurn = Effect.fn("Turn.queueChecked")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  sender: Sender,
) {
  const { attachments, sessionId } = request.parameters;
  const { actorId, spendsGoalBudget } = sender;
  yield* requirePrompterForHostSession(services.database, sessionId, actorId);
  const replayed = yield* findPersistedTurnSend(
    services.database,
    request,
    actorId,
  );
  if (replayed !== undefined) return replayed;
  if (attachments !== undefined)
    yield* requireAttachmentSupport(services, sessionId);
  const { resumeStopRevision, runtime } = yield* admitSend(
    services,
    request,
    sender,
  );
  if (spendsGoalBudget !== false)
    yield* admitGoalBudget(services, sessionId, actorId);
  const result = yield* persistOrReplayTurn(services.database, request, {
    ...sender,
    resumeStopRevision,
  });
  yield* wakeQueuedTurn(runtime, sessionId);
  return result;
});

/**
 * Queues a turn behind the running one and the turns already waiting;
 * `session.command.*` queues a repository command's prompt through it.
 */
export const queueTurnRequest = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, { actorId, interruptRunning: false });

/** Queues a confirmed command line as `queueTurnRequest` does; it runs alone, so a Session that holds its source's turns keeps them for the next message. */
export const queueCommandTurn = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, {
    actorId,
    interruptRunning: false,
    runsCommand: true,
  });

/** Queues a command line that mirrors a person's goal change into the harness: as `queueCommandTurn`, spending none of the goal's budget. */
export const queueGoalMirrorTurn = (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): ReturnType<typeof queueCheckedTurn> =>
  queueCheckedTurn(services, request, {
    actorId,
    interruptRunning: false,
    runsCommand: true,
    spendsGoalBudget: false,
  });

const publicTurnInterruptResult = (
  delivery: "duplicate" | "new",
  command: {
    readonly receipt: TurnInterruptResult["receipt"];
    readonly turn: TurnInterruptResult["turn"];
  },
): TurnInterruptResult => ({
  delivery,
  method: "turn.interrupt",
  receipt: command.receipt,
  turn: command.turn,
});

const currentPublicTurnInterrupt = Effect.fn("Turn.interrupt.current")(
  function* (
    database: TurnRequestDatabase,
    commandId: string,
    delivery: "duplicate" | "new",
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const current = yield* database.readTurnInterrupt(commandId);
    return publicTurnInterruptResult(delivery, current);
  },
);

const resolveNotDispatchableInterrupt = Effect.fn(
  "Turn.interrupt.notDispatchable",
)(function* (
  database: TurnRequestDatabase,
  claim: Extract<TurnInterruptClaim, { readonly kind: "not-dispatchable" }>,
  delivery: "duplicate" | "new",
): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
  if (claim.reason === "not-running") {
    const settled = yield* database.settleTurnInterrupt(claim.commandId);
    return publicTurnInterruptResult(delivery, settled);
  }
  return yield* currentPublicTurnInterrupt(database, claim.commandId, delivery);
});

const unknownInterruptFailure = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The turn interrupt outcome is unknown.",
  );

const finishAcknowledgedInterrupt = Effect.fn("Turn.interrupt.acknowledge")(
  function* (
    database: TurnRequestDatabase,
    commandId: string,
    delivery: "duplicate" | "new",
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const current = yield* database.readTurnInterrupt(commandId);
    if (current.turn.state === "running") {
      return publicTurnInterruptResult(delivery, current);
    }
    const settled = yield* database.settleTurnInterrupt(commandId);
    return publicTurnInterruptResult(delivery, settled);
  },
);

type ClaimedInterruptInput = {
  readonly claim: Extract<TurnInterruptClaim, { readonly kind: "claimed" }>;
  readonly delivery: "duplicate" | "new";
  readonly runtime: SelectedTurnRuntime;
  readonly services: TurnRequestServices;
};

const dispatchClaimedTurnInterrupt = Effect.fn("Turn.interrupt.dispatch")(
  function* (
    input: ClaimedInterruptInput,
  ): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
    const dispatched = Effect.gen(function* () {
      yield* input.runtime.interruptRunningTurn({
        runtimeTurnId: input.claim.runtimeTurnId,
        sessionId: input.claim.sessionId,
      });
      yield* input.services.database.acknowledgeTurnInterrupt(
        input.claim.commandId,
      );
      return yield* finishAcknowledgedInterrupt(
        input.services.database,
        input.claim.commandId,
        input.delivery,
      );
    });
    return yield* fenceUnknownOutcome(
      Effect.mapError(dispatched, () => unknownInterruptFailure()),
      () =>
        input.services.database.fenceTurnInterruptUnknown(
          input.claim.commandId,
        ),
    );
  },
);

const hasPersistedTurnInterrupt = Effect.fn("Turn.interrupt.hasPersisted")(
  function* (
    database: TurnRequestDatabase,
    request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
  ) {
    const existing = yield* database.findCommand({
      actorId: LOCAL_USER_ACTOR_ID,
      commandId: request.parameters.commandId,
      method: request.method,
      requestDigest: turnInterruptRequestDigest(request.parameters),
    });
    return existing !== undefined;
  },
);

const selectInterruptRuntime = (
  services: TurnRequestServices,
  turnId: string,
): Effect.Effect<SelectedTurnRuntime, NodeRuntimeError> =>
  services.database
    .showTurn(turnId)
    .pipe(
      Effect.flatMap((turn) =>
        selectTurnRuntime(services, turn.turn.sessionId),
      ),
    );

const selectPersistedInterruptRuntime = Effect.fn(
  "Turn.interrupt.selectPersistedRuntime",
)(function* (
  services: TurnRequestServices,
  commandId: string,
): Effect.fn.Return<SelectedTurnRuntime | undefined, NodeRuntimeError> {
  const command = yield* services.database.readTurnInterrupt(commandId);
  if (command.phase !== "prepared" || !command.nativeRequired) return;
  return yield* selectTurnRuntime(services, command.turn.sessionId);
});

const prepareAndClaimTurnInterrupt = Effect.fn(
  "Turn.interrupt.prepareAndClaim",
)(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
) {
  const prepared = yield* database.prepareTurnInterrupt({
    actorId: LOCAL_USER_ACTOR_ID,
    parameters: request.parameters,
    requestDigest: turnInterruptRequestDigest(request.parameters),
  });
  const claim = yield* database.claimPreparedTurnInterrupt(
    request.parameters.commandId,
  );
  return { claim, delivery: prepared.delivery } as const;
});

type ResolveInterruptClaimInput = {
  readonly claim: TurnInterruptClaim;
  readonly delivery: "duplicate" | "new";
  readonly runtime?: SelectedTurnRuntime;
  readonly services: TurnRequestServices;
};

const resolveInterruptClaim = Effect.fn("Turn.interrupt.resolveClaim")(
  function* ({
    claim,
    delivery,
    runtime,
    services,
  }: ResolveInterruptClaimInput): Effect.fn.Return<
    TurnInterruptResult,
    NodeRuntimeError
  > {
    if (claim.kind !== "claimed") {
      return yield* resolveNotDispatchableInterrupt(
        services.database,
        claim,
        delivery,
      );
    }
    if (runtime === undefined) {
      yield* services.database.fenceTurnInterruptUnknown(claim.commandId);
      return yield* Effect.fail(unknownInterruptFailure());
    }
    return yield* dispatchClaimedTurnInterrupt({
      claim,
      delivery,
      runtime,
      services,
    });
  },
);

const interruptTurnRequest = Effect.fn("Turn.interrupt")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.interrupt" }>,
): Effect.fn.Return<TurnInterruptResult, NodeRuntimeError> {
  const replayed = yield* hasPersistedTurnInterrupt(services.database, request);
  const runtime = replayed
    ? yield* selectPersistedInterruptRuntime(
        services,
        request.parameters.commandId,
      )
    : yield* selectInterruptRuntime(services, request.parameters.turnId);
  const { claim, delivery } = yield* prepareAndClaimTurnInterrupt(
    services.database,
    request,
  );
  return yield* resolveInterruptClaim({
    claim,
    delivery,
    ...(runtime === undefined ? {} : { runtime }),
    services,
  });
});

type SteerPreviewRequest = Extract<
  TurnRequest,
  { readonly method: "turn.steer.preview" }
>;
type SteerConfirmRequest = Extract<
  TurnRequest,
  { readonly method: "turn.steer.confirm" }
>;
type SendRequest = Extract<TurnRequest, { readonly method: "turn.send" }>;
/** A `turn.send` whose text passed the declared-command guard. */
export type CheckedSendRequest = Omit<SendRequest, "parameters"> & {
  readonly parameters: CheckedTurnSendParameters;
};
type InterruptRequest = Extract<
  TurnRequest,
  { readonly method: "turn.interrupt" }
>;

const steerConflict = (message: string, retryable: boolean) =>
  Effect.fail(makeNodeRuntimeError("storage_conflict", message, retryable));

/**
 * How the Session's executor takes a steer, and the effect that reads its
 * runtime; fails naming the executor and the capability it lacks.
 */
const steerExecutor = Effect.fn("Turn.steerExecutor")(function* (
  services: TurnRequestServices,
  { executor }: Session,
) {
  if (executor === undefined || services.executors === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This node steers a Session that has an executor.",
      ),
    );
  return {
    path: yield* services.executors.path(executor.kind, "steer"),
    runtime: services.executors.runtime(executor.kind),
  };
});

/** The turn a steer names, its Session, the path the Session's executor takes and that executor's runtime. */
const steerTarget = Effect.fn("Turn.steerTarget")(function* (
  services: TurnRequestServices,
  turnId: string,
) {
  const { turn } = yield* services.database.showTurn(turnId);
  const { session } = yield* services.database.showSession(turn.sessionId);
  const { path, runtime } = yield* steerExecutor(services, session);
  return { path, runtime, session, turn };
});

type SteerTarget = Effect.Success<ReturnType<typeof steerTarget>>;

const requireRunning = (turn: TurnSendResult["turn"]) =>
  turn.state === "running"
    ? Effect.void
    : steerConflict(
        `The turn is ${turn.state}, not running: send a turn to the Session instead of steering.`,
        false,
      );

/** A steer binds the Session revision its person read, so a Session that moved on needs a new look. */
const requireSteerRevision = (
  { revision }: Session,
  { expectedRevision }: Pick<SteerBinding, "expectedRevision">,
) =>
  revision === expectedRevision
    ? Effect.void
    : steerConflict(
        `The Session is at revision ${revision}, not ${expectedRevision}: read it again before steering.`,
        true,
      );

/** A steer binds the Session revision its person read, and its input carries no command (D-327). */
const requireSteerable = Effect.fn("Turn.requireSteerable")(function* (
  services: TurnRequestServices,
  session: Session,
  parameters: Pick<SteerBinding, "expectedRevision" | "input">,
) {
  yield* requireSteerRevision(session, parameters);
  yield* checkTurnLine(
    services,
    parameters.input.text,
    Effect.succeed(session),
  );
});

/** The new input as the next turn, under the steer's own command ID. */
const steerSend = (bound: SteerBinding, sessionId: string): SendRequest => ({
  method: "turn.send",
  parameters: {
    commandId: bound.commandId,
    expectedRevision: bound.expectedRevision,
    input: bound.input,
    sessionId,
  },
});

/** The Node's own interrupt of a running turn, under an ID derived from the command that asked for it. */
const derivedInterrupt = (
  commandId: string,
  sessionRevision: string,
  turnId: string,
): InterruptRequest => ({
  method: "turn.interrupt",
  parameters: {
    commandId: `${commandId}.interrupt`,
    expectedRevision: sessionRevision,
    turnId,
  },
});

const steerInterrupt = (
  bound: SteerBinding,
  sessionRevision: string,
): InterruptRequest =>
  derivedInterrupt(bound.commandId, sessionRevision, bound.turnId);

/**
 * What a steer will do and the path it takes. A turn that is not running, a
 * stale Session revision or an executor that lacks a capability refuses it.
 * The Node sends, interrupts and stores nothing: the proof seals the digest
 * and the expiry, and the Node keeps no preview.
 */
const steerPreviewRequest = Effect.fn("Turn.steerPreview")(function* (
  services: TurnRequestServices,
  request: SteerPreviewRequest,
): Effect.fn.Return<TurnSteerPreviewResult, NodeRuntimeError> {
  const { parameters } = request;
  const { path, session, turn } = yield* steerTarget(
    services,
    parameters.turnId,
  );
  yield* requireRunning(turn);
  yield* requireSteerable(services, session, parameters);
  const validUntil = new Date(
    (yield* Clock.currentTimeMillis) + STEER_PREVIEW_TTL_MS,
  ).toISOString();
  const inputDigest = steerDigest(LOCAL_USER_ACTOR_ID, parameters, path);
  return {
    ...parameters,
    inputDigest,
    method: "turn.steer.preview",
    path,
    proof: services.database.previewProofs.seal(
      steerProofBinding(inputDigest, validUntil),
    ),
    validUntil,
  };
});

/** The confirmation carries what this Node's preview minted for this actor and path, whatever its age. */
const requireSteerProof = Effect.fn("Turn.requireSteerProof")(function* (
  services: TurnRequestServices,
  parameters: SteerConfirmRequest["parameters"],
  path: string,
) {
  const inputDigest = steerDigest(LOCAL_USER_ACTOR_ID, parameters, path);
  if (
    parameters.inputDigest !== inputDigest ||
    !services.database.previewProofs.matches(
      steerProofBinding(inputDigest, parameters.validUntil),
      parameters.proof,
    )
  )
    return yield* steerConflict(
      "The steer confirmation no longer matches its preview.",
      false,
    );
});

/** A new steer needs its preview unexpired and the turn still running. The Session revision comes next. */
const requireOpenSteer = Effect.fn("Turn.requireOpenSteer")(function* (
  parameters: SteerConfirmRequest["parameters"],
  turn: TurnSendResult["turn"],
) {
  if ((yield* Clock.currentTimeMillis) >= Date.parse(parameters.validUntil))
    return yield* steerConflict(
      "The steer confirmation has expired; preview the steer again.",
      false,
    );
  yield* requireRunning(turn);
});

/**
 * Whether the send and the interrupt of this confirmation both committed, so
 * an exact retry replays their receipts and changes nothing.
 */
const steerCommitted = Effect.fn("Turn.steerCommitted")(function* (
  database: TurnRequestDatabase,
  parameters: SteerConfirmRequest["parameters"],
  sent: TurnSendResult | undefined,
) {
  return (
    sent !== undefined &&
    (yield* hasPersistedTurnInterrupt(
      database,
      steerInterrupt(parameters, sent.turn.sessionRevision),
    ))
  );
});

/**
 * The runtime's ID for the turn while its executor holds the turn live. The
 * ledger says a turn runs; the executor knows whether it can still take input.
 * A turn the executor no longer holds, such as one a restart left behind,
 * takes no steer.
 */
const liveRuntimeTurnId = Effect.fn("Turn.liveRuntimeTurnId")(function* (
  runtime: Pick<ExecutorRuntimeService, "observeSessions">,
  turn: TurnSendResult["turn"],
) {
  const observed = (yield* runtime.observeSessions).find(
    ({ sessionId }) => sessionId === turn.sessionId,
  );
  if (observed?.turn?.turnId !== turn.id)
    return yield* steerConflict(
      "The turn is not live in its executor: send a turn to the Session instead of steering.",
      false,
    );
  return observed.turn.runtimeTurnId;
});

/** What the preview bound for a native steer; the receipt keeps it as the request digest. */
const nativeSteerDigest = (parameters: SteerBinding): string =>
  steerDigest(LOCAL_USER_ACTOR_ID, parameters, "native");

type NativeSteerOutcome = {
  readonly commandId: string;
  readonly delivery: "duplicate" | "new";
  readonly persisted: PersistedCommandResult;
  readonly turn: TurnSendResult["turn"];
};

/** What a confirmed native steer returns: the one running turn, which took the input and keeps running. */
const nativeSteerResult = ({
  commandId,
  delivery,
  persisted,
  turn,
}: NativeSteerOutcome): Effect.Effect<
  TurnSteerConfirmResult,
  NodeRuntimeError
> =>
  Effect.try<TurnSteerConfirmResult, NodeRuntimeError>({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "The persisted turn-steer receipt is invalid.",
      ),
    try: () => ({
      delivery,
      method: "turn.steer.confirm",
      path: "native",
      receipt: commandReceiptFromPersisted(commandId, persisted),
      source: turn,
      turn,
    }),
  });

/** Gives the input to the live turn through its executor, which reads `duplicate` for a command ID it already took. */
const deliverNativeSteer = Effect.fn("Turn.deliverNativeSteer")(function* (
  { runtime, session, turn }: SteerTarget,
  { commandId, input }: SteerConfirmRequest["parameters"],
) {
  const executor = yield* runtime;
  const runtimeTurnId = yield* liveRuntimeTurnId(executor, turn);
  return yield* executor.steerRunningTurn({
    commandId,
    message: input.text,
    runtimeTurnId,
    sessionId: session.id,
  });
});

/**
 * Delivers a new steer, then commits its receipt. The executor remembers the
 * command IDs it took for the live turn, so a retry after a failed commit
 * reaches it again and reads `duplicate`: the input lands once and the retry
 * records the receipt. A failed delivery commits nothing.
 */
const deliverAndRecordNativeSteer = Effect.fn("Turn.recordNativeSteer")(
  function* (
    services: TurnRequestServices,
    parameters: SteerConfirmRequest["parameters"],
    target: SteerTarget,
  ): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
    const { commandId, turnId } = parameters;
    yield* requireSteerProof(services, parameters, "native");
    yield* requireOpenSteer(parameters, target.turn);
    yield* requireSteerable(services, target.session, parameters);
    const delivered = yield* deliverNativeSteer(target, parameters);
    const committed = yield* services.database.commit(
      nativeSteerCommand({
        actorId: LOCAL_USER_ACTOR_ID,
        commandId,
        requestDigest: nativeSteerDigest(parameters),
        sessionId: target.session.id,
        turnId,
      }),
    );
    return yield* nativeSteerResult({
      commandId,
      delivery:
        delivered.delivery === "new" && !committed.duplicate
          ? "new"
          : "duplicate",
      persisted: committed,
      turn: target.turn,
    });
  },
);

/**
 * Hands the input to the running turn through its executor, which keeps the
 * turn's in-flight work: the Node sends, interrupts and restarts nothing. A
 * retry under a command ID that has a receipt replays it and delivers
 * nothing. The receipt lookup refuses the same ID with other input.
 */
const steerNativeRequest = Effect.fn("Turn.steerNative")(function* (
  services: TurnRequestServices,
  parameters: SteerConfirmRequest["parameters"],
  target: SteerTarget,
): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
  const recorded = yield* services.database.findCommand({
    actorId: LOCAL_USER_ACTOR_ID,
    commandId: parameters.commandId,
    method: "turn.steer.confirm",
    requestDigest: nativeSteerDigest(parameters),
  });
  if (recorded === undefined)
    return yield* deliverAndRecordNativeSteer(services, parameters, target);
  return yield* nativeSteerResult({
    commandId: parameters.commandId,
    delivery: "duplicate",
    persisted: recorded,
    turn: target.turn,
  });
});

/**
 * Steers a running turn once a person confirmed its preview. The executor's
 * declarations pick the path, or the request fails naming the executor and the
 * capability it lacks. An executor that declares `steer` takes the input into
 * the running turn (`native`). Any other sends the new input as the next
 * turn, then interrupts the running one, so the input survives a failed
 * interrupt and no turn runs twice. A retry with the same command ID replays
 * its steps; a half-done steer finishes under its proof alone, and a retry
 * that committed everything needs none.
 */
const steerConfirmRequest = Effect.fn("Turn.steerConfirm")(function* (
  services: TurnRequestServices,
  request: SteerConfirmRequest,
): Effect.fn.Return<TurnSteerConfirmResult, NodeRuntimeError> {
  const { parameters } = request;
  const target = yield* steerTarget(services, parameters.turnId);
  if (target.path === "native")
    return yield* steerNativeRequest(services, parameters, target);
  const send = steerSend(parameters, target.turn.sessionId);
  const recorded = yield* findPersistedTurnSend(
    services.database,
    send,
    LOCAL_USER_ACTOR_ID,
  );
  if (!(yield* steerCommitted(services.database, parameters, recorded))) {
    yield* requireSteerProof(services, parameters, target.path);
    if (recorded === undefined)
      yield* requireOpenSteer(parameters, target.turn);
  }
  const sent = yield* sendTurnRequest(services, send);
  const { turn: source } = yield* interruptTurnRequest(
    services,
    steerInterrupt(parameters, sent.turn.sessionRevision),
  );
  return { ...sent, method: "turn.steer.confirm", path: target.path, source };
});

/**
 * How a message reaches the Session's running turn now, read before any
 * write. With no running turn there is no path: the message goes first in
 * the queue and starts at once. An executor that declares `steer` hands text
 * to the turn it holds live (`native`). Files, and any other executor, take
 * the interrupt (`interrupt-restart`). An executor that can do neither
 * refuses, naming the capability it lacks, and the Node writes nothing. A
 * running turn its executor no longer holds takes no input, so the message
 * waits first in the queue behind it.
 */
const nowTarget = Effect.fn("Turn.nowTarget")(function* (
  services: TurnRequestServices,
  sessionId: string,
  carriesFiles: boolean,
) {
  const { activeTurn } = yield* services.database.readTurnQueue(sessionId);
  if (activeTurn?.state !== "running") return;
  const { session } = yield* services.database.showSession(sessionId);
  const { path, runtime } = yield* steerExecutor(services, session);
  if (path !== "native" || carriesFiles)
    return { path: "interrupt-restart" } as const;
  const { turn } = yield* services.database.showTurn(activeTurn.id);
  const executor = yield* runtime;
  const live = yield* Effect.option(liveRuntimeTurnId(executor, turn));
  if (Option.isNone(live)) return;
  return { executor, path, runtimeTurnId: live.value, session, turn } as const;
});

type NativeNowTarget = Extract<
  Effect.Success<ReturnType<typeof nowTarget>>,
  { readonly path: "native" }
>;

/**
 * Interrupts the running turn a `now` delivery named. The message already
 * stands first in the queue, so a turn that ended by itself before the
 * interrupt landed leaves nothing to interrupt and the delivery holds.
 */
const interruptForNow = Effect.fn("Turn.interruptForNow")(function* (
  services: TurnRequestServices,
  request: InterruptRequest,
) {
  yield* interruptTurnRequest(services, request).pipe(
    Effect.catch((error) =>
      services.database
        .showTurn(request.parameters.turnId)
        .pipe(
          Effect.flatMap(({ turn }) =>
            turn.state === "running" ? Effect.fail(error) : Effect.void,
          ),
        ),
    ),
  );
});

/** A person's pause on the Session or one above it refuses an agent's new work, a steer included (D-364). */
const requireUnpaused = (
  services: TurnRequestServices,
  actorId: string,
  sessionId: string,
) =>
  services.database.requirePersonWhilePaused?.({ actorId, sessionId }) ??
  Effect.void;

/**
 * Hands a `delivery: "now"` send to the running turn through its executor and
 * records the send's receipt. The send makes no turn: its result names the
 * running one. A person's pause on the Session or one above it refuses an
 * agent's steer before the executor sees it, as it refuses the agent's turn
 * (D-364). The executor remembers the command IDs the live turn took, so a
 * retry after a failed commit reaches it again and delivers nothing twice.
 */
const steerNowRequest = Effect.fn("Turn.steerNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  sender: { readonly actorId: string; readonly target: NativeNowTarget },
) {
  const { commandId, input } = request.parameters;
  const { executor, runtimeTurnId, session, turn } = sender.target;
  yield* requireSteerRevision(session, request.parameters);
  yield* requireUnpaused(services, sender.actorId, session.id);
  yield* executor.steerRunningTurn({
    commandId,
    message: input.text,
    runtimeTurnId,
    sessionId: session.id,
  });
  const committed = yield* services.database.commit(
    nativeSendCommand(
      {
        actorId: sender.actorId,
        commandId,
        requestDigest: turnSendRequestDigest(request.parameters),
        sessionId: session.id,
        turnId: turn.id,
      },
      turn,
    ),
  );
  return yield* decodePersistedTurnSend(commandId, committed);
});

/** Delivers a new `now` send on the path the Session's state names: into the running turn, or first in the queue. */
const deliverNow = Effect.fn("Turn.deliverNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
) {
  const { attachments, sessionId } = request.parameters;
  const target = yield* nowTarget(
    services,
    sessionId,
    attachments !== undefined,
  );
  return target?.path === "native"
    ? yield* steerNowRequest(services, request, { actorId, target })
    : yield* queueCheckedTurn(services, request, {
        actorId,
        interruptRunning: target !== undefined,
      });
});

/**
 * Sends a message that reaches its Session now (D-437), under one receipt and
 * without a preview (D-357). The Node picks the path. With no turn running the
 * message goes first in the queue and starts at once. A running turn takes
 * the text where its executor steers. Otherwise the message goes first in the
 * queue and the Node interrupts the running turn, so the message survives a
 * failed interrupt and no turn runs twice. A retry with the same command ID
 * replays the receipt and finishes an interrupt left half done.
 */
const sendNowRequest = Effect.fn("Turn.sendNow")(function* (
  services: TurnRequestServices,
  request: CheckedSendRequest,
  actorId: string,
): Effect.fn.Return<TurnSendResult, NodeRuntimeError> {
  const { commandId, sessionId } = request.parameters;
  yield* requireOperatorForHostSession(services.database, sessionId, actorId);
  const sent =
    (yield* findPersistedTurnSend(services.database, request, actorId)) ??
    (yield* deliverNow(services, request, actorId));
  if (sent.path === "interrupt-restart" && sent.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(commandId, sent.turn.sessionRevision, sent.sourceTurnId),
    );
  return sent;
});

type PromoteCommand = Pick<
  Parameters<TurnQueueDatabase["promoteTurn"]>[0],
  "actorId" | "parameters" | "requestDigest"
>;

/**
 * A promote the Node has no record of, for a turn that still waits at the
 * revision its caller read. Storage answers every other promote by itself.
 */
const promoteIsOpen = Effect.fn("Turn.promoteIsOpen")(function* (
  services: TurnRequestServices,
  command: PromoteCommand,
  turn: Turn,
) {
  const { commandId, expectedRevision } = command.parameters;
  const recorded = yield* services.database.findCommand({
    actorId: command.actorId,
    commandId,
    method: "turn.queue.promote",
    requestDigest: command.requestDigest,
  });
  return (
    recorded === undefined &&
    turn.state === "queued" &&
    turn.revision === expectedRevision
  );
});

/**
 * Where a promote sends a queued turn, decided before any write: into the
 * running turn where its executor steers (`steerInto`), or ahead of it with an
 * interrupt. A turn with files never steers, as a `now` send with files never
 * does.
 */
const promoteTarget = Effect.fn("Turn.promoteTarget")(function* (
  services: TurnRequestServices,
  command: PromoteCommand,
  turn: Turn,
) {
  if (!(yield* promoteIsOpen(services, command, turn))) return {};
  const target = yield* nowTarget(
    services,
    turn.sessionId,
    turn.attachments !== undefined,
  );
  if (target === undefined) return {};
  return target.path === "native"
    ? { steerInto: target.turn.id }
    : { interruptRunning: true };
});

type PromotedText = {
  readonly actorId: string;
  readonly commandId: string;
  readonly turn: Turn;
};

/** Whether a promoted turn's text already went out under `<commandId>.now`: its receipt, or another request under that ID. */
const promotedTextSent = (services: TurnRequestServices, sent: PromotedText) =>
  services.database
    .findCommand({
      actorId: sent.actorId,
      commandId: sent.commandId,
      method: "turn.send",
      requestDigest: turnPromoteDeliveryDigest(sent.turn.id),
    })
    .pipe(
      Effect.map((found) => found !== undefined),
      Effect.catchIf(
        (error) => error.code === "storage_conflict",
        () => Effect.succeed(true),
      ),
    );

/**
 * Steers the running turn with a promoted turn's text and records the receipt
 * that marks it sent. A steer that may have landed (`outcome_unknown`) fails;
 * any other refusal answers `false`, and nothing went in.
 */
const steerPromotedText = Effect.fn("Turn.steerPromoted")(function* (
  services: TurnRequestServices,
  sent: PromotedText,
  target: NativeNowTarget,
) {
  const { actorId, commandId, turn } = sent;
  const steered = yield* Effect.result(
    target.executor.steerRunningTurn({
      commandId,
      message: turn.input.text,
      runtimeTurnId: target.runtimeTurnId,
      sessionId: turn.sessionId,
    }),
  );
  if (Result.isFailure(steered))
    return steered.failure.code === "outcome_unknown"
      ? yield* Effect.fail(steered.failure)
      : false;
  const requestDigest = turnPromoteDeliveryDigest(turn.id);
  const { sessionId } = turn;
  yield* services.database.commit(
    nativeSendCommand(
      { actorId, commandId, requestDigest, sessionId, turnId: target.turn.id },
      target.turn,
    ),
  );
  return true;
});

/** A promoted turn's text as a `now` send at the Session's current revision. */
const promotedNowSend = Effect.fn("Turn.promotedNowSend")(function* (
  services: TurnRequestServices,
  { commandId, turn }: PromotedText,
) {
  const { session } = yield* services.database.showSession(turn.sessionId);
  const text = yield* checkTurnLine(
    services,
    turn.input.text,
    Effect.succeed(session),
  );
  return {
    method: "turn.send",
    parameters: {
      commandId,
      delivery: "now",
      expectedRevision: session.revision,
      input: { ...turn.input, text },
      sessionId: turn.sessionId,
    },
  } as const;
});

/** Puts a promoted turn's text first in the queue as a new `now` turn, and interrupts the turn that runs, if one does. */
const queuePromotedText = Effect.fn("Turn.queuePromoted")(function* (
  services: TurnRequestServices,
  sent: PromotedText,
  interruptRunning: boolean,
) {
  const { actorId, commandId } = sent;
  const queued = yield* queueCheckedTurn(
    services,
    yield* promotedNowSend(services, sent),
    { actorId, interruptRunning },
  );
  if (queued.path === "interrupt-restart" && queued.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(
        commandId,
        queued.turn.sessionRevision,
        queued.sourceTurnId,
      ),
    );
});

/**
 * Hands a promoted turn's text to the running turn under the command ID
 * `<commandId>.now`, once. The storage already took the turn out of the
 * queue, so nothing else delivers it. Its receipt marks the delivery, and a
 * retry that finds one delivers nothing. Where the running turn refuses the
 * text, it goes first in the queue as a `now` send does.
 */
const deliverPromotedText = Effect.fn("Turn.deliverPromoted")(function* (
  services: TurnRequestServices,
  promoted: PromotedText,
) {
  const sent = { ...promoted, commandId: `${promoted.commandId}.now` };
  if (yield* promotedTextSent(services, sent)) return;
  const target = yield* nowTarget(services, sent.turn.sessionId, false);
  if (
    target?.path === "native" &&
    (yield* steerPromotedText(services, sent, target))
  )
    return;
  yield* queuePromotedText(services, sent, target !== undefined);
});

/** What a promote does once storage answered: deliver a steered turn's text, wake an idle Session, interrupt the turn that runs. */
const finishPromote = Effect.fn("Turn.finishPromote")(function* (
  services: TurnRequestServices,
  promoted: PromotedText,
  stored: Effect.Success<ReturnType<TurnQueueDatabase["promoteTurn"]>>,
) {
  const { interruptAt, result } = stored;
  const { sessionId } = promoted.turn;
  if (result.path === "native" && result.outcome === "promoted")
    yield* deliverPromotedText(services, promoted);
  if (result.turn.state === "queued")
    yield* wakeSessionQueue(services, sessionId);
  if (interruptAt !== undefined && result.sourceTurnId !== undefined)
    yield* interruptForNow(
      services,
      derivedInterrupt(promoted.commandId, interruptAt, result.sourceTurnId),
    );
});

/**
 * Delivers one queued turn now, or reports that a dispatch got there first.
 * Where the running turn's executor steers, the turn leaves the queue and its
 * text goes into that turn (`native`). Otherwise the turn goes first in the
 * queue under the write lock, the Node wakes the Session so an idle one starts
 * it at once, and the Node interrupts the turn that runs
 * (`interrupt-restart`). A retry with the same command ID replays the receipt
 * and finishes a delivery or an interrupt left half done.
 */
const promoteQueuedTurnRequest = Effect.fn("Turn.queuePromote")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.queue.promote" }>,
  actorId: string,
): Effect.fn.Return<TurnQueuePromoteResult, NodeRuntimeError> {
  const { parameters } = request;
  const command = {
    actorId,
    parameters,
    requestDigest: turnQueuePromoteRequestDigest(parameters),
  };
  const { turn } = yield* services.database.showTurn(parameters.turnId);
  yield* requireOperatorForHostSession(
    services.database,
    turn.sessionId,
    actorId,
  );
  const target = yield* promoteTarget(services, command, turn);
  const stored = yield* services.database.promoteTurn({
    ...command,
    ...target,
  });
  yield* finishPromote(
    services,
    { actorId, commandId: parameters.commandId, turn },
    stored,
  );
  return stored.result;
});

/** Replaces a queued turn's text once it passed the declared-command guard, as a sent turn's did (D-327). */
const editQueuedTurnRequest = Effect.fn("Turn.queueEdit")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.queue.edit" }>,
  actorId: string,
): Effect.fn.Return<TurnQueueEditResult, NodeRuntimeError> {
  const { input, turnId } = request.parameters;
  const { turn } = yield* services.database.showTurn(turnId);
  const text = yield* checkTurnLine(
    services,
    input.text,
    Effect.map(
      services.database.showSession(turn.sessionId),
      ({ session }) => session,
    ),
  );
  return yield* services.database.editTurn({
    actorId,
    // A person edits any queued turn; a Session edits the ones it queued.
    ...(actorId === LOCAL_USER_ACTOR_ID ? {} : { ownTurnsOnly: true }),
    parameters: { ...request.parameters, input: { ...input, text } },
    requestDigest: turnQueueEditRequestDigest(request.parameters),
  });
});

const showTurnRequest = Effect.fn("Turn.show")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.show" }>,
) {
  const result = yield* services.database.showTurn(request.parameters.turnId);
  yield* requireReadableSession(services, result.turn.sessionId);
  return result;
});

/** What the Session's next send may carry: the Node's limits, and whether its executor takes files at all. */
const attachmentPolicyRequest = Effect.fn("Turn.attachmentPolicy")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.attachment.policy" }>,
): Effect.fn.Return<TurnAttachmentPolicyResult, NodeRuntimeError> {
  const { sessionId } = request.parameters;
  yield* services.database.showSession(sessionId);
  const supported = yield* Effect.result(
    requireAttachmentSupport(services, sessionId),
  );
  const { maxBytes, mediaTypes } =
    services.database.turnAttachmentLimits ?? defaultTurnAttachmentLimits;
  return {
    accepted: Result.isSuccess(supported),
    maxBytes,
    mediaTypes: [...mediaTypes],
    method: "turn.attachment.policy",
    sessionId,
  };
});

/** One file a turn of the Session carried, by the digest of its bytes, so a client can show it. */
const attachmentReadRequest = Effect.fn("Turn.attachmentRead")(function* (
  services: TurnRequestServices,
  request: Extract<TurnRequest, { readonly method: "turn.attachment.read" }>,
): Effect.fn.Return<TurnAttachmentReadResult, NodeRuntimeError> {
  const { sessionId, sha256 } = request.parameters;
  yield* services.database.showSession(sessionId);
  const read = services.database.readSessionAttachment;
  if (read === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "resource_not_found",
        "This Node reads no turn attachments.",
      ),
    );
  const { content, record } = yield* read(sessionId, sha256);
  return {
    attachment: record,
    data: Buffer.from(content).toString("base64"),
    method: "turn.attachment.read",
    sessionId,
  };
});

/** The requests that read or change what waits in a Session's queue, as `actorId`: the operator, or a parent Session (D-151). */
type QueueRequest = Extract<
  TurnRequest,
  {
    readonly method:
      | "turn.cancel"
      | "turn.queue.edit"
      | "turn.queue.list"
      | "turn.queue.promote";
  }
>;

export const executeQueueRequest = Effect.fn("Turn.executeQueueRequest")(
  function* (
    services: TurnRequestServices,
    request: QueueRequest,
    actorId: string = LOCAL_USER_ACTOR_ID,
  ): Effect.fn.Return<TurnResult, NodeRuntimeError> {
    switch (request.method) {
      case "turn.cancel":
        return yield* cancelQueuedTurnRequest(
          services.database,
          request.parameters,
          actorId,
        );
      case "turn.queue.edit":
        return yield* editQueuedTurnRequest(services, request, actorId);
      case "turn.queue.list":
        return yield* services.database.readTurnQueue(
          request.parameters.sessionId,
        );
      case "turn.queue.promote":
        return yield* promoteQueuedTurnRequest(services, request, actorId);
    }
  },
);

export const executeTurnRequest = Effect.fn("Turn.executeRequest")(function* (
  services: TurnRequestServices,
  request: TurnRequest,
): Effect.fn.Return<TurnResult, NodeRuntimeError> {
  switch (request.method) {
    case "turn.attachment.policy":
      return yield* attachmentPolicyRequest(services, request);
    case "turn.attachment.read":
      return yield* attachmentReadRequest(services, request);
    case "turn.cancel":
    case "turn.queue.edit":
    case "turn.queue.list":
    case "turn.queue.promote":
      return yield* executeQueueRequest(services, request);
    case "turn.interrupt":
      return yield* interruptTurnRequest(services, request);
    case "turn.send":
      return yield* sendTurnRequest(services, request, LOCAL_USER_ACTOR_ID);
    case "turn.show":
      return yield* showTurnRequest(services, request);
    case "turn.steer.confirm":
      return yield* steerConfirmRequest(services, request);
    case "turn.steer.preview":
      return yield* steerPreviewRequest(services, request);
    case "turn.wait":
      return yield* waitTurns(services.database, request.parameters);
  }
});
