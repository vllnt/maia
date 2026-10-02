import {
  Data,
  Deferred,
  Effect,
  Option,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";

/**
 * Dictation is platform input, like the keyboard: the recognized text goes
 * into the composer draft and leaves through the composer's own send. It
 * adds no Node operation and never stores or sends audio.
 */

/** `auto` follows the system language; the others pin one recognizer. */
export type DictationLocale = "auto" | "en-US" | "fr-FR";

export const DICTATION_LOCALES: readonly DictationLocale[] = [
  "auto",
  "en-US",
  "fr-FR",
];

export type DictationErrorReason =
  | "engine_unavailable"
  | "language_unsupported"
  | "no_microphone"
  | "permission_denied";

/** The bound on any transcript; the native bridge applies the same one. */
export const MAX_DICTATION_TEXT_BYTES = 4096;

/** What a recognizer reports, in order, until its final transcript. */
export type DictationEvent =
  /** The audio stopped: silence or the time cap; the final text follows. */
  | { readonly kind: "ended"; readonly reason: "limit" | "silence" }
  | { readonly kind: "error"; readonly reason: DictationErrorReason }
  | { readonly kind: "final"; readonly text: string }
  /** The input level, from 0 to 1. */
  | { readonly kind: "level"; readonly level: number }
  /** The whole transcript so far; each partial replaces the last. */
  | { readonly kind: "partial"; readonly text: string };

export class DictationError extends Data.TaggedError("DictationError")<{
  readonly reason: DictationErrorReason;
}> {}

/** A platform recognizer; it runs one session at a time. */
export type DictationEngine = {
  /** Stops listening; the running session then reports its final text. */
  readonly finish: Effect.Effect<void>;
  /**
   * Listens in `locale` until the final transcript. Interrupting the stream
   * cancels the session.
   */
  readonly listen: (
    locale: DictationLocale,
  ) => Stream.Stream<DictationEvent, DictationError>;
};

/** For platforms without on-device recognition: it fails closed. */
export const unavailableDictationEngine: DictationEngine = {
  finish: Effect.void,
  listen: () =>
    Stream.fail(new DictationError({ reason: "engine_unavailable" })),
};

export type TextSelection = { readonly end: number; readonly start: number };

/** The draft and selection when dictation began; cancel restores them. */
export type DictationOrigin = {
  readonly draft: string;
  /** The field's length limit, in UTF-16 code units, if it has one. */
  readonly maxLength?: number;
  readonly selection: TextSelection;
};

/** The draft with the transcript in place, and the caret after it. */
export type DictationCommit = {
  readonly caret: number;
  readonly text: string;
};

/** A finished session: the draft with the words placed, and the words. */
export type DictationResult = DictationCommit & { readonly transcript: string };

export type DictationPhase =
  | { readonly kind: "error"; readonly reason: DictationErrorReason }
  | { readonly kind: "idle" }
  | {
      readonly kind: "listening";
      readonly level: number;
      readonly origin: DictationOrigin;
      readonly partial: string;
    }
  | {
      readonly kind: "transcribing";
      readonly origin: DictationOrigin;
      readonly partial: string;
    };

export type DictationState = {
  readonly locale: DictationLocale;
  readonly phase: DictationPhase;
};

/** Everything that moves a dictation session. */
export type DictationInput =
  | DictationEvent
  | { readonly kind: "cancel" }
  | { readonly kind: "dismiss" }
  | { readonly kind: "finish" }
  | { readonly kind: "start"; readonly origin: DictationOrigin };

const utf8 = new TextEncoder();

/** Cuts `text` to `units` UTF-16 code units without splitting a pair. */
const cutUnits = (text: string, units: number): string => {
  if (text.length <= units) return text;
  const cut = text.slice(0, Math.max(0, units));
  return /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut;
};

/**
 * Bounds a transcript to `MAX_DICTATION_TEXT_BYTES` of UTF-8. A streaming
 * decode drops a character the cut would split.
 */
export const boundTranscript = (text: string): string => {
  const bytes = utf8.encode(text);
  return bytes.byteLength <= MAX_DICTATION_TEXT_BYTES
    ? text
    : new TextDecoder().decode(bytes.subarray(0, MAX_DICTATION_TEXT_BYTES), {
        stream: true,
      });
};

const clampLevel = (level: number): number =>
  Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0;

const clampSelection = (
  draft: string,
  selection: TextSelection,
): TextSelection => {
  const start = Math.min(Math.max(0, selection.start), draft.length);
  const end = Math.min(Math.max(start, selection.end), draft.length);
  return { end, start };
};

/**
 * Puts `transcript` where the caret was, replacing any selection, with a
 * space on either side where words would otherwise touch. A field limit
 * cuts the inserted text, never the draft.
 */
export const applyTranscript = (
  origin: DictationOrigin,
  transcript: string,
): DictationCommit => {
  const { draft, maxLength, selection } = origin;
  const { end, start } = clampSelection(draft, selection);
  const words = boundTranscript(transcript).trim();
  if (words === "") return { caret: start, text: draft };
  const before = draft.slice(0, start);
  const after = draft.slice(end);
  const lead = before === "" || /\s$/u.test(before) ? "" : " ";
  const trail = after === "" || /^[\s.,;:!?)]/u.test(after) ? "" : " ";
  const room =
    maxLength === undefined
      ? Number.POSITIVE_INFINITY
      : maxLength - before.length - after.length;
  const inserted = cutUnits(`${lead}${words}`, room - trail.length);
  if (inserted.trim() === "") return { caret: start, text: draft };
  return {
    caret: before.length + inserted.length,
    text: `${before}${inserted}${trail}${after}`,
  };
};

