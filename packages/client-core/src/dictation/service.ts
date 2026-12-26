import { Deferred, Effect, Option, Ref, Stream, SubscriptionRef } from "effect";

import {
  active,
  applyTranscript,
  boundTranscript,
  type DictationEngine,
  type DictationEvent,
  type DictationInput,
  type DictationLocale,
  type DictationOrigin,
  type DictationPhase,
  type DictationResult,
  type DictationState,
  nextDictationLocale,
  transition,
} from "./dictation.js";

/** One shared recognizer session at a time, as presentation state. */
export type Dictation = {
  /** Stops a session and leaves the draft as it stood before. */
  readonly cancel: Effect.Effect<void>;
  readonly changes: Stream.Stream<DictationState>;
  readonly current: Effect.Effect<DictationState>;
  /** Switches the language for the next session, never a running one. */
  readonly cycleLocale: Effect.Effect<DictationLocale>;
  /**
   * Runs one session from `origin` and returns the draft with the final
   * transcript placed, or nothing when cancelled, failed, silent or when
   * another session is running.
   */
  readonly dictate: (
    origin: DictationOrigin,
  ) => Effect.Effect<Option.Option<DictationResult>>;
  /** Clears a shown error. */
  readonly dismiss: Effect.Effect<void>;
  /** Stops listening and waits for the final transcript. */
  readonly finish: Effect.Effect<void>;
};

const ends = (event: DictationEvent): boolean =>
  event.kind === "final" || event.kind === "error";

type Session = {
  readonly commit: Ref.Ref<Option.Option<DictationResult>>;
  readonly locale: DictationLocale;
  readonly stop: Deferred.Deferred<true>;
};

type Context = {
  readonly engine: DictationEngine;
  readonly ref: SubscriptionRef.SubscriptionRef<DictationState>;
  readonly stopping: Ref.Ref<Option.Option<Deferred.Deferred<true>>>;
};

/** Applies one input; returns the phase it replaced. */
const step = (context: Context, input: DictationInput) =>
  SubscriptionRef.modify(
    context.ref,
    (state): [DictationPhase, DictationState] => [
      state.phase,
      { ...state, phase: transition(state.phase, input) },
    ],
  );

/** A final transcript becomes the commit of the phase it ends. */
const receive = (context: Context, session: Session, event: DictationEvent) =>
  Effect.flatMap(step(context, event), (before) =>
    event.kind === "final" && active(before)
      ? Ref.set(
          session.commit,
          boundTranscript(event.text).trim() === ""
            ? Option.none()
            : Option.some({
                ...applyTranscript(before.origin, event.text),
                transcript: boundTranscript(event.text).trim(),
              }),
        )
      : Effect.void,
  );

/**
 * Consumes the engine until its final transcript. A stream that ends
 * without one lost its engine, unless the person cancelled it; any exit,
 * interruption included, leaves no session running.
 */
const listen = (context: Context, session: Session) =>
  context.engine.listen(session.locale).pipe(
    Stream.interruptWhen(Deferred.await(session.stop)),
    Stream.takeUntil(ends),
    Stream.runForEach((event) => receive(context, session, event)),
    Effect.catch((error) =>
      step(context, { kind: "error", reason: error.reason }),
    ),
    Effect.andThen(
      Effect.flatMap(Deferred.isDone(session.stop), (cancelled) =>
        step(
          context,
          cancelled
            ? { kind: "cancel" }
            : { kind: "error", reason: "engine_unavailable" },
        ),
      ),
    ),
    Effect.ensuring(
      Effect.andThen(
        step(context, { kind: "cancel" }),
        Ref.set(context.stopping, Option.none()),
      ),
    ),
  );

/** Starts listening unless a session runs; returns its language. */
const begin = (context: Context, origin: DictationOrigin) =>
  SubscriptionRef.modify(
    context.ref,
    (state): [Option.Option<DictationLocale>, DictationState] => {
      const phase = transition(state.phase, { kind: "start", origin });
      return phase === state.phase
        ? [Option.none(), state]
        : [Option.some(state.locale), { ...state, phase }];
    },
  );

const dictate = (context: Context, origin: DictationOrigin) =>
  Effect.gen(function* () {
    const stop = yield* Deferred.make<true>();
    const started = yield* begin(context, origin);
    if (Option.isNone(started)) return Option.none<DictationResult>();
    yield* Ref.set(context.stopping, Option.some(stop));
    const commit = yield* Ref.make(Option.none<DictationResult>());
    yield* listen(context, { commit, locale: started.value, stop });
    return yield* Ref.get(commit);
  });

const cycleLocale = (context: Context) =>
  SubscriptionRef.modify(
    context.ref,
    (state): [DictationLocale, DictationState] => {
      if (active(state.phase)) return [state.locale, state];
      const next = nextDictationLocale(state.locale);
      return [next, { ...state, locale: next }];
    },
  );

const service = (context: Context): Dictation => ({
  cancel: Effect.flatMap(Ref.get(context.stopping), (stop) =>
    Option.isSome(stop)
      ? Effect.asVoid(Deferred.succeed(stop.value, true))
      : Effect.void,
  ),
  changes: SubscriptionRef.changes(context.ref),
  current: SubscriptionRef.get(context.ref),
  cycleLocale: cycleLocale(context),
  dictate: (origin) => dictate(context, origin),
  dismiss: Effect.asVoid(step(context, { kind: "dismiss" })),
  finish: Effect.flatMap(step(context, { kind: "finish" }), (before) =>
    before.kind === "listening" ? context.engine.finish : Effect.void,
  ),
});

export const makeDictation = (
  engine: DictationEngine,
  locale: DictationLocale = "auto",
): Effect.Effect<Dictation> =>
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<DictationState>({
      locale,
      phase: { kind: "idle" },
    });
    const stopping = yield* Ref.make(Option.none<Deferred.Deferred<true>>());
    return service({ engine, ref, stopping });
  });
