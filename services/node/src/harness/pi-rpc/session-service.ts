import { createHash } from "node:crypto";

import type { Turn } from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  FiberSet,
  Queue,
  type Scope,
  Semaphore,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../../session/runtime/admission.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../pi-managed/service.js";

import type { PiRpcFailure } from "./contract.js";
import type {
  PiRpcConversation,
  PiRpcPromptRun,
  PiRpcSettlement,
} from "./conversation.js";

const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex").slice(0, 48);
const promptRequestId = (turnId: string): string =>
  `pi.rpc.turn.${hash(turnId)}`;

export type PiRpcSessionOpener = (input: {
  readonly activation: PiManagedSessionActivationInput;
}) => Effect.Effect<PiRpcConversation, PiRpcFailure, Scope.Scope>;

export type PiRpcRuntimeApplication = {
  readonly executableVersion: string;
  readonly openConversation: PiRpcSessionOpener;
};

type LiveTurn = {
  readonly activation: PiManagedSessionActivationInput;
  readonly interruptOutcome: Deferred.Deferred<
    "acknowledged",
    NodeRuntimeError
  >;
  readonly prompt: PiRpcPromptRun;
  readonly runtimeTurnId: string;
  settled: boolean;
  readonly turn: Turn;
};

type TurnContext = {
  readonly activation: PiManagedSessionActivationInput;
  readonly conversation: PiRpcConversation;
  readonly state: SchedulerState;
};

type SchedulerState = {
  readonly active: Set<string>;
  readonly admission: Semaphore.Semaphore;
  readonly application: PiRpcRuntimeApplication;
  readonly fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>;
  readonly liveTurns: Map<string, LiveTurn>;
  readonly sharedAdmission: SessionRuntimeAdmission;
  readonly wakeups: Map<string, Queue.Queue<boolean>>;
};

const unavailableTurn = () =>
  makeNodeRuntimeError(
    "resource_not_found",
    "The live Pi RPC turn is not available.",
  );
const interruptFailure = () =>
  makeNodeRuntimeError(
    "outcome_unknown",
    "The Pi RPC turn interrupt outcome is unknown.",
  );

const toNodeError = (failure: PiRpcFailure): NodeRuntimeError => {
  if (failure.reason === "saturated") {
    return makeNodeRuntimeError("saturated", failure.message, true);
  }
  if (failure.reason === "output_limit_exceeded") {
    return makeNodeRuntimeError("frame_too_large", failure.message);
  }
  if (
    failure.reason === "protocol_invalid" ||
    failure.reason === "invalid_request" ||
    failure.reason === "command_rejected"
  ) {
    return makeNodeRuntimeError("frame_invalid", failure.message);
  }
  if (
    failure.reason === "prompt_acceptance_unknown" ||
    failure.reason === "request_outcome_unknown"
  ) {
    return makeNodeRuntimeError("deadline_exceeded", failure.message);
  }
  if (failure.reason === "cleanup_unknown") {
    return makeNodeRuntimeError("outcome_unknown", failure.message);
  }
  return makeNodeRuntimeError("transport_failed", failure.message);
};

const turnFailureReason = (
  error: NodeRuntimeError,
):
  | "output_limit_exceeded"
  | "protocol_invalid"
  | "runtime_exited"
  | "turn_deadline_exceeded"
  | "turn_rejected" => {
  if (error.code === "frame_too_large") return "output_limit_exceeded";
  if (error.code === "frame_invalid") return "protocol_invalid";
  if (error.code === "deadline_exceeded") return "turn_deadline_exceeded";
  if (error.code === "command_not_implemented") return "turn_rejected";
  return "runtime_exited";
};

const textFromContentPart = (part: unknown): string => {
  if (typeof part === "string") return part;
  if (
    part !== undefined &&
    part !== null &&
    typeof part === "object" &&
    "text" in part &&
    typeof part.text === "string"
  ) {
    return part.text;
  }
  return "";
};

const assistantResponseText = (settlement: PiRpcSettlement): string => {
  const content = settlement.latestMessage?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(textFromContentPart).join("");
};

