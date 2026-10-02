import type {
  Session,
  TurnInterruptParameters,
  TurnSendParameters,
} from "@maiaos/sdk";
import {
  Effect,
  Option,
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
  readonly busy?: "interrupt" | "load" | "send" | "wait";
  readonly draft: string;
  readonly error?: CockpitErrorReason;
  readonly notice?: SessionViewNotice;
  readonly session?: Session;
  readonly source: TimelineSource["kind"];
  readonly turns: readonly TimelineTurn[];
  readonly uncertainSend?: TurnSendParameters;
};

export type SessionView = {
  readonly changes: Stream.Stream<SessionViewState>;
  readonly current: Effect.Effect<SessionViewState>;
  readonly interrupt: Effect.Effect<void>;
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

const interruptRequest = (
  state: SessionViewState,
): Effect.Effect<Option.Option<TurnInterruptParameters>> => {
  const running = openTurns(state).at(-1);
  return running === undefined
    ? Effect.succeed(Option.none())
    : Effect.map(nextCompactId("command"), (commandId) =>
        Option.some({
          commandId,
          expectedRevision: running.revision,
          turnId: running.turnId,
        }),
      );
};

const interrupt = (context: Context) =>
  Effect.gen(function* () {
    const prepared = yield* interruptRequest(
      yield* SubscriptionRef.get(context.ref),
    );
    if (Option.isNone(prepared)) return;
    const request = prepared.value;
    const outcome = yield* Effect.result(
      mutate("turn.interrupt", (options) =>
        context.client.interruptTurn(request, options),
      ),
    );
    yield* SubscriptionRef.update(context.ref, (state) => ({
      ...state,
      notice:
        outcome._tag === "Success"
          ? ({ action: "interrupt", kind: "accepted" } as const)
          : failed("interrupt", outcome.failure),
    }));
    yield* refresh(context);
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

const wait = (context: Context, rounds: number) =>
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
    const context: Context = { ...input, gate: yield* Semaphore.make(1), ref };
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      interrupt: exclusive(context, "interrupt", interrupt(context)),
      refresh: exclusive(context, "load", refresh(context)),
      send: exclusive(context, "send", send(context)),
      setDraft: (text) =>
        SubscriptionRef.update(ref, (state) => ({ ...state, draft: text })),
      wait: (rounds = 15) => exclusive(context, "wait", wait(context, rounds)),
    };
  });
