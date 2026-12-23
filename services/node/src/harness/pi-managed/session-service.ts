import { createHash } from "node:crypto";

import {
  MANAGED_PI_WORKER_MAX_PROMPT_BYTES,
  type ManagedPiHistoryTurn,
  type ManagedPiWorkerEvent,
} from "@maiaos/agent/managed-worker/protocol";
import type { Turn } from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Option,
  Queue,
  type Scope,
  Semaphore,
} from "effect";

import {
  type PrivateProviderCredential,
  PROVIDER_CREDENTIAL_LEASE_TTL_MS,
  type ProviderCredentialLease,
  type ProviderCredentialLeaseAuthority,
} from "../../provider/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError as NodeRuntimeErrorType,
} from "../../runtime/errors/index.js";
import {
  type ProcessResourceManagerService,
  processResourcePolicy,
} from "../../runtime/process/resource/contract/index.js";
import type { ResolvedManagedPiWorkerArtifact } from "../../runtime/process/resource/launch/index.js";
import {
  makeSessionRuntimeAdmission,
  releaseGeneration,
  type ResumeRetryState,
  type SessionRuntimeAdmission,
  waitForCapacity,
} from "../../session/runtime/index.js";
import type { NodeDatabaseResource } from "../../storage/database/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../conversation/index.js";
import { openTurnContext, sendWithTurnContext } from "../turn-context/index.js";

import {
  acquireManagedPiWorkerSession,
  MANAGED_PI_EXECUTABLE_VERSION,
  managedPiRuntimeIdentity,
  type ManagedPiWorkerRequest,
  type ManagedPiWorkerSession,
  prepareManagedPiAgentDirectory,
} from "./session-launch.js";

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);
const initializeRequestId = (sessionId: string): string =>
  `pi.initialize.${hash(sessionId)}`;
const promptRequestId = (turnId: string): string => `pi.turn.${hash(turnId)}`;
const interruptRequestId = (runtimeTurnId: string): string =>
  `pi.interrupt.${hash(runtimeTurnId)}`;
const acquireLeaseOperationId = (
  activation: PiManagedSessionActivationInput,
): string =>
  `pi.lease.acquire.${hash(
    `${activation.commandId}:${activation.activationAttemptId}`,
  )}`;
const releaseLeaseOperationId = (lease: ProviderCredentialLease): string =>
  `pi.lease.release.${hash(
    `${lease.leaseId}:${String(lease.revision)}:${String(lease.fencingEpoch)}`,
  )}`;
const LEASE_EXPIRY_SAFETY_MARGIN_MS = 10_000;

const unavailableTurn = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The live managed Pi turn is not available.",
  );
const interruptFailure = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The managed Pi turn interrupt outcome is unknown.",
  );
const invalidProtocol = (message: string) =>
  makeNodeRuntimeError("frame_invalid", message);

const eventError = (
  event: Extract<ManagedPiWorkerEvent, { readonly type: "error" }>,
): NodeRuntimeErrorType =>
  event.code === "runtime_failed"
    ? makeNodeRuntimeError(
        "transport_failed",
        "The managed Pi worker runtime failed.",
      )
    : invalidProtocol(
        event.fatal
          ? "The managed Pi worker reported a fatal protocol failure."
          : "The managed Pi worker rejected an invalid request.",
      );

const nextExpectedEvent = Effect.fn("ManagedPi.nextExpectedEvent")(function* (
  request: ManagedPiWorkerRequest,
  requestId: string,
) {
  const event = yield* request.next;
  if (!("requestId" in event) || event.requestId !== requestId) {
    return yield* Effect.fail(
      invalidProtocol("The managed Pi worker response identity is invalid."),
    );
  }
  return event;
});

const validateResumeIdentity = (
  input: PiManagedSessionActivationInput,
): Effect.Effect<
  ReturnType<typeof managedPiRuntimeIdentity>,
  NodeRuntimeErrorType
> => {
  const identity = managedPiRuntimeIdentity(input.sessionId);
  if (
    input.request.kind === "resume" &&
    (input.request.runtimeSessionId !== identity.runtimeSessionId ||
      input.request.runtimeThreadId !== identity.runtimeThreadId)
  ) {
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The managed Pi resume identity does not match its Maia session.",
      ),
    );
  }
  return Effect.succeed(identity);
};

