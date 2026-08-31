import type { Turn, TurnTokenUsage } from "@maiaos/protocol";
import { Clock, Effect, FiberSet, Queue, type Scope, Semaphore } from "effect";
import { type ActorRefFrom, createActor } from "xstate";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../session/runtime/admission.js";

import {
  type CodexSessionLifecycleEvent,
  codexSessionLifecycleMachine,
} from "./session-lifecycle.js";
import {
  recordActiveCodexSessions,
  recordCodexSessionActivation,
  recordCodexSessionOutcome,
} from "./session-observability.js";
import type {
  CodexSessionBinding,
  CodexSessionSandboxMode,
  CodexTurnCompletion,
} from "./session-protocol.js";
import {
  activateCodexSession,
  type CodexSessionActivationRequest,
} from "./session-transport.js";
import {
  acquireCodexAppServerProcess,
  type CodexCommand,
  type CodexOwnedProcess,
  CodexProbeFailure,
  type CodexTransportFailureReason,
} from "./transport.js";
import {
  type CodexTurnLifecycleEvent,
  codexTurnLifecycleMachine,
} from "./turn/lifecycle.js";
import {
  annotateCodexAdapterDiscriminator,
  type CodexTurnOutcome,
  recordCodexTurnOutcome,
} from "./turn/observability.js";
import {
  type CodexRunningTurn,
  CodexTurnFailure,
  type CodexTurnFailureReason,
  type CodexTurnInterruptAcknowledgement,
  interruptCodexTurn,
  startCodexTurn,
} from "./turn/transport.js";

type SessionActor = ActorRefFrom<typeof codexSessionLifecycleMachine>;
type TurnActor = ActorRefFrom<typeof codexTurnLifecycleMachine>;

