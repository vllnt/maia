import { type FailureDetail, parseSessionCommandLine } from "@maiaos/protocol";
import { Clock, Deferred, Duration, Effect, Exit, Ref } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  ConversationPromptRun,
  ConversationSettlement,
} from "../../conversation/index.js";

import {
  enrichUsageLimit,
  type PromptContext,
  steerRequest,
} from "./prompt-context.js";
import {
  isCompaction,
  type PromptInput,
  startRequest,
  startTurn,
} from "./turn-start.js";
import {
  codexTurnFailure,
  FORCED_STOP,
  retryDeadline,
  STOP_WINDOW,
  type TurnDeferreds,
  type TurnState,
} from "./turn-state.js";

/** The conversation keeps the last 16 ended turn IDs to drop their late records. */
const ENDED_TURNS_KEPT = 16;

const rememberEnded = (context: PromptContext, turnId: string | undefined) => {
  if (turnId === undefined) return;
  context.endedTurns.add(turnId);
  context.commands.turnEnded(turnId);
  const [oldest] = context.endedTurns;
  if (context.endedTurns.size > ENDED_TURNS_KEPT && oldest !== undefined) {
    context.endedTurns.delete(oldest);
    context.stoppedTurns.delete(oldest);
  }
};

/** A turn's end denies the requests it left open. */
const endTurn = (
  context: PromptContext,
  turn: { readonly route: { release: () => void }; readonly state: TurnState },
) =>
  Effect.sync(() => {
    turn.route.release();
    rememberEnded(context, turn.state.turnId);
  }).pipe(
    Effect.andThen(context.requests.clear),
    Effect.andThen(
      Effect.sync(() => {
        context.files.clear();
      }),
    ),
  );

/**
 * The rest of the one stop window: a person's interrupt while Maia already
 * waits on Codex's stop never starts a second, full window.
 */
const stopWindowLeft = (state: TurnState) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    state.stopUntil ??= now + Duration.toMillis(STOP_WINDOW);
    return Duration.millis(Math.max(0, state.stopUntil - now));
  });

/**
 * A turn the stop window ran out on. When a person asked to stop it, the
 * conversation ends too, so its worker ends and the Session recovers for its
 * next turn.
 */
const stopExpired = (
  context: PromptContext,
  state: TurnState,
  error: NodeRuntimeError,
) =>
  Effect.suspend(() =>
    Deferred.isDoneUnsafe(state.stopped)
      ? Effect.sync(() => {
          state.forcedStop ??= error;
          context.channel.end(error);
        }).pipe(Effect.andThen(context.stopWorker), Effect.uninterruptible)
      : Effect.void,
  ).pipe(Effect.andThen(Effect.fail(error)));

/** Codex's own end of the turn within the rest of the stop window, if it comes. */
const settledInWindow = (turn: ReturnType<typeof startTurn>) =>
  stopWindowLeft(turn.state).pipe(
    Effect.flatMap((left) =>
      Deferred.await(turn.deferreds.settled).pipe(
        Effect.timeoutOption(left),
        // A worker that exits because Maia stopped it ends the turn with
        // Maia's stop, not a transport failure, whichever wait sees it first.
        Effect.mapError((error) => turn.state.forcedStop ?? error),
      ),
    ),
  );

/**
 * After Maia failed a turn Codex still runs, Codex has the stop window to
 * confirm it stopped: then the failure is definite, or a turn Codex finished
 * after all completed. Without that, its outcome stays unknown.
 */
const stopDeclared = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  failure: FailureDetail,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> =>
  settledInWindow(turn).pipe(
    Effect.result,
    Effect.flatMap((ended) => {
      if (ended._tag === "Success" && ended.success._tag === "Some")
        return Effect.succeed(ended.success.value);
      // Codex's own end of the turn confirms the stop; a channel or process
      // failure keeps its own, unknown, outcome.
      if (ended._tag === "Failure")
        return Effect.fail(
          turn.state.ended ? codexTurnFailure(failure) : ended.failure,
        );
      return stopExpired(
        context,
        turn.state,
        new NodeRuntimeError({
          code: "deadline_exceeded",
          failure,
          message: `${failure.message} Codex did not confirm it stopped the turn.`,
          retryable: false,
        }),
      );
    }),
  );

/** A person's stop: Codex's own end of the turn within the stop window, or none. */
const stopAsked = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
): Effect.Effect<ConversationSettlement, NodeRuntimeError> =>
  settledInWindow(turn).pipe(
    Effect.flatMap((ended) =>
      ended._tag === "Some"
        ? Effect.succeed(ended.value)
        : stopExpired(
            context,
            turn.state,
            makeNodeRuntimeError("deadline_exceeded", FORCED_STOP),
          ),
    ),
  );

/**
 * What comes first: Codex's own settlement, Maia's failure once Codex keeps
 * retrying without progress or retries a refused credential, or a person's
 * stop.
 */