const superviseScheduler = (
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>,
) =>
  FiberSet.join(fibers).pipe(
    Effect.catch((error) =>
      Effect.logFatal(
        "maia.node.pi_rpc_session_supervision_failed",
        new Map<string, unknown>([["code", error.code]]),
      ),
    ),
    Effect.forkScoped,
  );

const makeSchedulerState = Effect.fn("PiRpc.makeSchedulerState")(function* (
  application: PiRpcRuntimeApplication,
  fibers: FiberSet.FiberSet<unknown, NodeRuntimeError>,
  sharedAdmission: SessionRuntimeAdmission,
): Effect.fn.Return<SchedulerState> {
  return {
    active: new Set<string>(),
    admission: yield* Semaphore.make(1),
    application,
    fibers,
    liveTurns: new Map(),
    sharedAdmission,
    wakeups: new Map(),
  };
});

const failTurn = (
  activation: PiManagedSessionActivationInput,
  turn: Turn,
  error: NodeRuntimeError,
) =>
  activation.turns.onFailed({
    reason: turnFailureReason(error),
    state: "outcome-unknown",
    turnId: turn.id,
  });

const registerLiveTurn = Effect.fn("PiRpc.registerLiveTurn")(function* (
  context: TurnContext,
  turn: Turn,
  prompt: PiRpcPromptRun,
) {
  const live: LiveTurn = {
    activation: context.activation,
    interruptOutcome: yield* Deferred.make<"acknowledged", NodeRuntimeError>(),
    prompt,
    runtimeTurnId: prompt.requestId,
    settled: false,
    turn,
  };
  context.state.liveTurns.set(context.activation.sessionId, live);
  yield* context.activation.turns.onStarted({
    runtimeTurnId: prompt.requestId,
    turnId: turn.id,
  });
  return live;
});

const persistSettlement = (
  context: TurnContext,
  live: LiveTurn,
  settlement: PiRpcSettlement,
) => {
  const responseText = assistantResponseText(settlement);
  if (responseText.length === 0) {
    return failTurn(
      context.activation,
      live.turn,
      makeNodeRuntimeError(
        "frame_invalid",
        "The Pi RPC prompt settled without assistant text.",
      ),
    );
  }
  return context.activation.turns.onCompleted({
    responseText,
    turnId: live.turn.id,
  });
};

const executeTurn = Effect.fn("PiRpc.executeTurn")(function* (
  context: TurnContext,
  turn: Turn,
) {
  const opened = yield* Effect.result(
    context.conversation.prompt({
      message: turn.input.text,
      requestId: promptRequestId(turn.id),
    }),
  );
  if (opened._tag === "Failure") {
    yield* failTurn(context.activation, turn, toNodeError(opened.failure));
    return;
  }
  const live = yield* registerLiveTurn(context, turn, opened.success);
  const settled = yield* Effect.result(live.prompt.settled);
  if (live.settled) return;
  live.settled = true;
  context.state.liveTurns.delete(context.activation.sessionId);
  if (settled._tag === "Failure") {
    yield* failTurn(context.activation, turn, toNodeError(settled.failure));
    return;
  }
  yield* persistSettlement(context, live, settled.success);
});

const drainNextTurn = Effect.fn("PiRpc.drainNextTurn")(function* (
  context: TurnContext,
): Effect.fn.Return<void, NodeRuntimeError> {
  yield* context.activation.turns.beforeDispatch();
  const turn = yield* context.activation.turns.claimNext();
  if (turn === undefined) return;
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
  Effect.forever(
    Queue.take(wake).pipe(Effect.andThen(() => drainNextTurn(context))),
  );

const runActivation = Effect.fn("PiRpc.runActivation")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
  wake: Queue.Queue<boolean>,
) {
  const conversation = yield* state.application
    .openConversation({ activation })
    .pipe(Effect.mapError(toNodeError));
  yield* activation.onStarted({
    executableVersion: state.application.executableVersion,
    runtimeSessionId: conversation.activation.sessionId,
    runtimeThreadId: conversation.activation.sessionFile,
  });
  yield* Queue.offer(wake, true);
  yield* Effect.raceFirst(
    conversation.failure.pipe(Effect.mapError(toNodeError)),
    runTurnWorker({ activation, conversation, state }, wake),
  );
});