export type CodexSessionTurnOperations = {
  readonly beforeDispatch: (
    turn: Turn,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly claimNext: () => Effect.Effect<Turn | undefined, NodeRuntimeError>;
  readonly onCompleted: (input: {
    readonly responseText: string;
    readonly tokenUsage?: TurnTokenUsage;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onFailed: (input: {
    readonly reason:
      | "approval_required"
      | "output_limit_exceeded"
      | "protocol_invalid"
      | "repository_changed"
      | "runtime_exited"
      | "runtime_failed"
      | "turn_deadline_exceeded"
      | "turn_rejected";
    readonly state: "failed" | "outcome-unknown";
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onInterrupted: (
    turnId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (input: {
    readonly runtimeTurnId: string;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
};

export type CodexSessionActivationInput = {
  readonly command: CodexCommand;
  readonly commandId: string;
  readonly maiaVersion: string;
  readonly onFailed: (
    reason: "activation_failed" | "runtime_exited",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (
    binding: CodexSessionBinding,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly request: CodexSessionActivationRequest;
  readonly sandboxMode?: CodexSessionSandboxMode;
  readonly sessionId: string;
  readonly turns: CodexSessionTurnOperations;
  readonly workingDirectory: string;
  readonly workspaceId: string;
};

export type CodexRunningTurnInterruptInput = {
  readonly runtimeTurnId: string;
  readonly sessionId: string;
};

export type CodexSessionScheduler = {
  readonly interruptRunningTurn: (
    input: CodexRunningTurnInterruptInput,
  ) => Effect.Effect<CodexTurnInterruptAcknowledgement, NodeRuntimeError>;
  readonly schedule: (
    input: CodexSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly wake: (sessionId: string) => Effect.Effect<void, NodeRuntimeError>;
};

export type CodexSessionSupervisionFailureHandler = (
  failure: NodeRuntimeError,
) => Effect.Effect<void>;

const transition = (actor: SessionActor, event: CodexSessionLifecycleEvent) =>
  Effect.sync(() => {
    actor.send(event);
  });

const transitionTurn = (actor: TurnActor, event: CodexTurnLifecycleEvent) =>
  Effect.sync(() => {
    actor.send(event);
  });

const openSessionRuntime = Effect.fn("CodexSession.openRuntime")(function* (
  manager: ProcessResourceManagerService,
  input: CodexSessionActivationInput,
) {
  const owned = yield* acquireCodexAppServerProcess(manager, input.command, {
    commandId: input.commandId,
    kind: "codex-session",
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
  });
  const binding = yield* activateCodexSession(owned, {
    maiaVersion: input.maiaVersion,
    request: input.request,
    ...(input.sandboxMode === undefined
      ? {}
      : { sandboxMode: input.sandboxMode }),
    sessionId: input.sessionId,
    workingDirectory: input.workingDirectory,
  });
  yield* input.onStarted(binding);
  return { binding, owned };
});

const activateSessionRuntime = (
  manager: ProcessResourceManagerService,
  input: CodexSessionActivationInput,
  operation: "resume" | "start",
) =>
  Effect.gen(function* () {
    const [duration, outcome] = yield* Effect.timed(
      Effect.result(openSessionRuntime(manager, input)),
    );
    if (outcome._tag === "Failure") {
      yield* recordCodexSessionActivation(
        operation,
        "activation_failed",
        duration,
      );
      return yield* Effect.fail(outcome.failure);
    }
    yield* recordCodexSessionActivation(operation, "ready", duration);
    return outcome.success;
  }).pipe(
    Effect.withSpan("maia.node.runtime.codex.session.activation", {
      attributes: { operation, runtime: "codex" },
    }),
  );

const turnFailureState = (
  reason: CodexTurnFailureReason,
): "failed" | "outcome-unknown" =>
  reason === "approval_required" ? "failed" : "outcome-unknown";

const turnFailureOutcome = (
  reason: CodexTurnFailureReason,
): CodexTurnOutcome =>
  reason === "approval_required" ? `failed:${reason}` : `unknown:${reason}`;

const turnCompletionOutcome = (
  completion: CodexTurnCompletion,
): CodexTurnOutcome => {
  if (completion.state === "completed") return "completed";
  return completion.state === "interrupted"
    ? "interrupted"
    : "failed:turn_rejected";
};

const annotateTurnOutcome = (turnOutcome: CodexTurnOutcome) =>
  Effect.annotateCurrentSpan({ turnOutcome });

type LiveTurnRegistry = Map<string, CodexRunningTurn>;

const liveTurnUnavailableError = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The live Codex turn is not available.",
  );

const liveTurnFailedError = (error: unknown) =>
  asNodeRuntimeError(
    error,
    "outcome_unknown",
    "The Codex turn interrupt failed.",
  );

const registerLiveTurn = (
  liveTurns: LiveTurnRegistry,
  sessionId: string,
  running: CodexRunningTurn,
): void => {
  liveTurns.set(sessionId, running);
};

const unregisterLiveTurn = (
  liveTurns: LiveTurnRegistry,
  sessionId: string,
  running: CodexRunningTurn,
): void => {
  if (liveTurns.get(sessionId) === running) liveTurns.delete(sessionId);
};

type TurnExecutionContext = {
  readonly actor: TurnActor;
  readonly binding: CodexSessionBinding;
  readonly input: CodexSessionActivationInput;
  readonly liveTurns: LiveTurnRegistry;
  readonly owned: CodexOwnedProcess;
  readonly startedAtNanos: bigint;
  readonly turn: Turn;
};

type PendingTurnExecution = Omit<
  TurnExecutionContext,
  "actor" | "startedAtNanos"
>;

const revalidateTurnRepository = Effect.fn("CodexTurn.revalidate")(function* (
  context: TurnExecutionContext,
) {
  const repository = yield* Effect.result(
    context.input.turns.beforeDispatch(context.turn),
  );
  if (repository._tag === "Success") return true;
  yield* context.input.turns.onFailed({
    reason: "repository_changed",
    state: "failed",
    turnId: context.turn.id,
  });
  yield* transitionTurn(context.actor, { type: "fail" });
  yield* recordCodexTurnOutcome(
    "failed:repository_changed",
    context.startedAtNanos,
  );
  return false;
});

const bindLiveRuntimeTurn = Effect.fn("CodexTurn.bindLive")(function* (
  context: TurnExecutionContext,
  running: CodexRunningTurn,
) {
  registerLiveTurn(context.liveTurns, context.input.sessionId, running);
  const started = yield* Effect.result(
    context.input.turns.onStarted({
      runtimeTurnId: running.runtimeTurnId,
      turnId: context.turn.id,
    }),
  );
  if (started._tag === "Failure") {
    unregisterLiveTurn(context.liveTurns, context.input.sessionId, running);
    return yield* Effect.fail(started.failure);
  }
  yield* transitionTurn(context.actor, { type: "start" });
});

const executeRuntimeTurn = Effect.fn("CodexTurn.executeRuntime")(function* (
  context: TurnExecutionContext,
) {
  const running = yield* startCodexTurn(
    context.owned,
    context.binding,
    context.turn.input,
  );
  yield* bindLiveRuntimeTurn(context, running);
  return yield* running.completion.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        unregisterLiveTurn(context.liveTurns, context.input.sessionId, running);
      }),
    ),
  );
});

const persistTurnFailure = Effect.fn("CodexTurn.persistFailure")(function* (
  context: TurnExecutionContext,
  failure: CodexTurnFailure,
) {
  const reason = failure.reason;
  const state = turnFailureState(reason);
  if (failure.discriminator !== undefined) {
    yield* annotateCodexAdapterDiscriminator(failure.discriminator);
  }
  yield* context.input.turns.onFailed({
    reason,
    state,
    turnId: context.turn.id,
  });
  yield* transitionTurn(context.actor, {
    type: state === "failed" ? "fail" : "unknown",
  });
  yield* recordCodexTurnOutcome(
    turnFailureOutcome(reason),
    context.startedAtNanos,
  );
  if (reason !== "approval_required") return yield* Effect.fail(failure);
});

const persistCompletedTurn = Effect.fn("CodexTurn.persistCompleted")(function* (
  context: TurnExecutionContext,
  execution: CodexTurnCompletion,
) {
  if (execution.state !== "completed") return;
  yield* context.input.turns.onCompleted({
    responseText: execution.responseText,
    ...(execution.tokenUsage === undefined
      ? {}
      : { tokenUsage: execution.tokenUsage }),
    turnId: context.turn.id,
  });
  yield* transitionTurn(context.actor, { type: "complete" });
  yield* recordCodexTurnOutcome(
    "completed",
    context.startedAtNanos,
    execution.tokenUsage,
  );
});

const persistInterruptedTurn = Effect.fn("CodexTurn.persistInterrupted")(
  function* (context: TurnExecutionContext) {
    yield* context.input.turns.onInterrupted(context.turn.id);
    yield* transitionTurn(context.actor, { type: "interrupt" });
    yield* recordCodexTurnOutcome("interrupted", context.startedAtNanos);
  },
);

const persistRejectedTurn = Effect.fn("CodexTurn.persistRejected")(function* (
  context: TurnExecutionContext,
) {
  yield* context.input.turns.onFailed({
    reason: "turn_rejected",
    state: "failed",
    turnId: context.turn.id,
  });
  yield* transitionTurn(context.actor, { type: "fail" });
  yield* recordCodexTurnOutcome("failed:turn_rejected", context.startedAtNanos);
});

const persistTurnSuccess = (
  context: TurnExecutionContext,
  execution: CodexTurnCompletion,
) => {
  if (execution.state === "completed") {
    return persistCompletedTurn(context, execution);
  }
  if (execution.state === "interrupted") {
    return persistInterruptedTurn(context);
  }
  return persistRejectedTurn(context);
};

const runCodexTurn = Effect.fn("maia.node.runtime.codex.turn")(function* (
  pending: PendingTurnExecution,
) {
  const startedAtNanos = yield* Clock.monotonicTimeNanos;
  const actor = yield* Effect.acquireRelease(
    Effect.sync(() => createActor(codexTurnLifecycleMachine).start()),
    (value) => Effect.sync(() => value.stop()),
  );
  const context = { ...pending, actor, startedAtNanos };
  yield* transitionTurn(actor, { type: "dispatch" });
  if (!(yield* revalidateTurnRepository(context))) {
    yield* annotateTurnOutcome("failed:repository_changed");
    return;
  }
  const execution = yield* Effect.result(executeRuntimeTurn(context));
  if (execution._tag === "Success") {
    yield* persistTurnSuccess(context, execution.success);
    yield* annotateTurnOutcome(turnCompletionOutcome(execution.success));
    return;
  }
  if (execution.failure instanceof CodexTurnFailure) {
    yield* annotateTurnOutcome(turnFailureOutcome(execution.failure.reason));
    return yield* persistTurnFailure(context, execution.failure);
  }
  return yield* Effect.fail(execution.failure);
});

const runNextAvailableTurn = Effect.fn("CodexSession.runNextAvailableTurn")(
  function* (context: Omit<PendingTurnExecution, "turn">) {
    const turn = yield* context.input.turns.claimNext();
    if (turn === undefined) return false;
    yield* Effect.scoped(runCodexTurn({ ...context, turn })).pipe(
      Effect.annotateSpans({ runtime: "codex" }),
    );
    return true;
  },
);

const runAvailableTurns = (
  context: Omit<PendingTurnExecution, "turn">,
): Effect.Effect<void, CodexTurnFailure | NodeRuntimeError> =>
  runNextAvailableTurn(context).pipe(
    Effect.repeat({ while: (claimed) => claimed }),
    Effect.asVoid,
    Effect.withSpan("CodexSession.runAvailableTurns"),
  );

const runTurnWorker = Effect.fn("CodexSession.runTurnWorker")(function* (
  context: Omit<PendingTurnExecution, "turn">,
  wake: Queue.Queue<boolean>,
) {
  yield* Effect.forever(
    Queue.take(wake).pipe(Effect.andThen(() => runAvailableTurns(context))),
  );
});

const turnFailureReasonFromTransport = (
  reason: CodexTransportFailureReason,
): Extract<
  CodexTurnFailureReason,
  "output_limit_exceeded" | "protocol_invalid" | "runtime_exited"
> => {
  if (reason === "output_limit_exceeded") return "output_limit_exceeded";
  if (reason === "protocol_invalid") return "protocol_invalid";
  return "runtime_exited";
};

const awaitUnexpectedSessionExit = (input: {
  readonly owned: CodexOwnedProcess;
}) =>
  input.owned.transport
    .failure()
    .pipe(
      Effect.mapError(
        (failure) =>
          new CodexTurnFailure(turnFailureReasonFromTransport(failure.reason)),
      ),
    );

const runActivation = Effect.fn("CodexSession.runActivation")(
  function* (context: {
    readonly actor: SessionActor;
    readonly input: CodexSessionActivationInput;
    readonly liveTurns: LiveTurnRegistry;
    readonly manager: ProcessResourceManagerService;
    readonly wake: Queue.Queue<boolean>;
  }) {
    const { actor, input, liveTurns, manager, wake } = context;
    const operation = input.request.kind;
    yield* transition(actor, {
      type: operation === "resume" ? "recover" : "claim",
    });
    const runtime = yield* activateSessionRuntime(manager, input, operation);
    yield* transition(actor, { type: "ready" });
    yield* Queue.offer(wake, true);
    yield* Effect.raceFirst(
      runTurnWorker(
        {
          binding: runtime.binding,
          input,
          liveTurns,
          owned: runtime.owned,
        },
        wake,
      ),
      awaitUnexpectedSessionExit(runtime),
    );
  },
);

const recoverableActivationErrorCodes = new Set<NodeRuntimeError["code"]>([
  "deadline_exceeded",
  "frame_invalid",
  "frame_too_large",
  "outcome_unknown",
  "path_invalid",
  "saturated",
  "transport_failed",
]);

const activationFailureReason = (
  error: CodexProbeFailure | CodexTurnFailure | NodeRuntimeError,
): "activation_failed" | "runtime_exited" | undefined => {
  if (error instanceof CodexProbeFailure) return "activation_failed";
  if (error instanceof CodexTurnFailure) return "runtime_exited";
  return recoverableActivationErrorCodes.has(error.code)
    ? "activation_failed"
    : undefined;
};

const handleActivationError = (
  input: CodexSessionActivationInput,
  actor: SessionActor,
  error: CodexProbeFailure | CodexTurnFailure | NodeRuntimeError,
): Effect.Effect<void, NodeRuntimeError> => {
  const reason = activationFailureReason(error);
  if (reason === undefined) {
    return Effect.fail(
      error instanceof NodeRuntimeError
        ? error
        : makeNodeRuntimeError(
            "internal_error",
            "The Codex session supervision failed.",
          ),
    );
  }
  actor.send({ type: "fail" });
  return Effect.logWarning(
    "maia.node.codex_session_failed",
    new Map<string, unknown>([
      ["failureReason", "reason" in error ? error.reason : error.code],
      ["operation", input.request.kind],
      ["sessionOutcome", reason],
    ]),
  ).pipe(
    Effect.andThen(input.onFailed(reason)),
    Effect.andThen(recordCodexSessionOutcome(input.request.kind, reason)),
  );
};

const runOwnedActivation = Effect.fn("CodexSession.runOwnedActivation")(
  function* (context: {
    readonly input: CodexSessionActivationInput;
    readonly liveTurns: LiveTurnRegistry;
    readonly manager: ProcessResourceManagerService;
    readonly wake: Queue.Queue<boolean>;
  }) {
    const actor = yield* Effect.acquireRelease(
      Effect.sync(() => createActor(codexSessionLifecycleMachine).start()),
      (value) => Effect.sync(() => value.stop()),
    );
    return yield* runActivation({
      actor,
      input: context.input,
      liveTurns: context.liveTurns,
      manager: context.manager,
      wake: context.wake,
    }).pipe(
      Effect.catch((error) =>
        handleActivationError(context.input, actor, error),
      ),
    );
  },
);

const makeSessionAdmission = (
  active: Set<string>,
  sharedAdmission: SessionRuntimeAdmission,
) =>
  Effect.fn("CodexSession.admit")(function* (
    input: CodexSessionActivationInput,
  ) {
    if (active.has(input.sessionId)) return false;
    if (!(yield* sharedAdmission.admit(input.sessionId))) return false;
    active.add(input.sessionId);
    yield* recordActiveCodexSessions(active.size);
    return true;
  });

const releaseManagedActivation = (context: {
  readonly active: Set<string>;
  readonly admission: SessionRuntimeAdmission;
  readonly input: CodexSessionActivationInput;
  readonly liveTurns: LiveTurnRegistry;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
}) =>
  Effect.gen(function* () {
    const wake = context.wakeups.get(context.input.sessionId);
    context.wakeups.delete(context.input.sessionId);
    context.liveTurns.delete(context.input.sessionId);
    if (wake !== undefined) yield* Queue.shutdown(wake);
    context.active.delete(context.input.sessionId);
    yield* context.admission.release(context.input.sessionId);
    yield* recordActiveCodexSessions(context.active.size);
  });

const makeManagedActivation = (context: {
  readonly active: Set<string>;
  readonly admission: SessionRuntimeAdmission;
  readonly input: CodexSessionActivationInput;
  readonly liveTurns: LiveTurnRegistry;
  readonly manager: ProcessResourceManagerService;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const wake = yield* Queue.dropping<boolean>(1);
      context.wakeups.set(context.input.sessionId, wake);
      yield* runOwnedActivation({
        input: context.input,
        liveTurns: context.liveTurns,
        manager: context.manager,
        wake,
      });
    }),
  ).pipe(Effect.asVoid, Effect.ensuring(releaseManagedActivation(context)));

const escalateSupervisionFailure: CodexSessionSupervisionFailureHandler = (
  failure,
) =>
  Effect.logFatal(
    "maia.node.codex_session_supervision_failed",
    new Map<string, unknown>([["code", failure.code]]),
  ).pipe(
    Effect.andThen(
      Effect.sync(() => {
        try {
          process.kill(process.pid, "SIGTERM");
        } catch {
          // The fatal local diagnostic already records the failed escalation.
        }
      }),
    ),
  );

const makeSessionSchedule = (input: {
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
  readonly liveTurns: LiveTurnRegistry;
  readonly manager: ProcessResourceManagerService;
  readonly sharedAdmission: SessionRuntimeAdmission;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
}) => {
  const admit = makeSessionAdmission(input.active, input.sharedAdmission);
  return Effect.fn("CodexSession.schedule")(
    (activationInput: CodexSessionActivationInput) =>
      input.admission.withPermit(
        Effect.gen(function* () {
          if (!(yield* admit(activationInput))) return;
          const activation = makeManagedActivation({
            active: input.active,
            admission: input.sharedAdmission,
            input: activationInput,
            liveTurns: input.liveTurns,
            manager: input.manager,
            wakeups: input.wakeups,
          });
          yield* FiberSet.run(input.fibers, activation);
        }),
      ),
  );
};

const makeSessionWake = (wakeups: Map<string, Queue.Queue<boolean>>) =>
  Effect.fn("CodexSession.wake")(function* (sessionId: string) {
    const wake = wakeups.get(sessionId);
    if (wake === undefined) return;
    yield* Queue.offer(wake, true);
  });

const resolveLiveTurn = (
  liveTurns: LiveTurnRegistry,
  input: CodexRunningTurnInterruptInput,
): CodexRunningTurn | undefined => {
  if (input.sessionId.length === 0 || input.runtimeTurnId.length === 0) {
    return undefined;
  }
  const live = liveTurns.get(input.sessionId);
  return live?.runtimeTurnId === input.runtimeTurnId ? live : undefined;
};

const makeSessionInterrupt = (liveTurns: LiveTurnRegistry) =>
  Effect.fn("CodexSession.interruptRunningTurn")(function* (
    input: CodexRunningTurnInterruptInput,
  ): Effect.fn.Return<CodexTurnInterruptAcknowledgement, NodeRuntimeError> {
    const live = resolveLiveTurn(liveTurns, input);
    if (live === undefined) {
      return yield* Effect.fail(liveTurnUnavailableError());
    }
    const outcome = yield* Effect.result(interruptCodexTurn(live));
    if (outcome._tag === "Success") return outcome.success;
    if (
      outcome.failure instanceof CodexTurnFailure &&
      outcome.failure.discriminator !== undefined
    ) {
      yield* annotateCodexAdapterDiscriminator(outcome.failure.discriminator);
    }
    return yield* Effect.fail(liveTurnFailedError(outcome.failure));
  });

type CodexSessionSchedulerOptions = {
  readonly admission?: SessionRuntimeAdmission;
  readonly handleSupervisionFailure?: CodexSessionSupervisionFailureHandler;
  readonly manager: ProcessResourceManagerService;
};

const acquireSessionFibers = Effect.fn("CodexSession.acquireFibers")(function* (
  options: CodexSessionSchedulerOptions,
) {
  const fibers = yield* FiberSet.make<unknown, NodeRuntimeError>();
  yield* FiberSet.join(fibers).pipe(
    Effect.catch(
      options.handleSupervisionFailure ?? escalateSupervisionFailure,
    ),
    Effect.forkScoped,
  );
  return fibers;
});

export const makeCodexSessionScheduler = Effect.fn(
  "CodexSession.makeScheduler",
)(function* (
  options: CodexSessionSchedulerOptions,
): Effect.fn.Return<CodexSessionScheduler, never, Scope.Scope> {
  const fibers = yield* acquireSessionFibers(options);
  const admission = yield* Semaphore.make(1);
  const sharedAdmission =
    options.admission ?? (yield* makeSessionRuntimeAdmission());
  const active = new Set<string>();
  const liveTurns: LiveTurnRegistry = new Map();
  const wakeups = new Map<string, Queue.Queue<boolean>>();
  return {
    interruptRunningTurn: makeSessionInterrupt(liveTurns),
    schedule: makeSessionSchedule({
      active,
      admission,
      fibers,
      liveTurns,
      manager: options.manager,
      sharedAdmission,
      wakeups,
    }),
    wake: makeSessionWake(wakeups),
  };
});
