/* eslint-disable functional/no-loop-statements, max-lines-per-function, max-params */
import { createHash } from "node:crypto";

import type {
  ManagedPiHistoryTurn,
  ManagedPiWorkerEvent,
} from "@maiaos/agent-harness/managed-worker/protocol";
import type { Turn } from "@maiaos/protocol";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  FiberSet,
  Queue,
  type Scope,
  Semaphore,
} from "effect";

import type {
  ProviderCredentialLease,
  ProviderCredentialLeaseAuthority,
} from "../../provider/lease-authority.js";
import type { PrivateProviderCredential } from "../../provider/pool-file.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError as NodeRuntimeErrorType,
} from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../session/runtime/admission.js";
import type { NodeDatabaseResource } from "../../storage/node-database.js";

import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "./service.js";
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
    `${activation.commandId}:${activation.activationAttemptId ?? "initial"}`,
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

type SchedulerState = {
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  readonly database: NodeDatabaseResource;
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeErrorType>;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly manager: ProcessResourceManagerService;
  readonly openWorker: ManagedPiWorkerOpener;
  readonly providerLeases: ProviderCredentialLeaseAuthority;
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

const executeTurn = Effect.fn("ManagedPi.executeTurn")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  worker: ManagedPiWorkerSession,
  turn: Turn,
) {
  const runtimeTurnId = promptRequestId(turn.id);
  const opened = yield* Effect.result(
    worker.openRequest({
      requestId: runtimeTurnId,
      text: turn.input.text,
      turnId: turn.id,
      type: "prompt",
    }),
  );
  if (opened._tag === "Failure") {
    yield* activation.turns.onFailed({
      reason:
        opened.failure.code === "frame_too_large"
          ? "turn_rejected"
          : failureReason(opened.failure),
      state:
        opened.failure.code === "frame_too_large"
          ? "failed"
          : "outcome-unknown",
      turnId: turn.id,
    });
    if (opened.failure.code !== "frame_too_large") {
      return yield* Effect.fail(opened.failure);
    }
    return;
  }
  const request = opened.success;
  const interruptOutcome = yield* Deferred.make<
    "acknowledged",
    NodeRuntimeErrorType
  >();
  const live: LiveTurn = {
    activation,
    interruptOutcome,
    interruptPending: false,
    request,
    runtimeTurnId,
    settled: false,
    turn,
    worker,
  };
  const firstResult = yield* Effect.result(
    nextExpectedEvent(request, runtimeTurnId).pipe(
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
  if (firstResult._tag === "Failure") {
    yield* request.close;
    yield* activation.turns.onFailed({
      reason: failureReason(firstResult.failure),
      state: "outcome-unknown",
      turnId: turn.id,
    });
    return yield* Effect.fail(firstResult.failure);
  }
  const first = firstResult.success;
  if (
    first.type !== "turn.started" ||
    first.turnId !== turn.id ||
    first.requestId !== runtimeTurnId
  ) {
    const failure =
      first.type === "error"
        ? eventError(first)
        : invalidProtocol("The managed Pi turn did not start correctly.");
    yield* request.close;
    yield* activation.turns.onFailed({
      reason: failureReason(failure),
      state: "outcome-unknown",
      turnId: turn.id,
    });
    return yield* Effect.fail(failure);
  }
  state.liveTurns.set(activation.sessionId, live);
  const started = yield* Effect.result(
    activation.turns.onStarted({ runtimeTurnId, turnId: turn.id }),
  );
  if (started._tag === "Failure") {
    state.liveTurns.delete(activation.sessionId);
    yield* request.close;
    return yield* Effect.fail(started.failure);
  }
  const terminal = yield* Effect.result(
    Effect.raceFirst(
      nextExpectedEvent(request, runtimeTurnId),
      Deferred.await(interruptOutcome),
    ),
  ).pipe(
    Effect.ensuring(clearLive(state.liveTurns, activation.sessionId, live)),
    Effect.ensuring(request.close),
  );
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
});

const drainTurns = Effect.fn("ManagedPi.drainTurns")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  worker: ManagedPiWorkerSession,
) {
  while (true) {
    yield* activation.turns.beforeDispatch();
    const turn = yield* activation.turns.claimNext();
    if (turn === undefined) return;
    const revalidated = yield* Effect.result(activation.turns.beforeDispatch());
    if (revalidated._tag === "Failure") {
      yield* activation.turns.onFailed({
        reason: "turn_rejected",
        state: "failed",
        turnId: turn.id,
      });
      return yield* Effect.fail(revalidated.failure);
    }
    yield* executeTurn(state, activation, worker, turn);
  }
});