const firstEnd = (turn: ReturnType<typeof startTurn>) =>
  Effect.raceFirst(
    Effect.map(
      Deferred.await(turn.deferreds.settled).pipe(Effect.exit),
      (exit) => ({ exit, kind: "settled" }) as const,
    ),
    Effect.raceFirst(
      Effect.map(
        Deferred.await(turn.state.declared).pipe(
          Effect.raceFirst(retryDeadline(turn.state)),
        ),
        (failure) => ({ failure, kind: "declared" }) as const,
      ),
      Effect.as(Deferred.await(turn.state.stopped), {
        kind: "stopped",
      } as const),
    ),
  );

/** The turn's end, once Codex confirms it or the stop window runs out. */
const turnSettled = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  interrupt: Effect.Effect<void>,
) =>
  firstEnd(turn).pipe(
    Effect.flatMap((ended) => {
      if (ended.kind === "settled") return ended.exit;
      if (ended.kind === "stopped") return stopAsked(context, turn);
      return interrupt.pipe(
        Effect.andThen(stopDeclared(context, turn, ended.failure)),
      );
    }),
    Effect.ensuring(endTurn(context, turn)),
    Effect.catch((error) => enrichUsageLimit(context, error)),
  );

/**
 * Hands a message to the running turn with `turn/steer` and waits for Codex's
 * answer. Codex keeps the turn's in-flight work and ends it once, so Maia
 * sends no interrupt and starts no turn. A rejection fails the steer with
 * nothing recorded; a turn that ends before Codex answers leaves the outcome
 * unknown, since Codex may have taken the input first.
 */
type SteerAnswer = Deferred.Deferred<void, NodeRuntimeError>;

/**
 * Codex's answer to one steer, or an unknown outcome once the turn ends
 * first; an answer that came with the turn's end wins.
 */
const awaitSteerAnswer = (
  answer: SteerAnswer,
  settled: TurnDeferreds["settled"],
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.raceFirst(
    Deferred.await(answer),
    Deferred.await(settled).pipe(
      Effect.exit,
      Effect.andThen(
        Effect.suspend(() =>
          Deferred.isDoneUnsafe(answer)
            ? Deferred.await(answer)
            : Effect.fail(
                makeNodeRuntimeError(
                  "outcome_unknown",
                  "The Codex turn ended before it answered the steer.",
                ),
              ),
        ),
      ),
    ),
  );

const steerTurn = (
  context: PromptContext,
  turn: ReturnType<typeof startTurn>,
  turnId: string,
) =>
  Effect.fn("CodexSession.steer")(function* (
    message: string,
  ): Effect.fn.Return<void, NodeRuntimeError> {
    const { settled, steers } = turn.deferreds;
    if (Deferred.isDoneUnsafe(settled))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The Codex turn already ended: send a turn to the Session instead of steering.",
        ),
      );
    const id = context.channel.nextId();
    turn.state.replayable = false;
    const answer: SteerAnswer = Deferred.makeUnsafe();
    steers.set(id, answer);
    context.channel.send(steerRequest(context, { id, message, turnId }));
    return yield* awaitSteerAnswer(answer, settled).pipe(
      Effect.ensuring(Effect.sync(() => steers.delete(id))),
    );
  });

/** Codex compacts the whole thread; it takes no instructions as Claude Code's `/compact` does. */
const instructedCompaction = (message: string) =>
  isCompaction(message) &&
  parseSessionCommandLine(message)?.arguments !== undefined;

/** Asks Codex to stop its turn `turnId`, whose settlement then reads as stopped. */
const interruptTurn = (context: PromptContext, turnId: string) =>
  Effect.sync(() => {
    context.stoppedTurns.add(turnId);
    context.channel.send({
      id: context.channel.nextId(),
      method: "turn/interrupt",
      params: { threadId: context.threadId, turnId },
    });
  });

export const prompt = Effect.fn("CodexSession.prompt")(function* (
  context: PromptContext,
  input: PromptInput,
): Effect.fn.Return<ConversationPromptRun, NodeRuntimeError> {
  if (instructedCompaction(input.message))
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "Codex compacts the whole thread and takes no instructions after /compact; send /compact alone.",
      ),
    );
  const request = yield* startRequest(context, input);
  const turn = startTurn(context, input, request.rpc);
  const turnId = yield* Deferred.await(turn.deferreds.accepted).pipe(
    Effect.onError(() => endTurn(context, turn)),
  );
  if (request.effort !== undefined)
    yield* Ref.set(context.appliedEffort, request.effort);
  const interrupt = interruptTurn(context, turnId);
  return {
    interrupt: Deferred.done(turn.state.stopped, Exit.void).pipe(
      Effect.andThen(interrupt),
    ),
    nativeTurnId: turnId,
    requestId: input.requestId,
    settled: turnSettled(context, turn, interrupt),
    steer: steerTurn(context, turn, turnId),
  };
});
