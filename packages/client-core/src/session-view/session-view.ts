import type {
  Session,
  TurnInterruptParameters,
  TurnSendParameters,
} from "@maiaos/sdk";
import {
  Effect,
  Fiber,
  Option,
  Ref,
  Result,
  Semaphore,
  type Stream,
  SubscriptionRef,
} from "effect";

import {
  type CockpitClient,
  type CockpitError,
  type CockpitErrorReason,
  mutate,
  read,
} from "../cockpit/index.js";
import { nextCompactId } from "../id-generator/index.js";

import type { TimelineSource, TimelineTurn } from "./timeline.js";

/** What the last composer action left behind, for an honest status line. */
export type SessionViewNotice =
  | { readonly action: "interrupt" | "send"; readonly kind: "accepted" }
  | {
      readonly action: "interrupt" | "send" | "wait";
      readonly code?: string;
      readonly kind: "failed";
      readonly reason: CockpitErrorReason;
    }
  | { readonly kind: "settled" }
  | { readonly kind: "still-running" };

/**
 * The focused Session. The draft lives in this view's memory and is
 * never written to disk, the Node or another Session. A send whose outcome
 * is unknown keeps its exact request, so a retry repeats that command.
 */
export type SessionViewState = {
  readonly busy?: "interrupt" | "load" | "send";
  readonly draft: string;
  readonly error?: CockpitErrorReason;
  readonly notice?: SessionViewNotice;
  /** An interrupt prepared for confirmation, bound to one turn revision. */
  readonly pendingInterrupt?: TurnInterruptParameters;
  readonly session?: Session;
  readonly source: TimelineSource["kind"];
  readonly turns: readonly TimelineTurn[];
  readonly uncertainSend?: TurnSendParameters;
  /** Whether a wait is long-polling the open turns. */
  readonly waiting?: boolean;
};

export type SessionView = {
  readonly cancelInterrupt: Effect.Effect<void>;
  readonly changes: Stream.Stream<SessionViewState>;
  readonly current: Effect.Effect<SessionViewState>;
  /** Runs the prepared interrupt, the exact request a person confirmed. */
  readonly interrupt: Effect.Effect<void>;
  /** Prepares the interrupt of the newest open turn, if there is one. */
  readonly prepareInterrupt: Effect.Effect<void>;
  readonly refresh: Effect.Effect<void>;
  readonly send: Effect.Effect<void>;
  readonly setDraft: (text: string) => Effect.Effect<void>;
  /** Long-polls the open turns; `rounds` bounds the total wait. */
  readonly wait: (rounds?: number) => Effect.Effect<void>;
};

const OPEN_STATES = new Set(["dispatching", "queued", "running"]);
/** One `turn.wait` holds at most 4 s and 16 turns (protocol policy). */
const WAIT_MILLISECONDS = 4000;
const WAIT_TURNS = 16;

type Ref = SubscriptionRef.SubscriptionRef<SessionViewState>;
type Context = {
  readonly client: CockpitClient;
  readonly gate: Semaphore.Semaphore;
  readonly ref: Ref;
  readonly sessionId: string;
  readonly timeline: TimelineSource;
  readonly waiting: Ref.Ref<Option.Option<Fiber.Fiber<void>>>;
};

const failed = (
  action: "interrupt" | "send" | "wait",
  error: CockpitError,
): SessionViewNotice => ({
  action,
  ...(error.code === undefined ? {} : { code: error.code }),
  kind: "failed",
  reason: error.reason,
});

const openTurns = (state: SessionViewState) =>
  state.turns.filter((turn) => OPEN_STATES.has(turn.state));

const refresh = (context: Context) =>
  Effect.gen(function* () {
    const shown = yield* read("session.show", (options) =>
      context.client.showSession({ sessionId: context.sessionId }, options),
    );
    const turns = yield* context.timeline.load(context.sessionId);
    yield* SubscriptionRef.update(
      context.ref,
      ({ error: _error, ...state }) => ({
        ...state,
        session: shown.session,
        turns,
      }),
    );
  }).pipe(
    Effect.catch((error) =>
      SubscriptionRef.update(context.ref, (state) => ({
        ...state,
        error: error.reason,
      })),
    ),
  );

/** Runs one action at a time and clears `busy` whatever happens. */
const exclusive = (
  context: Context,
  busy: NonNullable<SessionViewState["busy"]>,
  effect: Effect.Effect<void>,
) =>
  context.gate.withPermits(1)(
    SubscriptionRef.update(context.ref, (state) => ({ ...state, busy })).pipe(
      Effect.andThen(effect),
      Effect.ensuring(
        SubscriptionRef.update(
          context.ref,
          ({ busy: _busy, ...state }) => state,
        ),
      ),
    ),
  );

const sendRequest = (state: SessionViewState, sessionId: string) =>
  Effect.gen(function* () {
    if (state.uncertainSend !== undefined) return state.uncertainSend;
    const text = state.draft.trim();
    if (text === "" || state.session === undefined) return;
    return {
      commandId: yield* nextCompactId("command"),
      expectedRevision: state.session.revision,
      input: { text, type: "text" as const },
      sessionId,
    };
  });

type SendOutcome = Awaited<ReturnType<CockpitClient["sendTurn"]>>;

const afterSend =
  (
    request: TurnSendParameters,
    outcome: Result.Result<SendOutcome, CockpitError>,
  ) =>
  ({
    uncertainSend: _uncertain,
    ...state
  }: SessionViewState): SessionViewState =>
    Result.isSuccess(outcome)
      ? {
          ...state,
          draft: state.draft.trim() === request.input.text ? "" : state.draft,
          notice: { action: "send", kind: "accepted" },
        }
      : {
          ...state,
          notice: failed("send", outcome.failure),
          ...(outcome.failure.reason === "outcome_unknown"
            ? { uncertainSend: request }
            : {}),
        };