const runTurnWorker = Effect.fn("ManagedPi.runTurnWorker")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  worker: ManagedPiWorkerSession,
  wake: Queue.Queue<boolean>,
) {
  yield* Effect.forever(
    Queue.take(wake).pipe(
      Effect.andThen(drainTurns(state, activation, worker)),
    ),
  );
});

const initializeWorker = Effect.fn("ManagedPi.initializeWorker")(function* (
  worker: ManagedPiWorkerSession,
  activation: PiManagedSessionActivationInput,
  agentDirectory: string,
  history: readonly ManagedPiHistoryTurn[],
  lease: ProviderCredentialLease,
  auth: PrivateProviderCredential["auth"],
) {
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
  const event = yield* nextExpectedEvent(request, requestId).pipe(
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
  if (
    event.type !== "initialized" ||
    event.requestId !== requestId ||
    event.protocolVersion !== 1
  ) {
    return yield* Effect.fail(
      event.type === "error"
        ? eventError(event)
        : invalidProtocol("The managed Pi initialization event is invalid."),
    );
  }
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

const runLeasedActivation = Effect.fn("ManagedPi.runLeasedActivation")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
    wake: Queue.Queue<boolean>,
    identity: ReturnType<typeof managedPiRuntimeIdentity>,
    lease: ProviderCredentialLease,
    cleanupGuard: LeaseCleanupGuard,
  ) {
    const auth = yield* state.providerLeases.hydrate({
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
    // Read history before process launch and any turn claim.
    const history = yield* state.database.listManagedPiHistory(
      activation.sessionId,
    );
    const agentDirectory = yield* prepareManagedPiAgentDirectory(
      activation.nodePrivateRoot,
      activation.sessionId,
    );
    const worker = yield* state.openWorker({
      commandId: activation.commandId,
      manager: state.manager,
      sessionId: activation.sessionId,
      workingDirectory: activation.workingDirectory,
      workspaceId: activation.workspaceId,
    });
    cleanupGuard.worker = worker;
    yield* initializeWorker(
      worker,
      activation,
      agentDirectory,
      history,
      lease,
      auth,
    );
    yield* activation.onStarted({
      executableVersion: MANAGED_PI_EXECUTABLE_VERSION,
      ...identity,
    });
    yield* Queue.offer(wake, true);
    yield* Effect.raceFirst(
      runTurnWorker(state, activation, worker, wake),
      worker.failure,
    );
  },
);

const runActivation = Effect.fn("ManagedPi.runActivation")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  wake: Queue.Queue<boolean>,
) {
  const identity = yield* validateResumeIdentity(activation);
  const provider = activation.provider;
  if (provider === undefined || activation.activationAttemptId === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The managed Pi provider selection is unavailable.",
      ),
    );
  }
  const lease = yield* state.providerLeases.acquire({
    model: provider.model,
    operationId: acquireLeaseOperationId(activation),
    ownerKind: "pi-managed-session",
    poolId: provider.poolId,
    providerId: provider.providerId,
    sessionId: activation.sessionId,
  });
  const cleanupGuard: LeaseCleanupGuard = {};
  yield* Effect.addFinalizer(() =>
    releaseAfterCleanWorker(state.providerLeases, lease, cleanupGuard),
  );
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
  yield* runLeasedActivation(
    state,
    activation,
    wake,
    identity,
    lease,
    cleanupGuard,
  ).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(remaining),
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The managed Pi provider lease deadline expired.",
          ),
        ),
    }),
  );
});