type LiveTurn = {
  readonly activation: PiManagedSessionActivationInput;
  readonly interruptOutcome: Deferred.Deferred<
    "acknowledged",
    NodeRuntimeErrorType
  >;
  interruptPending: boolean;
  readonly request: ManagedPiWorkerRequest;
  readonly runtimeTurnId: string;
  settled: boolean;
  readonly turn: Turn;
  readonly worker: ManagedPiWorkerSession;
};

type ManagedPiWorkerOpener = typeof acquireManagedPiWorkerSession;

type SchedulerState = ResumeRetryState & {
  /** The fiber that owns each live activation; interrupting it ends the worker. */
  readonly activations: Map<string, Fiber.Fiber<unknown, NodeRuntimeErrorType>>;
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  readonly artifact: ResolvedManagedPiWorkerArtifact;
  readonly database: NodeDatabaseResource;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly manager: ProcessResourceManagerService;
  readonly openWorker: ManagedPiWorkerOpener;
  readonly providerLeases: ProviderCredentialLeaseAuthority;
  readonly recoveryLeaseRetryMilliseconds: number;
  readonly sharedAdmission: SessionRuntimeAdmission;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
};

const failureReason = (
  error: NodeRuntimeErrorType,
):
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "runtime_exited"
  | "turn_deadline_exceeded" => {
  if (error.code === "frame_too_large") return "output_limit_exceeded";
  if (error.code === "frame_invalid") return "protocol_invalid";
  if (error.code === "deadline_exceeded") return "turn_deadline_exceeded";
  return "runtime_exited";
};

const settleLiveFailure = Effect.fn("ManagedPi.settleLiveFailure")(function* (
  live: LiveTurn,
  error: NodeRuntimeErrorType,
) {
  if (live.settled) return;
  live.settled = true;
  yield* live.activation.turns.onFailed({
    reason: failureReason(error),
    state: "outcome-unknown",
    turnId: live.turn.id,
  });
  yield* Deferred.fail(live.interruptOutcome, interruptFailure());
});

const clearLive = (
  liveTurns: Map<string, LiveTurn>,
  sessionId: string,
  live: LiveTurn,
) =>
  Effect.sync(() => {
    if (liveTurns.get(sessionId) === live) liveTurns.delete(sessionId);
  });

const persistPromptTerminal = Effect.fn("ManagedPi.persistPromptTerminal")(
  function* (live: LiveTurn, event: ManagedPiWorkerEvent) {
    if (live.settled) return;
    if (
      event.type === "turn.completed" &&
      event.turnId === live.turn.id &&
      event.requestId === live.runtimeTurnId
    ) {
      yield* live.activation.turns.onCompleted({
        responseText: event.responseText,
        turnId: live.turn.id,
      });
      live.settled = true;
      return;
    }
    return yield* Effect.fail(
      event.type === "error"
        ? eventError(event)
        : invalidProtocol("The managed Pi turn event sequence is invalid."),
    );
  },
);

type TurnExecutionContext = {
  readonly activation: PiManagedSessionActivationInput;
  /** What this live worker has received from each turn-context source. */
  readonly delivered: Map<string, string>;
  readonly state: SchedulerState;
  readonly turn: Turn;
  readonly worker: ManagedPiWorkerSession;
};

const failTurnOpen = Effect.fn("ManagedPi.failTurnOpen")(function* (
  activation: PiManagedSessionActivationInput,
  turn: Turn,
  error: NodeRuntimeErrorType,
) {
  const rejected = error.code === "frame_too_large";
  yield* activation.turns.onFailed({
    reason: rejected ? "turn_rejected" : failureReason(error),
    state: rejected ? "failed" : "outcome-unknown",
    turnId: turn.id,
  });
  if (!rejected) return yield* Effect.fail(error);
});

const openTurnRequest = Effect.fn("ManagedPi.openTurn")(function* (
  context: TurnExecutionContext,
) {
  const runtimeTurnId = promptRequestId(context.turn.id);
  const opened = yield* Effect.result(
    sendWithTurnContext({
      delivered: context.delivered,
      maxPromptBytes: MANAGED_PI_WORKER_MAX_PROMPT_BYTES,
      send: (text) =>
        context.worker.openRequest({
          requestId: runtimeTurnId,
          text,
          turnId: context.turn.id,
          type: "prompt",
        }),
      sources: context.activation.turnContext ?? [],
      text: context.turn.input.text,
    }),
  );
  if (opened._tag === "Failure") {
    yield* failTurnOpen(context.activation, context.turn, opened.failure);
    return;
  }
  return { request: opened.success, runtimeTurnId };
});