/**
 * Where a finished session's words go in `current`, the draft now: at the
 * caret of the draft the session started from, or at the end of a draft
 * something replaced meanwhile, such as a send that cleared it, so a
 * replaced draft never comes back.
 */
export const placeResult = (
  origin: DictationOrigin,
  result: DictationResult,
  current: string,
): DictationCommit =>
  current === origin.draft
    ? { caret: result.caret, text: result.text }
    : applyTranscript(
        {
          draft: current,
          ...(origin.maxLength === undefined
            ? {}
            : { maxLength: origin.maxLength }),
          selection: { end: current.length, start: current.length },
        },
        result.transcript,
      );

const active = (
  phase: DictationPhase,
): phase is Extract<DictationPhase, { kind: "listening" | "transcribing" }> =>
  phase.kind === "listening" || phase.kind === "transcribing";

const listenFrom = (
  phase: DictationPhase,
  origin: DictationOrigin,
): DictationPhase =>
  phase.kind === "idle" || phase.kind === "error"
    ? { kind: "listening", level: 0, origin, partial: "" }
    : phase;

const toTranscribing = (phase: DictationPhase): DictationPhase =>
  phase.kind === "listening"
    ? { kind: "transcribing", origin: phase.origin, partial: phase.partial }
    : phase;

/**
 * The session's transition table. An input not listed for the current
 * phase leaves it unchanged, so a late event cannot revive a session.
 */
export const transition = (
  phase: DictationPhase,
  input: DictationInput,
): DictationPhase => {
  switch (input.kind) {
    case "start":
      return listenFrom(phase, input.origin);
    case "level":
      return phase.kind === "listening"
        ? { ...phase, level: clampLevel(input.level) }
        : phase;
    case "partial":
      return active(phase)
        ? { ...phase, partial: boundTranscript(input.text) }
        : phase;
    case "ended":
    case "finish":
      return toTranscribing(phase);
    case "final":
    case "cancel":
      return active(phase) ? { kind: "idle" } : phase;
    case "error":
      return active(phase) ? { kind: "error", reason: input.reason } : phase;
    case "dismiss":
      return phase.kind === "error" ? { kind: "idle" } : phase;
  }
};

/** What the field shows: while dictating, the live transcript in place and no editing. */
export const dictationField = (
  phase: DictationPhase,
  text: string,
): { readonly editable: boolean; readonly value: string } =>
  active(phase)
    ? {
        editable: false,
        value: applyTranscript(phase.origin, phase.partial).text,
      }
    : { editable: true, value: text };

const LOCALE_NAMES = new Map<DictationLocale, string>([
  ["auto", "system language"],
  ["en-US", "English"],
  ["fr-FR", "French"],
]);

export const dictationLocaleName = (locale: DictationLocale): string =>
  LOCALE_NAMES.get(locale) ?? locale;

/** The language after `locale` in the toggle: system, English, French. */
export const nextDictationLocale = (locale: DictationLocale): DictationLocale =>
  DICTATION_LOCALES[
    (DICTATION_LOCALES.indexOf(locale) + 1) % DICTATION_LOCALES.length
  ] ?? "auto";

const ERROR_TEXT = new Map<DictationErrorReason, string>([
  [
    "engine_unavailable",
    "On-device dictation isn’t available here. You can keep typing.",
  ],
  [
    "language_unsupported",
    "This Mac can’t recognize that language on device. Try English or French, or keep typing.",
  ],
  ["no_microphone", "No microphone is available. You can keep typing."],
  [
    "permission_denied",
    "Dictation needs Speech Recognition and Microphone access for Maia in System Settings › Privacy & Security. You can keep typing.",
  ],
]);

/** A short status line for the dock, or nothing when idle. */
export const dictationStatus = ({
  locale,
  phase,
}: DictationState): string | undefined => {
  if (phase.kind === "listening")
    return `Listening in ${dictationLocaleName(locale)}… Escape cancels.`;
  if (phase.kind === "transcribing") return "Transcribing…";
  if (phase.kind === "error") return ERROR_TEXT.get(phase.reason);
  return;
};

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