const managedActivation = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const wake = yield* Queue.dropping<boolean>(1);
      state.wakeups.set(activation.sessionId, wake);
      const started = { value: false };
      const failed = { value: false };
      const outcome = yield* Effect.result(
        runActivation(
          state,
          {
            ...activation,
            onStarted: (binding) =>
              activation.onStarted(binding).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    started.value = true;
                  }),
                ),
              ),
          },
          wake,
        ),
      );
      if (outcome._tag === "Success") return;
      const live = state.liveTurns.get(activation.sessionId);
      if (live !== undefined) yield* settleLiveFailure(live, outcome.failure);
      yield* callActivationFailure(
        activation,
        started.value ? "runtime_exited" : "activation_failed",
        failed,
      );
    }),
  ).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        const wake = state.wakeups.get(activation.sessionId);
        state.wakeups.delete(activation.sessionId);
        state.liveTurns.delete(activation.sessionId);
        state.active.delete(activation.sessionId);
        yield* state.sharedAdmission.release(activation.sessionId);
        if (wake !== undefined) yield* Queue.shutdown(wake);
      }),
    ),
  );

const schedule = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) =>
  state.admission.withPermit(
    Effect.gen(function* () {
      if (state.active.has(activation.sessionId)) return;
      if (!(yield* state.sharedAdmission.admit(activation.sessionId))) return;
      state.active.add(activation.sessionId);
      yield* FiberSet.run(state.fibers, managedActivation(state, activation));
    }),
  );

const wake = Effect.fn("ManagedPi.wake")(function* (
  wakeups: Map<string, Queue.Queue<boolean>>,
  sessionId: string,
) {
  const queue = wakeups.get(sessionId);
  if (queue !== undefined) yield* Queue.offer(queue, true);
});

const interrupt = Effect.fn("ManagedPi.interrupt")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly runtimeTurnId: string; readonly sessionId: string },
) {
  const live = liveTurns.get(input.sessionId);
  if (live?.runtimeTurnId !== input.runtimeTurnId) {
    return yield* Effect.fail(unavailableTurn());
  }
  if (live.interruptPending) {
    yield* Deferred.await(live.interruptOutcome);
    return { acknowledged: true as const };
  }
  live.interruptPending = true;
  const requestId = interruptRequestId(input.runtimeTurnId);
  const event = yield* Effect.result(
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
  if (
    event._tag === "Failure" ||
    event.success.type !== "turn.interrupted" ||
    event.success.turnId !== live.turn.id
  ) {
    const failure = (() => {
      if (event._tag === "Failure") return event.failure;
      if (event.success.type === "error") return eventError(event.success);
      return interruptFailure();
    })();
    yield* Deferred.fail(live.interruptOutcome, failure);
    return yield* Effect.fail(interruptFailure());
  }
  const persisted = yield* Effect.result(
    live.activation.turns.onInterrupted(live.turn.id),
  );
  if (persisted._tag === "Failure") {
    yield* Deferred.fail(live.interruptOutcome, persisted.failure);
    return yield* Effect.fail(interruptFailure());
  }
  live.settled = true;
  yield* Deferred.succeed(live.interruptOutcome, "acknowledged");
  return { acknowledged: true as const };
});

export type PiManagedRuntimeApplication = {
  readonly database: NodeDatabaseResource;
  readonly manager: ProcessResourceManagerService;
  readonly providerLeases: ProviderCredentialLeaseAuthority;
};

export const makePiManagedRuntimeService = Effect.fn(
  "ManagedPi.makeRuntimeService",
)(function* (
  application: PiManagedRuntimeApplication,
  options: {
    readonly admission?: SessionRuntimeAdmission;
    /** Deterministic process substitute restricted to this module's tests. */
    readonly openWorkerForTest?: ManagedPiWorkerOpener;
  } = {},
): Effect.fn.Return<PiManagedRuntimeService, never, Scope.Scope> {
  const fibers = yield* FiberSet.make<unknown, NodeRuntimeErrorType>();
  yield* FiberSet.join(fibers).pipe(
    Effect.catch((error) =>
      Effect.logFatal(
        "maia.node.pi_managed_session_supervision_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.forkScoped,
  );
  const state: SchedulerState = {
    active: new Set(),
    admission: yield* Semaphore.make(1),
    database: application.database,
    fibers,
    liveTurns: new Map(),
    manager: application.manager,
    openWorker: options.openWorkerForTest ?? acquireManagedPiWorkerSession,
    providerLeases: application.providerLeases,
    sharedAdmission:
      options.admission ?? (yield* makeSessionRuntimeAdmission()),
    wakeups: new Map(),
  };
  return {
    activateSession: (activation) => schedule(state, activation),
    interruptRunningTurn: (input) => interrupt(state.liveTurns, input),
    wakeSession: (sessionId) => wake(state.wakeups, sessionId),
  };
});