const makeLiveTurn = Effect.fn("ManagedPi.makeLiveTurn")(function* (
  context: TurnExecutionContext,
  opened: Exclude<
    Effect.Success<ReturnType<typeof openTurnRequest>>,
    undefined
  >,
) {
  return {
    activation: context.activation,
    interruptOutcome: yield* Deferred.make<
      "acknowledged",
      NodeRuntimeErrorType
    >(),
    interruptPending: false,
    request: opened.request,
    runtimeTurnId: opened.runtimeTurnId,
    settled: false,
    turn: context.turn,
    worker: context.worker,
  } satisfies LiveTurn;
});

const failUnstartedTurn = Effect.fn("ManagedPi.failUnstartedTurn")(function* (
  live: LiveTurn,
  error: NodeRuntimeErrorType,
) {
  yield* live.request.close;
  yield* live.activation.turns.onFailed({
    reason: failureReason(error),
    state: "outcome-unknown",
    turnId: live.turn.id,
  });
  return yield* Effect.fail(error);
});

const startEventFailure = (
  live: LiveTurn,
  event: ManagedPiWorkerEvent,
): NodeRuntimeErrorType | undefined => {
  if (
    event.type === "turn.started" &&
    event.turnId === live.turn.id &&
    event.requestId === live.runtimeTurnId
  ) {
    return;
  }
  return event.type === "error"
    ? eventError(event)
    : invalidProtocol("The managed Pi turn did not start correctly.");
};

const awaitTurnStart = Effect.fn("ManagedPi.awaitTurnStart")(function* (
  live: LiveTurn,
) {
  const result = yield* Effect.result(
    nextExpectedEvent(live.request, live.runtimeTurnId).pipe(
      Effect.timeoutOrElse({
        duration: "10 seconds",
        orElse: () =>
          Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The managed Pi worker did not acknowledge the turn in time.",
            ),
          ),
      }),
    ),
  );
  if (result._tag === "Failure") {
    return yield* failUnstartedTurn(live, result.failure);
  }
  const failure = startEventFailure(live, result.success);
  if (failure !== undefined) return yield* failUnstartedTurn(live, failure);
});

const recordTurnStarted = Effect.fn("ManagedPi.recordTurnStarted")(function* (
  state: SchedulerState,
  live: LiveTurn,
) {
  state.liveTurns.set(live.activation.sessionId, live);
  const started = yield* Effect.result(
    live.activation.turns.onStarted({
      runtimeTurnId: live.runtimeTurnId,
      turnId: live.turn.id,
    }),
  );
  if (started._tag === "Failure") {
    state.liveTurns.delete(live.activation.sessionId);
    yield* live.request.close;
    return yield* Effect.fail(started.failure);
  }
});

const awaitTurnTerminal = (state: SchedulerState, live: LiveTurn) =>
  Effect.result(
    Effect.raceFirst(
      nextExpectedEvent(live.request, live.runtimeTurnId),
      Deferred.await(live.interruptOutcome),
    ),
  ).pipe(
    Effect.ensuring(
      clearLive(state.liveTurns, live.activation.sessionId, live),
    ),
    Effect.ensuring(live.request.close),
  );

const persistTurnTerminal = Effect.fn("ManagedPi.persistTurnTerminal")(
  function* (state: SchedulerState, live: LiveTurn) {
    const terminal = yield* awaitTurnTerminal(state, live);
    if (terminal._tag === "Failure") {
      yield* settleLiveFailure(live, terminal.failure);
      return yield* Effect.fail(terminal.failure);
    }
    if (terminal.success === "acknowledged") return;
    const persisted = yield* Effect.result(
      persistPromptTerminal(live, terminal.success),
    );
    if (persisted._tag === "Failure") {
      yield* settleLiveFailure(live, persisted.failure);
      return yield* Effect.fail(persisted.failure);
    }
  },
);

const executeTurn = Effect.fn("ManagedPi.executeTurn")(function* (
  context: TurnExecutionContext,
) {
  const opened = yield* openTurnRequest(context);
  if (opened === undefined) return;
  const live = yield* makeLiveTurn(context, opened);
  yield* awaitTurnStart(live);
  yield* recordTurnStarted(context.state, live);
  yield* persistTurnTerminal(context.state, live);
});