const send = (context: Context) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(context.ref);
    const request = yield* sendRequest(state, context.sessionId);
    if (request === undefined) return;
    const outcome = yield* Effect.result(
      mutate("turn.send", (options) =>
        context.client.sendTurn(request, options),
      ),
    );
    yield* SubscriptionRef.update(context.ref, afterSend(request, outcome));
    if (Result.isSuccess(outcome)) yield* refresh(context);
  });

/**
 * Prepares an interrupt of the newest open turn at its revision. A pending
 * request survives an unknown outcome, so the retry repeats its command.
 */
const prepareInterrupt = (context: Context) =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.get(context.ref);
    if (state.pendingInterrupt !== undefined) return;
    const running = openTurns(state).at(-1);
    if (running === undefined) return;
    const request = {
      commandId: yield* nextCompactId("command"),
      expectedRevision: running.revision,
      turnId: running.turnId,
    };
    yield* SubscriptionRef.update(context.ref, (current) => ({
      ...current,
      pendingInterrupt: request,
    }));
  });

const interrupt = (context: Context) =>
  Effect.gen(function* () {
    const request = (yield* SubscriptionRef.get(context.ref)).pendingInterrupt;
    if (request === undefined) return;
    yield* stopWaiting(context);
    const outcome = yield* Effect.result(
      mutate("turn.interrupt", (options) =>
        context.client.interruptTurn(request, options),
      ),
    );
    const unknown =
      Result.isFailure(outcome) && outcome.failure.reason === "outcome_unknown";
    yield* SubscriptionRef.update(
      context.ref,
      ({ pendingInterrupt: _pending, ...state }) => ({
        ...state,
        notice: Result.isSuccess(outcome)
          ? ({ action: "interrupt", kind: "accepted" } as const)
          : failed("interrupt", outcome.failure),
        ...(unknown ? { pendingInterrupt: request } : {}),
      }),
    );
    yield* refresh(context);
  });

/** Drops a prepared interrupt unless its outcome is unknown. */
const cancelInterrupt = (context: Context) =>
  SubscriptionRef.update(context.ref, (state) => {
    const { pendingInterrupt: _pending, ...rest } = state;
    return state.notice?.kind === "failed" &&
      state.notice.action === "interrupt" &&
      state.notice.reason === "outcome_unknown"
      ? state
      : rest;
  });

const waitOnce = (context: Context, turnIds: readonly string[]) =>
  read("turn.wait", (options) =>
    context.client.waitTurns(
      {
        mode: "any",
        turnIds: [...turnIds],
        waitMilliseconds: WAIT_MILLISECONDS,
      },
      options,
    ),
  );

const waitRounds = (context: Context, rounds: number) =>
  Effect.gen(function* () {
    const turnIds = openTurns(yield* SubscriptionRef.get(context.ref))
      .slice(-WAIT_TURNS)
      .map((turn) => turn.turnId);
    if (turnIds.length === 0) return;
    const result = yield* waitOnce(context, turnIds).pipe(
      Effect.repeat({
        times: Math.max(0, rounds - 1),
        until: (answer) => answer.satisfied,
      }),
      Effect.result,
    );
    const notice: SessionViewNotice =
      result._tag === "Failure"
        ? failed("wait", result.failure)
        : { kind: result.success.satisfied ? "settled" : "still-running" };
    yield* SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      notice,
    }));
    yield* refresh(context);
  });

/** Interrupts a running wait; send and interrupt never queue behind it. */
const stopWaiting = (context: Context) =>
  Ref.getAndSet(context.waiting, Option.none()).pipe(
    Effect.flatMap((fiber) =>
      Option.isSome(fiber) ? Fiber.interrupt(fiber.value) : Effect.void,
    ),
  );

/** Long-polls in its own fiber, outside the one-action-at-a-time gate. */
const wait = (context: Context, rounds: number) =>
  Effect.gen(function* () {
    yield* stopWaiting(context);
    yield* SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      waiting: true,
    }));
    const fiber = yield* Effect.forkDetach(
      waitRounds(context, rounds).pipe(
        Effect.ensuring(
          SubscriptionRef.update(
            context.ref,
            ({ waiting: _waiting, ...state }) => state,
          ),
        ),
      ),
    );
    yield* Ref.set(context.waiting, Option.some(fiber));
  });

const viewOf = (context: Context): SessionView => ({
  cancelInterrupt: cancelInterrupt(context),
  changes: SubscriptionRef.changes(context.ref),
  current: SubscriptionRef.get(context.ref),
  interrupt: exclusive(context, "interrupt", interrupt(context)),
  prepareInterrupt: prepareInterrupt(context),
  refresh: exclusive(context, "load", refresh(context)),
  send: stopWaiting(context).pipe(
    Effect.andThen(exclusive(context, "send", send(context))),
  ),
  setDraft: (text) =>
    SubscriptionRef.update(context.ref, (state) => ({ ...state, draft: text })),
  wait: (rounds = 15) => wait(context, rounds),
});

/**
 * One focused Session: its show read, its recent timeline and a composer
 * whose send, interrupt and wait each reach the Node through one SDK
 * operation. Actions run one at a time.
 */
export const makeSessionView = (input: {
  readonly client: CockpitClient;
  readonly sessionId: string;
  readonly timeline: TimelineSource;
}): Effect.Effect<SessionView> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<SessionViewState>({
      draft: "",
      source: input.timeline.kind,
      turns: [],
    });
    const context: Context = {
      ...input,
      gate: yield* Semaphore.make(1),
      ref,
      waiting: yield* Ref.make(Option.none<Fiber.Fiber<void>>()),
    };
    return viewOf(context);
  });