const runScheduledActivation = Effect.fn("PiRpc.runScheduledActivation")(
  function* (
    state: SchedulerState,
    activation: PiManagedSessionActivationInput,
    wake: Queue.Queue<boolean>,
  ) {
    const started = { value: false };
    const tracked: PiManagedSessionActivationInput = {
      ...activation,
      onStarted: (binding) =>
        activation.onStarted(binding).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              started.value = true;
            }),
          ),
        ),
    };
    const outcome = yield* Effect.result(runActivation(state, tracked, wake));
    if (outcome._tag === "Failure") {
      const live = state.liveTurns.get(activation.sessionId);
      if (live !== undefined && !live.settled) {
        live.settled = true;
        yield* failTurn(activation, live.turn, outcome.failure);
        yield* Deferred.fail(live.interruptOutcome, interruptFailure());
      }
      yield* activation.onFailed(
        started.value ? "runtime_exited" : "activation_failed",
      );
    }
  },
);

const cleanupActivation = Effect.fn("PiRpc.cleanupActivation")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) {
  const wake = state.wakeups.get(activation.sessionId);
  state.wakeups.delete(activation.sessionId);
  state.liveTurns.delete(activation.sessionId);
  state.active.delete(activation.sessionId);
  yield* state.sharedAdmission.release(activation.sessionId);
  if (wake !== undefined) yield* Queue.shutdown(wake);
});

const startActivation = Effect.fn("PiRpc.startActivation")(function* (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) {
  const wake = yield* Queue.dropping<boolean>(1);
  state.wakeups.set(activation.sessionId, wake);
  yield* runScheduledActivation(state, activation, wake);
});

const scheduledActivation = (
  state: SchedulerState,
  activation: PiManagedSessionActivationInput,
) =>
  Effect.scoped(startActivation(state, activation)).pipe(
    Effect.ensuring(cleanupActivation(state, activation)),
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
      yield* FiberSet.run(state.fibers, scheduledActivation(state, activation));
    }),
  );

const wake = Effect.fn("PiRpc.wake")(function* (
  wakeups: Map<string, Queue.Queue<boolean>>,
  sessionId: string,
) {
  const queue = wakeups.get(sessionId);
  if (queue !== undefined) yield* Queue.offer(queue, true);
});

const interrupt = Effect.fn("PiRpc.interrupt")(function* (
  liveTurns: Map<string, LiveTurn>,
  input: { readonly runtimeTurnId: string; readonly sessionId: string },
) {
  const live = liveTurns.get(input.sessionId);
  if (live?.runtimeTurnId !== input.runtimeTurnId) {
    return yield* Effect.fail(unavailableTurn());
  }
  const aborted = yield* Effect.result(
    live.activation.turns.onInterrupted(live.turn.id).pipe(
      Effect.andThen(
        live.prompt.settled.pipe(
          Effect.catch(() => Effect.void),
          Effect.asVoid,
        ),
      ),
    ),
  );
  if (aborted._tag === "Failure") {
    yield* Deferred.fail(live.interruptOutcome, aborted.failure);
    return yield* Effect.fail(interruptFailure());
  }
  live.settled = true;
  liveTurns.delete(input.sessionId);
  yield* Deferred.succeed(live.interruptOutcome, "acknowledged");
  return { acknowledged: true as const };
});

export const makePiRpcRuntimeService = Effect.fn("PiRpc.makeRuntimeService")(
  function* (
    application: PiRpcRuntimeApplication,
    options: { readonly admission?: SessionRuntimeAdmission } = {},
  ): Effect.fn.Return<PiManagedRuntimeService, never, Scope.Scope> {
    const fibers = yield* FiberSet.make<unknown, NodeRuntimeError>();
    yield* superviseScheduler(fibers);
    const sharedAdmission =
      options.admission ?? (yield* makeSessionRuntimeAdmission());
    const state = yield* makeSchedulerState(
      application,
      fibers,
      sharedAdmission,
    );
    return {
      activateSession: (activation) => schedule(state, activation),
      interruptRunningTurn: (input) => interrupt(state.liveTurns, input),
      wakeSession: (sessionId) => wake(state.wakeups, sessionId),
    };
  },
);