type TurnWorkerContext = {
  readonly activation: PiManagedSessionActivationInput;
  readonly delivered: Map<string, string>;
  readonly state: SchedulerState;
  readonly worker: ManagedPiWorkerSession;
};

const drainNextTurn = Effect.fn("ManagedPi.drainNextTurn")(function* (
  context: TurnWorkerContext,
): Effect.fn.Return<void, NodeRuntimeErrorType> {
  yield* context.activation.turns.beforeDispatch();
  const turn = yield* context.activation.turns.claimNext();
  if (turn === undefined) return;
  const revalidated = yield* Effect.result(
    context.activation.turns.beforeDispatch(),
  );
  if (revalidated._tag === "Failure") {
    yield* context.activation.turns.onFailed({
      reason: "turn_rejected",
      state: "failed",
      turnId: turn.id,
    });
    return yield* Effect.fail(revalidated.failure);
  }
  yield* executeTurn({ ...context, turn });
  return yield* Effect.suspend(() => drainNextTurn(context));
});

const drainTurns = (context: TurnWorkerContext) =>
  Effect.suspend(() => drainNextTurn(context));

const runTurnWorker = (
  context: TurnWorkerContext,
  wake: Queue.Queue<boolean>,
) => Effect.forever(Queue.take(wake).pipe(Effect.andThen(drainTurns(context))));

type WorkerInitialization = {
  readonly activation: PiManagedSessionActivationInput;
  readonly agentDirectory: string;
  readonly auth: PrivateProviderCredential["auth"];
  readonly history: readonly ManagedPiHistoryTurn[];
  readonly lease: ProviderCredentialLease;
  readonly worker: ManagedPiWorkerSession;
};

const validateInitializationEvent = (
  event: ManagedPiWorkerEvent,
  requestId: string,
): Effect.Effect<void, NodeRuntimeErrorType> =>
  event.type === "initialized" &&
  event.requestId === requestId &&
  event.protocolVersion === 1
    ? Effect.void
    : Effect.fail(
        event.type === "error"
          ? eventError(event)
          : invalidProtocol("The managed Pi initialization event is invalid."),
      );

const awaitInitializationEvent = (
  request: ManagedPiWorkerRequest,
  requestId: string,
) =>
  nextExpectedEvent(request, requestId).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The managed Pi worker initialization deadline expired.",
          ),
        ),
    }),
    Effect.ensuring(request.close),
  );

const initializeWorker = Effect.fn("ManagedPi.initializeWorker")(function* (
  input: WorkerInitialization,
) {
  const { activation, agentDirectory, auth, history, lease, worker } = input;
  const requestId = initializeRequestId(activation.sessionId);
  const request = yield* worker.openRequest({
    agentDirectory,
    history,
    model: lease.model,
    protocolVersion: 1,
    providerCredential: { auth, providerId: lease.providerId },
    requestId,
    sessionId: activation.sessionId,
    type: "initialize",
    workingDirectory: activation.workingDirectory,
  });
  const event = yield* awaitInitializationEvent(request, requestId);
  yield* validateInitializationEvent(event, requestId);
  // Maia owns durable identity; workerSessionId remains diagnostic metadata.
});

const callActivationFailure = Effect.fn("ManagedPi.failActivation")(function* (
  activation: PiManagedSessionActivationInput,
  reason: "activation_failed" | "runtime_exited",
  called: { value: boolean },
) {
  if (called.value) return;
  called.value = true;
  yield* activation.onFailed(reason);
});

type LeaseCleanupGuard = { worker?: ManagedPiWorkerSession };

const releaseProviderLease = (
  authority: ProviderCredentialLeaseAuthority,
  lease: ProviderCredentialLease,
) =>
  authority
    .release({
      expectedFencingEpoch: lease.fencingEpoch,
      expectedRevision: lease.revision,
      leaseId: lease.leaseId,
      operationId: releaseLeaseOperationId(lease),
      ownerKind: lease.ownerKind,
      sessionId: lease.sessionId,
    })
    .pipe(
      Effect.asVoid,
      Effect.catch((error) =>
        Effect.logError(
          "maia.node.pi_managed_provider_lease_release_failed",
          new Map<string, unknown>([["code", error.code]]),
        ),
      ),
    );

