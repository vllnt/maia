import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Turn } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  FiberSet,
  Predicate,
  Queue,
  type Scope,
  Semaphore,
} from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../session/runtime/admission.js";

import { type PiRpcActivationRequest, PiRpcFailure } from "./contract.js";
import type {
  PiRpcAssistantMessage,
  PiRpcConversation,
  PiRpcMessageEndObservation,
  PiRpcPromptRun,
  PiRpcSettlement,
} from "./conversation.js";

export type PiRpcSessionBinding = {
  readonly executableVersion: string;
  /** Pi's native session identifier. */
  readonly runtimeSessionId: string;
  /** Pi's persistent JSONL session file. */
  readonly runtimeThreadId: string;
};

export type PiRpcSessionTurnOperations = {
  readonly claimNext: () => Effect.Effect<Turn | undefined, NodeRuntimeError>;
  readonly onCompleted: (input: {
    readonly responseText: string;
    readonly turnId: string;
  }) => Effect.Effect<void, NodeRuntimeError>;
  readonly onFailed: (input: {
    readonly reason:
      | "output_limit_exceeded"
      | "protocol_invalid"
      | "runtime_exited"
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

export type PiRpcSessionActivationInput = {
  readonly commandId: string;
  readonly nodePrivateRoot: string;
  readonly onFailed: (
    reason: "activation_failed" | "runtime_exited",
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly onStarted: (
    binding: PiRpcSessionBinding,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly request:
    | {
        readonly kind: "resume";
        readonly runtimeSessionId: string;
        readonly runtimeThreadId: string;
      }
    | { readonly kind: "start" };
  readonly sessionId: string;
  readonly turns: PiRpcSessionTurnOperations;
  readonly workspaceId: string;
};

export type PiRpcOpenedSession = {
  readonly authorizeTurn: Effect.Effect<void, NodeRuntimeError | PiRpcFailure>;
  readonly conversation: PiRpcConversation;
  readonly executableVersion: string;
};

export type PiRpcSessionOpener = (
  input: PiRpcSessionActivationInput,
) => Effect.Effect<
  PiRpcOpenedSession,
  NodeRuntimeError | PiRpcFailure,
  Scope.Scope
>;

export type PiRpcRunningTurnInterruptInput = {
  readonly runtimeTurnId: string;
  readonly sessionId: string;
};

export type PiRpcSessionScheduler = {
  readonly interruptRunningTurn: (
    input: PiRpcRunningTurnInterruptInput,
  ) => Effect.Effect<{ readonly acknowledged: true }, NodeRuntimeError>;
  readonly schedule: (
    input: PiRpcSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly wake: (sessionId: string) => Effect.Effect<void, NodeRuntimeError>;
};

type LiveTurn = {
  readonly conversation: PiRpcConversation;
  readonly interruptOutcome: Deferred.Deferred<"acknowledged" | "failed">;
  interruptPending: boolean;
  readonly prompt: PiRpcPromptRun;
  readonly turnId: string;
};

const runtimeTurnId = (turnId: string): string =>
  `pi.turn.${createHash("sha256").update(turnId).digest("hex").slice(0, 48)}`;

const abortRequestId = (runtimeId: string): string =>
  `pi.abort.${createHash("sha256").update(runtimeId).digest("hex").slice(0, 48)}`;

const activationRequest = (
  input: PiRpcSessionActivationInput,
  nativeSessionId: string,
): PiRpcActivationRequest =>
  input.request.kind === "start"
    ? { kind: "fresh", sessionId: nativeSessionId }
    : {
        kind: "resume",
        sessionFile: input.request.runtimeThreadId,
        sessionId: input.request.runtimeSessionId,
      };

export const piRpcActivationRequest = activationRequest;

const responseText = (message: PiRpcAssistantMessage): string => {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    throw new TypeError("The Pi RPC assistant content is invalid.");
  }
  return content
    .reduce<string[]>((parts, part: unknown) => {
      if (
        !Predicate.hasProperty(part, "type") ||
        typeof part.type !== "string"
      ) {
        throw new TypeError("The Pi RPC assistant content is invalid.");
      }
      if (part.type === "thinking") return parts;
      if (
        part.type !== "text" ||
        !Predicate.hasProperty(part, "text") ||
        typeof part.text !== "string"
      ) {
        throw new TypeError(
          "Pi RPC emitted non-conversation assistant content.",
        );
      }
      return [...parts, part.text];
    }, [])
    .join("");
};

const boundedResponseText = (
  message: PiRpcAssistantMessage,
): Effect.Effect<string, PiRpcFailure> =>
  Effect.try({
    catch: (error) =>
      error instanceof PiRpcFailure
        ? error
        : new PiRpcFailure({
            message: "Pi RPC emitted invalid assistant content.",
            reason: "protocol_invalid",
          }),
    try: () => {
      const value = responseText(message);
      if (Buffer.byteLength(value, "utf8") > 32 * 1024) {
        throw new PiRpcFailure({
          message: "Pi RPC emitted an oversized assistant response.",
          reason: "output_limit_exceeded",
        });
      }
      return value;
    },
  });

type PersistedTurnFailure = Pick<
  Parameters<PiRpcSessionTurnOperations["onFailed"]>[0],
  "reason" | "state"
>;

const persistedTurnFailure = (failure: PiRpcFailure): PersistedTurnFailure => {
  if (
    failure.reason === "command_rejected" ||
    failure.reason === "invalid_request"
  ) {
    return { reason: "turn_rejected", state: "failed" };
  }
  if (failure.reason === "output_limit_exceeded") {
    return {
      reason: "output_limit_exceeded",
      state: "outcome-unknown",
    };
  }
  if (
    failure.reason === "prompt_acceptance_unknown" ||
    failure.reason === "request_outcome_unknown"
  ) {
    return { reason: "turn_deadline_exceeded", state: "outcome-unknown" };
  }
  if (
    failure.reason === "protocol_invalid" ||
    failure.reason === "lifecycle_invalid"
  ) {
    return { reason: "protocol_invalid", state: "outcome-unknown" };
  }
  return { reason: "runtime_exited", state: "outcome-unknown" };
};

const persistFailure = (
  input: PiRpcSessionActivationInput,
  turn: Turn,
  failure: PiRpcFailure,
) =>
  input.turns.onFailed({
    ...persistedTurnFailure(failure),
    turnId: turn.id,
  });

type ExecuteTurnInput = {
  readonly activation: PiRpcSessionActivationInput;
  readonly conversation: PiRpcConversation;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly turn: Turn;
};

const clearLiveTurn = (input: ExecuteTurnInput, live: LiveTurn) =>
  Effect.sync(() => {
    if (input.liveTurns.get(input.activation.sessionId) === live) {
      input.liveTurns.delete(input.activation.sessionId);
    }
  });

const startLiveTurn = Effect.fn("PiRpcSession.startLiveTurn")(function* (
  input: ExecuteTurnInput,
) {
  const requestId = runtimeTurnId(input.turn.id);
  const prompt = yield* input.conversation.prompt({
    message: input.turn.input.text,
    requestId,
  });
  const interruptOutcome = yield* Deferred.make<"acknowledged" | "failed">();
  const live: LiveTurn = {
    conversation: input.conversation,
    interruptOutcome,
    interruptPending: false,
    prompt,
    turnId: input.turn.id,
  };
  input.liveTurns.set(input.activation.sessionId, live);
  const started = yield* Effect.result(
    input.activation.turns.onStarted({
      runtimeTurnId: requestId,
      turnId: input.turn.id,
    }),
  );
  if (started._tag === "Failure") {
    input.liveTurns.delete(input.activation.sessionId);
    return yield* Effect.fail(started.failure);
  }
  return live;
});

const persistInterruptedTurn = Effect.fn("PiRpcSession.persistInterruptedTurn")(
  function* (input: ExecuteTurnInput, live: LiveTurn) {
    const interrupted = yield* Deferred.await(live.interruptOutcome);
    if (interrupted === "acknowledged") {
      return yield* input.activation.turns.onInterrupted(input.turn.id);
    }
    return yield* input.activation.turns.onFailed({
      reason: "runtime_exited",
      state: "outcome-unknown",
      turnId: input.turn.id,
    });
  },
);

const matchingAssistantMessage = (
  messageEnd: PiRpcMessageEndObservation,
  settled: PiRpcSettlement,
): PiRpcAssistantMessage | undefined =>
  messageEnd.state === "message_end" &&
  settled.latestMessage !== undefined &&
  isDeepStrictEqual(messageEnd.message, settled.latestMessage)
    ? messageEnd.message
    : undefined;

type SettledTurnInput = {
  readonly execution: ExecuteTurnInput;
  readonly live: LiveTurn;
  readonly messageEnd: PiRpcMessageEndObservation;
  readonly settled: PiRpcSettlement;
};

const persistSettledTurn = Effect.fn("PiRpcSession.persistSettledTurn")(
  function* (input: SettledTurnInput) {
    if (input.live.interruptPending) {
      return yield* persistInterruptedTurn(input.execution, input.live);
    }
    const message = matchingAssistantMessage(input.messageEnd, input.settled);
    if (message === undefined) {
      return yield* input.execution.activation.turns.onFailed({
        reason: "protocol_invalid",
        state: "outcome-unknown",
        turnId: input.execution.turn.id,
      });
    }
    const projected = yield* Effect.result(boundedResponseText(message));
    if (projected._tag === "Failure") {
      return yield* persistFailure(
        input.execution.activation,
        input.execution.turn,
        projected.failure,
      );
    }
    return yield* input.execution.activation.turns.onCompleted({
      responseText: projected.success,
      turnId: input.execution.turn.id,
    });
  },
);

const executeTurn = Effect.fn("PiRpcSession.executeTurn")(function* (
  input: ExecuteTurnInput,
) {
  const live = yield* startLiveTurn(input);
  const outcome = yield* Effect.result(
    Effect.all([live.prompt.messageEnd, live.prompt.settled], {
      concurrency: 2,
    }),
  ).pipe(Effect.ensuring(clearLiveTurn(input, live)));
  if (outcome._tag === "Failure") {
    return yield* persistFailure(input.activation, input.turn, outcome.failure);
  }
  return yield* persistSettledTurn({
    execution: input,
    live,
    messageEnd: outcome.success[0],
    settled: outcome.success[1],
  });
});

type AvailableTurnsInput = {
  readonly activation: PiRpcSessionActivationInput;
  readonly authorizeTurn: Effect.Effect<void, NodeRuntimeError | PiRpcFailure>;
  readonly conversation: PiRpcConversation;
  readonly liveTurns: Map<string, LiveTurn>;
};

const runAvailableTurns: (
  input: AvailableTurnsInput,
) => Effect.Effect<void, NodeRuntimeError | PiRpcFailure> = Effect.fn(
  "PiRpcSession.runAvailableTurns",
)(function* (input) {
  yield* input.authorizeTurn;
  const turn = yield* input.activation.turns.claimNext();
  if (turn === undefined) return;
  const authorized = yield* Effect.result(input.authorizeTurn);
  if (authorized._tag === "Failure") {
    if (!(authorized.failure instanceof PiRpcFailure)) {
      return yield* Effect.fail(authorized.failure);
    }
    yield* persistFailure(input.activation, turn, authorized.failure);
    return yield* Effect.fail(authorized.failure);
  }
  yield* executeTurn({ ...input, turn });
  return yield* Effect.suspend(() => runAvailableTurns(input));
});

const runOpenedActivation = Effect.fn("PiRpcSession.runOpenedActivation")(
  function* (input: {
    readonly activation: PiRpcSessionActivationInput;
    readonly authorizeTurn: Effect.Effect<
      void,
      NodeRuntimeError | PiRpcFailure
    >;
    readonly conversation: PiRpcConversation;
    readonly liveTurns: Map<string, LiveTurn>;
    readonly wake: Queue.Queue<boolean>;
  }) {
    yield* Queue.offer(input.wake, true);
    yield* Effect.raceFirst(
      Effect.forever(
        Queue.take(input.wake).pipe(
          Effect.andThen(
            runAvailableTurns({
              activation: input.activation,
              authorizeTurn: input.authorizeTurn,
              conversation: input.conversation,
              liveTurns: input.liveTurns,
            }),
          ),
        ),
      ),
      input.conversation.failure,
    );
  },
);

const recordExpectedSessionFailure = Effect.fn(
  "PiRpcSession.recordExpectedFailure",
)(function* (input: {
  readonly activation: PiRpcSessionActivationInput;
  readonly failure: NodeRuntimeError | PiRpcFailure;
  readonly reason: "activation_failed" | "runtime_exited";
}) {
  yield* Effect.logWarning(
    "maia.node.pi_rpc_session_failed",
    new Map<string, unknown>([
      [
        "code",
        input.failure instanceof PiRpcFailure
          ? input.failure.reason
          : input.failure.code,
      ],
      ["sessionOutcome", input.reason],
    ]),
  );
  yield* input.activation.onFailed(input.reason);
});

const isExpectedActivationNodeFailure = (failure: NodeRuntimeError): boolean =>
  failure.code === "command_not_implemented" ||
  failure.code === "path_invalid" ||
  failure.code === "resource_not_found" ||
  failure.code === "saturated";

type ManagedActivationInput = {
  readonly activation: PiRpcSessionActivationInput;
  readonly active: Set<string>;
  readonly admission: SessionRuntimeAdmission;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly open: PiRpcSessionOpener;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
};

const handleOpenFailure = Effect.fn("PiRpcSession.handleOpenFailure")(
  function* (
    input: ManagedActivationInput,
    failure: NodeRuntimeError | PiRpcFailure,
  ) {
    if (
      failure instanceof NodeRuntimeError &&
      !isExpectedActivationNodeFailure(failure)
    ) {
      return yield* Effect.fail(failure);
    }
    return yield* recordExpectedSessionFailure({
      activation: input.activation,
      failure,
      reason: "activation_failed",
    });
  },
);

const runOpenedSession = Effect.fn("PiRpcSession.runOpenedSession")(function* (
  input: ManagedActivationInput,
  opened: PiRpcOpenedSession,
  wake: Queue.Queue<boolean>,
) {
  yield* input.activation.onStarted({
    executableVersion: opened.executableVersion,
    runtimeSessionId: opened.conversation.activation.sessionId,
    runtimeThreadId: opened.conversation.activation.sessionFile,
  });
  const runtime = yield* Effect.result(
    runOpenedActivation({
      activation: input.activation,
      authorizeTurn: opened.authorizeTurn,
      conversation: opened.conversation,
      liveTurns: input.liveTurns,
      wake,
    }),
  );
  if (runtime._tag === "Success") return;
  if (!(runtime.failure instanceof PiRpcFailure)) {
    return yield* Effect.fail(runtime.failure);
  }
  return yield* recordExpectedSessionFailure({
    activation: input.activation,
    failure: runtime.failure,
    reason: "runtime_exited",
  });
});

const runManagedActivation = Effect.fn("PiRpcSession.runManagedActivation")(
  function* (input: ManagedActivationInput) {
    const wake = yield* Queue.dropping<boolean>(1);
    input.wakeups.set(input.activation.sessionId, wake);
    const opened = yield* Effect.result(input.open(input.activation));
    if (opened._tag === "Failure") {
      return yield* handleOpenFailure(input, opened.failure);
    }
    return yield* runOpenedSession(input, opened.success, wake);
  },
);

const cleanupManagedActivation = Effect.fn(
  "PiRpcSession.cleanupManagedActivation",
)(function* (input: ManagedActivationInput) {
  const wake = input.wakeups.get(input.activation.sessionId);
  input.wakeups.delete(input.activation.sessionId);
  input.liveTurns.delete(input.activation.sessionId);
  input.active.delete(input.activation.sessionId);
  yield* input.admission.release(input.activation.sessionId);
  if (wake !== undefined) yield* Queue.shutdown(wake);
});

const managedActivation = (input: ManagedActivationInput) =>
  Effect.scoped(runManagedActivation(input)).pipe(
    Effect.ensuring(cleanupManagedActivation(input)),
  );

export type PiRpcSessionSupervisionFailureHandler = (
  failure: NodeRuntimeError,
) => Effect.Effect<void>;

const escalateSupervisionFailure: PiRpcSessionSupervisionFailureHandler = (
  failure,
) =>
  Effect.logFatal(
    "maia.node.pi_rpc_session_supervision_failed",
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

const interruptFailure = () =>
  makeNodeRuntimeError("outcome_unknown", "The Pi RPC turn interrupt failed.");

const awaitInterruptOutcome = Effect.fn("PiRpcSession.awaitInterrupt")(
  function* (live: LiveTurn) {
    const outcome = yield* Deferred.await(live.interruptOutcome);
    if (outcome === "acknowledged") {
      return { acknowledged: true as const };
    }
    return yield* Effect.fail(interruptFailure());
  },
);

const failInterrupt = (live: LiveTurn) =>
  Deferred.succeed(live.interruptOutcome, "failed").pipe(
    Effect.andThen(Effect.fail(interruptFailure())),
  );

const acknowledgeInterrupt = (live: LiveTurn) =>
  Deferred.succeed(live.interruptOutcome, "acknowledged").pipe(
    Effect.as({ acknowledged: true as const }),
  );

const requestInterrupt = (
  input: PiRpcRunningTurnInterruptInput,
  live: LiveTurn,
) =>
  Effect.uninterruptibleMask((restore) =>
    restore(
      live.conversation.abort({
        requestId: abortRequestId(input.runtimeTurnId),
      }),
    ).pipe(
      Effect.matchEffect({
        onFailure: () => failInterrupt(live),
        onSuccess: () => acknowledgeInterrupt(live),
      }),
      Effect.onInterrupt(() =>
        Deferred.succeed(live.interruptOutcome, "failed"),
      ),
    ),
  );

const makeInterruptRunningTurn = (liveTurns: Map<string, LiveTurn>) =>
  Effect.fn("PiRpcSession.interrupt")(function* (
    input: PiRpcRunningTurnInterruptInput,
  ) {
    const live = liveTurns.get(input.sessionId);
    if (live?.prompt.requestId !== input.runtimeTurnId) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "resource_not_found",
          "The live Pi RPC turn is not available.",
        ),
      );
    }
    if (live.interruptPending) return yield* awaitInterruptOutcome(live);
    live.interruptPending = true;
    return yield* requestInterrupt(input, live);
  });

type SchedulerState = {
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly open: PiRpcSessionOpener;
  readonly sharedAdmission: SessionRuntimeAdmission;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
};

const scheduleActivation = (
  state: SchedulerState,
  activation: PiRpcSessionActivationInput,
) =>
  state.admission.withPermit(
    Effect.gen(function* () {
      if (state.active.has(activation.sessionId)) return;
      if (!(yield* state.sharedAdmission.admit(activation.sessionId))) return;
      state.active.add(activation.sessionId);
      yield* FiberSet.run(
        state.fibers,
        managedActivation({
          activation,
          active: state.active,
          admission: state.sharedAdmission,
          liveTurns: state.liveTurns,
          open: state.open,
          wakeups: state.wakeups,
        }),
      );
    }),
  );

const wakeSession = Effect.fn("PiRpcSession.wake")(function* (
  wakeups: Map<string, Queue.Queue<boolean>>,
  sessionId: string,
) {
  const wake = wakeups.get(sessionId);
  if (wake !== undefined) yield* Queue.offer(wake, true);
});

const superviseSessionFibers = (
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>,
  handler: PiRpcSessionSupervisionFailureHandler,
) => FiberSet.join(fibers).pipe(Effect.catch(handler), Effect.forkScoped);

export const makePiRpcSessionScheduler = Effect.fn(
  "PiRpcSession.makeScheduler",
)(function* (options: {
  readonly admission?: SessionRuntimeAdmission;
  readonly handleSupervisionFailure?: PiRpcSessionSupervisionFailureHandler;
  readonly open: PiRpcSessionOpener;
}): Effect.fn.Return<PiRpcSessionScheduler, never, Scope.Scope> {
  const fibers = yield* FiberSet.make<unknown, NodeRuntimeError>();
  yield* superviseSessionFibers(
    fibers,
    options.handleSupervisionFailure ?? escalateSupervisionFailure,
  );
  const admission = yield* Semaphore.make(1);
  const sharedAdmission =
    options.admission ?? (yield* makeSessionRuntimeAdmission());
  const state: SchedulerState = {
    active: new Set<string>(),
    admission,
    fibers,
    liveTurns: new Map<string, LiveTurn>(),
    open: options.open,
    sharedAdmission,
    wakeups: new Map<string, Queue.Queue<boolean>>(),
  };
  return {
    interruptRunningTurn: makeInterruptRunningTurn(state.liveTurns),
    schedule: (activation) => scheduleActivation(state, activation),
    wake: (sessionId) => wakeSession(state.wakeups, sessionId),
  };
});
