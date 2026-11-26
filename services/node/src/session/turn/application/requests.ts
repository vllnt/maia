import type {
  LocalNodeRequestPayload,
  Session,
  TurnAttachmentPolicyResult,
  TurnInterruptResult,
  TurnResult,
  TurnSendResult,
  TurnSteerConfirmResult,
  TurnSteerPreviewResult,
} from "@maiaos/protocol";
import {
  EXECUTOR_IDS,
  GOAL_BUDGET_EXHAUSTED_ERROR_CODE,
  parseSessionCommandLine,
  SESSION_COMMAND_REFUSED_ERROR_CODE,
} from "@maiaos/protocol";
import { Clock, Effect, Result } from "effect";

import { commandReceiptFromPersisted } from "../../../command-receipt/storage/index.js";
import { defaultTurnAttachmentLimits } from "../../../configuration/index.js";
import type {
  ExecutorRegistry,
  ExecutorRuntimeService,
} from "../../../harness/conversation/index.js";
import type { PiManagedRuntimeService } from "../../../harness/pi-managed/index.js";
import {
  declaredCommands,
  refusedCommandMessage,
} from "../../../harness/registry/index.js";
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
} from "../../host-authority/index.js";
import {
  nativeSteerCommand,
  type TurnInterruptClaim,
  turnInterruptRequestDigest,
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
      | "turn.cancel"
      | "turn.interrupt"
      | "turn.queue.list"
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
      | "launches"
      | "readSessionIdentity"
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
};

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

const findPersistedTurnSend = Effect.fn("Turn.findPersistedSend")(function* (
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
  return yield* decodePersistedTurnSend(request.parameters.commandId, existing);
});

const persistOrReplayTurn = Effect.fn("Turn.persistOrReplay")(function* (
  database: TurnRequestDatabase,
  request: Extract<TurnRequest, { readonly method: "turn.send" }>,
  actorId: string,
) {
  const existing = yield* findPersistedTurnSend(database, request, actorId);
  if (existing !== undefined) return existing;
  return yield* database.sendTurn({
    actorId,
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
 * The Node refuses, by name, text whose first word is a command the Session's
 * executor declares in any class, at any harness version (D-327): a turn or a
 * steer never carries a command, so no caller runs a refused command, or a
 * mutating one without a person's confirmation, around `session.command.*`.
 * A slash word in no table, such as `/tmp`, stays text.
 */
const refuseCommandLine = Effect.fn("Turn.refuseCommandLine")(function* (
  services: TurnRequestServices,
  text: string,
  session: Effect.Effect<Session, NodeRuntimeError>,
) {
  const line = parseSessionCommandLine(text);
  if (line === undefined || services.executors === undefined) return;
  const { executor } = yield* session;
  if (executor === undefined) return;
  const found = declaredCommands(
    services.executors,
    executor.kind,
  )?.commands.find(({ name }) => name === line.name);
  if (found === undefined) return;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      SESSION_COMMAND_REFUSED_ERROR_CODE,
      found.class === "refused"
        ? refusedCommandMessage(found)
        : `/${line.name} is a native command of the ${executor.kind} executor: send it with session.command.send, not as a turn.`,
    ),
  );
});

/** Sends a turn as `actorId`: the operator, or a parent Session steering its child (D-151). */
export const sendTurnRequest = Effect.fn("Turn.send")(function* (
  services: TurnRequestServices,
  request: SendRequest,
  actorId: string = LOCAL_USER_ACTOR_ID,
) {
  const { input, sessionId } = request.parameters;
  yield* refuseCommandLine(
    services,
    input.text,
    Effect.map(
      services.database.showSession(sessionId),
      ({ session }) => session,
    ),
  );
  return yield* queueTurnRequest(services, request, actorId);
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
 * Queues a turn whose text the caller already checked, or replays the one its
 * command ID recorded; `session.command.*` queues a command line through it.
 */
export const queueTurnRequest = Effect.fn("Turn.queue")(function* (
  services: TurnRequestServices,
  request: SendRequest,
  actorId: string,
) {
  const { attachments, sessionId } = request.parameters;
  yield* requireOperatorForHostSession(services.database, sessionId, actorId);
  const replayed = yield* findPersistedTurnSend(
    services.database,
    request,
    actorId,
  );
  if (replayed !== undefined) return replayed;
  if (attachments !== undefined)
    yield* requireAttachmentSupport(services, sessionId);
  const runtime = yield* selectTurnRuntime(services, sessionId);
  yield* services.memoryHeadroom ?? Effect.void;
  yield* admitGoalBudget(services, sessionId, actorId);
  const result = yield* persistOrReplayTurn(
    services.database,
    request,
    actorId,
  );
  yield* wakeQueuedTurn(runtime, sessionId);
  return result;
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
  yield* refuseCommandLine(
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

const steerInterrupt = (
  bound: SteerBinding,
  sessionRevision: string,
): InterruptRequest => ({
  method: "turn.interrupt",
  parameters: {
    commandId: `${bound.commandId}.interrupt`,
    expectedRevision: sessionRevision,
    turnId: bound.turnId,
  },
});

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

export const executeTurnRequest = Effect.fn("Turn.executeRequest")(function* (
  services: TurnRequestServices,
  request: TurnRequest,
): Effect.fn.Return<TurnResult, NodeRuntimeError> {
  switch (request.method) {
    case "turn.attachment.policy":
      return yield* attachmentPolicyRequest(services, request);
    case "turn.cancel":
      return yield* cancelQueuedTurnRequest(
        services.database,
        request.parameters,
      );
    case "turn.interrupt":
      return yield* interruptTurnRequest(services, request);
    case "turn.queue.list":
      return yield* services.database.readTurnQueue(
        request.parameters.sessionId,
      );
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