const releaseAfterCleanWorker = Effect.fn("ManagedPi.releaseProviderLease")(
  function* (
    authority: ProviderCredentialLeaseAuthority,
    lease: ProviderCredentialLease,
    guard: LeaseCleanupGuard,
  ) {
    const worker = guard.worker;
    if (worker === undefined) {
      yield* releaseProviderLease(authority, lease);
      return;
    }
    const cleanup = yield* Effect.result(worker.cleanup);
    if (cleanup._tag === "Success" && cleanup.success.state === "clean") {
      yield* releaseProviderLease(authority, lease);
      return;
    }
    const code = cleanup._tag === "Failure" ? cleanup.failure.code : "unknown";
    yield* Effect.logError(
      "maia.node.pi_managed_provider_lease_preserved_after_uncertain_cleanup",
      new Map<string, unknown>([["code", code]]),
    );
  },
);

const hydrateProviderAuth = (
  authority: ProviderCredentialLeaseAuthority,
  lease: ProviderCredentialLease,
) =>
  authority.hydrate({
    credentialId: lease.credentialId,
    expectedFencingEpoch: lease.fencingEpoch,
    expectedRevision: lease.revision,
    leaseId: lease.leaseId,
    model: lease.model,
    ownerKind: lease.ownerKind,
    poolId: lease.poolId,
    providerId: lease.providerId,
    sessionId: lease.sessionId,
  });

type LeasedWorkerPreparation = {
  readonly activation: PiManagedSessionActivationInput;
  readonly cleanupGuard: LeaseCleanupGuard;
  readonly lease: ProviderCredentialLease;
  readonly state: SchedulerState;
};

const prepareLeasedWorker = Effect.fn("ManagedPi.prepareLeasedWorker")(
  function* (input: LeasedWorkerPreparation) {
    const { activation, cleanupGuard, lease, state } = input;
    const auth = yield* hydrateProviderAuth(state.providerLeases, lease);
    // Read history before process launch and any turn claim; skip when switch handoff owns history.
    const history =
      activation.skipHistorySeed === true
        ? []
        : yield* state.database.listManagedPiHistory(activation.sessionId);
    const agentDirectory = yield* prepareManagedPiAgentDirectory(
      activation.nodePrivateRoot,
      activation.sessionId,
    );
    const worker = yield* state.openWorker({
      artifact: state.artifact,
      commandId: activation.commandId,
      manager: state.manager,
      sessionId: activation.sessionId,
      workingDirectory: activation.workingDirectory,
      workspaceId: activation.workspaceId,
    });
    cleanupGuard.worker = worker;
    yield* initializeWorker({
      activation,
      agentDirectory,
      auth,
      history,
      lease,
      worker,
    });
    return worker;
  },
);

type LeasedActivation = LeasedWorkerPreparation & {
  readonly identity: ReturnType<typeof managedPiRuntimeIdentity>;
  readonly wake: Queue.Queue<boolean>;
};

const runLeasedActivation = Effect.fn("ManagedPi.runLeasedActivation")(
  function* (input: LeasedActivation) {
    const { activation, identity, state, wake } = input;
    const worker = yield* prepareLeasedWorker(input);
    yield* activation.onStarted({
      executableVersion: MANAGED_PI_EXECUTABLE_VERSION,
      ...identity,
    });
    yield* Queue.offer(wake, true);
    yield* Effect.raceFirst(
      runTurnWorker(
        {
          activation,
          delivered: openTurnContext(activation.turnContext),
          state,
          worker,
        },
        wake,
      ),
      worker.failure,
    );
  },
);

const providerLeaseAcquisition = (
  activation: PiManagedSessionActivationInput,
) => ({
  model: activation.provider.model,
  operationId: acquireLeaseOperationId(activation),
  ownerKind: "pi-managed-session" as const,
  poolId: activation.provider.poolId,
  providerId: activation.provider.providerId,
  sessionId: activation.sessionId,
});

const retryRecoveryLease = Effect.fn("ManagedPi.retryRecoveryLease")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  deadline: number,
): Effect.fn.Return<ProviderCredentialLease, NodeRuntimeErrorType> {
  const acquired = yield* Effect.result(
    state.providerLeases.acquire(providerLeaseAcquisition(activation)),
  );
  if (acquired._tag === "Success") return acquired.success;
  const now = Date.parse(DateTime.formatIso(yield* DateTime.now));
  if (acquired.failure.code !== "storage_conflict" || now >= deadline) {
    return yield* Effect.fail(acquired.failure);
  }
  yield* Effect.sleep(
    Duration.millis(
      Math.min(state.recoveryLeaseRetryMilliseconds, deadline - now),
    ),
  );
  return yield* retryRecoveryLease(state, activation, deadline);
});

const acquireProviderLease = Effect.fn("ManagedPi.acquireProviderLease")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
  ) {
    if (activation.request.kind === "start") {
      return yield* state.providerLeases.acquire(
        providerLeaseAcquisition(activation),
      );
    }
    const now = Date.parse(DateTime.formatIso(yield* DateTime.now));
    return yield* retryRecoveryLease(
      state,
      activation,
      now + PROVIDER_CREDENTIAL_LEASE_TTL_MS,
    );
  },
);

const remainingLeaseLifetime = Effect.fn("ManagedPi.leaseLifetime")(function* (
  lease: ProviderCredentialLease,
) {
  const now = Date.parse(DateTime.formatIso(yield* DateTime.now));
  const remaining =
    Date.parse(lease.expiresAt) - now - LEASE_EXPIRY_SAFETY_MARGIN_MS;
  if (!Number.isFinite(remaining) || remaining <= 0) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "deadline_exceeded",
        "The managed Pi provider lease has insufficient lifetime.",
      ),
    );
  }
  return remaining;
});

const leasedActivationDeadline = (remaining: number) => ({
  duration: Duration.millis(remaining),
  orElse: () =>
    Effect.fail(
      makeNodeRuntimeError(
        "deadline_exceeded",
        "The managed Pi provider lease deadline expired.",
      ),
    ),
});

const runActivation = Effect.fn("ManagedPi.runActivation")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  wake: Queue.Queue<boolean>,
) {
  const identity = yield* validateResumeIdentity(activation);
  const lease = yield* acquireProviderLease(state, activation);
  const cleanupGuard: LeaseCleanupGuard = {};
  yield* Effect.addFinalizer(() =>
    releaseAfterCleanWorker(state.providerLeases, lease, cleanupGuard),
  );
  const remaining = yield* remainingLeaseLifetime(lease);
  yield* runLeasedActivation({
    activation,
    cleanupGuard,
    identity,
    lease,
    state,
    wake,
  }).pipe(Effect.timeoutOrElse(leasedActivationDeadline(remaining)));
});

type ActivationProgress = {
  readonly failed: { value: boolean };
  readonly started: { value: boolean };
};

const trackActivationStart = (
  activation: PiManagedSessionActivationInput,
  progress: ActivationProgress,
): PiManagedSessionActivationInput => ({
  ...activation,
  onStarted: (binding) =>
    activation.onStarted(binding).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          progress.started.value = true;
        }),
      ),
    ),
});

const settleActivationFailure = Effect.fn("ManagedPi.settleActivationFailure")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
    input: {
      readonly error: NodeRuntimeErrorType;
      readonly progress: ActivationProgress;
    },
  ) {
    const live = state.liveTurns.get(activation.sessionId);
    if (live !== undefined) yield* settleLiveFailure(live, input.error);
    yield* callActivationFailure(
      activation,
      input.progress.started.value ? "runtime_exited" : "activation_failed",
      input.progress.failed,
    );
  },
);

const runManagedActivation = Effect.fn("ManagedPi.runManagedActivation")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
    wake: Queue.Queue<boolean>,
  ) {
    const progress: ActivationProgress = {
      failed: { value: false },
      started: { value: false },
    };
    const outcome = yield* Effect.result(
      runActivation(state, trackActivationStart(activation, progress), wake),
    );
    if (outcome._tag === "Failure") {
      yield* settleActivationFailure(state, activation, {
        error: outcome.failure,
        progress,
      });
    }
  },
);

const cleanupManagedActivation = Effect.fn("ManagedPi.cleanupActivation")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
  ) {
    const wake = state.wakeups.get(activation.sessionId);
    state.wakeups.delete(activation.sessionId);
    state.liveTurns.delete(activation.sessionId);
    state.active.delete(activation.sessionId);
    state.activations.delete(activation.sessionId);
    yield* state.sharedAdmission.release(activation.sessionId);
    if (wake !== undefined) yield* Queue.shutdown(wake);
  },
);

const startManagedActivation = Effect.fn("ManagedPi.startActivation")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
  ) {
    const wake = yield* Queue.dropping<boolean>(1);
    state.wakeups.set(activation.sessionId, wake);
    yield* runManagedActivation(state, activation, wake);
  },
);

/** Answers whether the Session still wants this launch; a read that fails withdraws it. */
const launchWanted = (activation: PiManagedSessionActivationInput) =>
  (activation.stillWanted ?? Effect.succeed(true)).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "maia.node.pi_managed_launch_check_failed",
        new Map([
          ["code", error.code],
          ["sessionId", activation.sessionId],
        ]),
      ).pipe(Effect.as(false)),
    ),
  );

/** A launch the Session no longer wants ends here, before any worker opens. */
const wantedManagedActivation = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) =>
  launchWanted(activation).pipe(
    Effect.flatMap((wanted) =>
      wanted
        ? Effect.scoped(startManagedActivation(state, activation))
        : Effect.logInfo(
            "maia.node.pi_managed_launch_withdrawn",
            new Map([["sessionId", activation.sessionId]]),
          ),
    ),
  );

const managedActivation = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  claim: {
    readonly registered: Deferred.Deferred<boolean>;
    readonly token: symbol;
  },
) =>
  Deferred.await(claim.registered).pipe(
    Effect.andThen(wantedManagedActivation(state, activation)),
    Effect.ensuring(cleanupManagedActivation(state, activation)),
    Effect.ensuring(
      releaseGeneration(state, activation.sessionId, claim.token),
    ),
  );

/**
 * Starts the activation fiber and registers it, with nothing that waits in
 * between, so a cancelled launch never leaves a Session marked active with
 * no fiber a stop could find. The fiber waits for the registration to finish,
 * so its launch check always follows it.
 */
const registerManagedActivation = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  token: symbol,
) =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      state.active.add(activation.sessionId);
      state.generations.set(activation.sessionId, token);
      const registered = yield* Deferred.make<boolean>();
      const fiber = yield* FiberSet.run(
        state.fibers,
        managedActivation(state, activation, { registered, token }),
      );
      if (state.active.has(activation.sessionId))
        state.activations.set(activation.sessionId, fiber);
      yield* Deferred.succeed(registered, true);
    }),
  );

const schedule = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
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
      yield* registerManagedActivation(state, activation, token);
    }),
  );

/** How long a stop waits for the worker's teardown before it answers. */
const STOP_TEARDOWN_DEADLINE = Duration.millis(
  processResourcePolicy.sessionStopWaitMilliseconds,
);

/**
 * Ends one live Session's worker: interrupting its activation fiber closes
 * the activation scope, which ends the worker and releases its lease. It
 * selects the fiber first, then runs `confirm`; a false answer leaves the
 * fiber running. Answers whether it ended in time; a slower teardown continues
 * after the deadline.
 */
const stopSession = (
  state: SchedulerState,
  sessionId: string,
  confirm: Effect.Effect<boolean, NodeRuntimeErrorType> = Effect.succeed(true),
): Effect.Effect<boolean, NodeRuntimeErrorType> =>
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

const wake = Effect.fn("ManagedPi.wake")(function* (
  wakeups: Map<string, Queue.Queue<boolean>>,
  sessionId: string,
) {
  const queue = wakeups.get(sessionId);
  if (queue !== undefined) yield* Queue.offer(queue, true);
});

const requireLiveTurn = (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly runtimeTurnId: string; readonly sessionId: string },
): Effect.Effect<LiveTurn, NodeRuntimeErrorType> => {
  const live = liveTurns.get(input.sessionId);
  return live?.runtimeTurnId === input.runtimeTurnId
    ? Effect.succeed(live)
    : Effect.fail(unavailableTurn());
};

const requestTurnInterrupt = (live: LiveTurn, requestId: string) =>
  Effect.result(
    Effect.acquireUseRelease(
      live.worker.openRequest({
        requestId,
        turnId: live.turn.id,
        type: "interrupt",
      }),
      (workerRequest) =>
        nextExpectedEvent(workerRequest, requestId).pipe(
          Effect.timeoutOrElse({
            duration: "10 seconds",
            orElse: () => Effect.fail(interruptFailure()),
          }),
        ),
      (workerRequest) => workerRequest.close,
    ),
  );

const interruptEventFailure = (
  live: LiveTurn,
  event: ManagedPiWorkerEvent,
): NodeRuntimeErrorType | undefined => {
  if (event.type === "turn.interrupted" && event.turnId === live.turn.id) {
    return undefined;
  }
  return event.type === "error" ? eventError(event) : interruptFailure();
};

const failInterrupt = Effect.fn("ManagedPi.failInterrupt")(function* (
  live: LiveTurn,
  error: NodeRuntimeErrorType,
) {
  yield* Deferred.fail(live.interruptOutcome, error);
  return yield* Effect.fail(interruptFailure());
});

const persistInterrupt = Effect.fn("ManagedPi.persistInterrupt")(function* (
  live: LiveTurn,
) {
  const persisted = yield* Effect.result(
    live.activation.turns.onInterrupted(live.turn.id),
  );
  if (persisted._tag === "Failure") {
    return yield* failInterrupt(live, persisted.failure);
  }
  live.settled = true;
  yield* Deferred.succeed(live.interruptOutcome, "acknowledged");
  return { acknowledged: true as const };
});

const interrupt = Effect.fn("ManagedPi.interrupt")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly runtimeTurnId: string; readonly sessionId: string },
) {
  const live = yield* requireLiveTurn(liveTurns, input);
  if (live.interruptPending) {
    yield* Deferred.await(live.interruptOutcome);
    return { acknowledged: true as const };
  }
  live.interruptPending = true;
  const event = yield* requestTurnInterrupt(
    live,
    interruptRequestId(input.runtimeTurnId),
  );
  if (event._tag === "Failure") {
    return yield* failInterrupt(live, event.failure);
  }
  const failure = interruptEventFailure(live, event.success);
  if (failure !== undefined) return yield* failInterrupt(live, failure);
  return yield* persistInterrupt(live);
});

export type PiManagedRuntimeApplication = {
  readonly artifact: ResolvedManagedPiWorkerArtifact;
  readonly database: NodeDatabaseResource;
  readonly manager: ProcessResourceManagerService;
  readonly providerLeases: ProviderCredentialLeaseAuthority;
};

type PiManagedRuntimeOptions = {
  readonly admission?: SessionRuntimeAdmission;
  /** Deterministic process substitute restricted to this module's tests. */
  readonly openWorkerForTest?: ManagedPiWorkerOpener;
  readonly recoveryLeaseRetryMilliseconds?: number;
};

const superviseScheduler = (
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeErrorType>,
) =>
  FiberSet.join(fibers).pipe(
    Effect.catch((error) =>
      Effect.logFatal(
        "maia.node.pi_managed_session_supervision_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.forkScoped,
  );

const makeSchedulerState = Effect.fn("ManagedPi.makeSchedulerState")(function* (
  application: PiManagedRuntimeApplication,
  options: PiManagedRuntimeOptions,
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeErrorType>,
) {
  return {
    activations: new Map<string, Fiber.Fiber<unknown, NodeRuntimeErrorType>>(),
    active: new Set<string>(),
    admission: yield* Semaphore.make(1),
    artifact: application.artifact,
    database: application.database,
    fibers,
    generations: new Map<string, symbol>(),
    liveTurns: new Map<string, LiveTurn>(),
    manager: application.manager,
    openWorker: options.openWorkerForTest ?? acquireManagedPiWorkerSession,
    providerLeases: application.providerLeases,
    recoveryLeaseRetryMilliseconds: Math.max(
      1,
      options.recoveryLeaseRetryMilliseconds ?? 1000,
    ),
    runtimeName: "managed_pi",
    sharedAdmission:
      options.admission ?? (yield* makeSessionRuntimeAdmission()),
    wakeups: new Map<string, Queue.Queue<boolean>>(),
  } satisfies SchedulerState;
});

export const makePiManagedRuntimeService = Effect.fn(
  "ManagedPi.makeRuntimeService",
)(function* (
  application: PiManagedRuntimeApplication,
  options: PiManagedRuntimeOptions = {},
): Effect.fn.Return<PiManagedRuntimeService, never, Scope.Scope> {
  const fibers = yield* FiberSet.make<unknown, NodeRuntimeErrorType>();
  yield* superviseScheduler(fibers);
  const state = yield* makeSchedulerState(application, options, fibers);
  return {
    activateSession: (activation) => schedule(state, activation),
    interruptRunningTurn: (input) => interrupt(state.liveTurns, input),
    restoresHistory: true,
    stopSession: (sessionId, confirm) => stopSession(state, sessionId, confirm),
    wakeSession: (sessionId) => wake(state.wakeups, sessionId),
  };
});
