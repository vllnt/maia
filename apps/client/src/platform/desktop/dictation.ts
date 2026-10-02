import {
  type DictationEngine,
  DictationError,
  type DictationErrorReason,
  type DictationEvent,
  type DictationLocale,
  MAX_DICTATION_TEXT_BYTES,
  unavailableDictationEngine,
} from "@maiaos/client-core/dictation";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Cause, Effect, Queue, Schema, Stream } from "effect";

type DictationCommand =
  "dictation_cancel" | "dictation_finish" | "dictation_start";

export type DesktopDictationInvoke = (
  command: DictationCommand,
  parameters: Record<string, unknown>,
) => Promise<unknown>;

/** Makes the IPC channel the native session reports on. */
export type OpenDictationChannel = (
  onEvent: (event: unknown) => void,
) => unknown;

const text = Schema.String.check(Schema.isMaxLength(MAX_DICTATION_TEXT_BYTES));
const reason = Schema.Literals([
  "engine_unavailable",
  "language_unsupported",
  "no_microphone",
  "permission_denied",
]);
const nativeEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("ended"),
    reason: Schema.Literals(["limit", "silence"]),
  }),
  Schema.Struct({ kind: Schema.Literal("error"), reason }),
  Schema.Struct({ kind: Schema.Literal("final"), text }),
  Schema.Struct({
    kind: Schema.Literal("level"),
    level: Schema.Number.check(Schema.isBetween({ maximum: 1, minimum: 0 })),
  }),
  Schema.Struct({ kind: Schema.Literal("partial"), text }),
]);
const decodeEvent = Schema.decodeUnknownOption(nativeEvent);

const failure = (failed: DictationErrorReason) =>
  new DictationError({ reason: failed });

/** A refused start: an unknown locale is a language problem, the rest the engine's. */
const startFailure = (error: unknown): DictationError =>
  failure(
    error !== null &&
      typeof error === "object" &&
      Reflect.get(error, "reason") === "locale_invalid"
      ? "language_unsupported"
      : "engine_unavailable",
  );

type EventQueue = Queue.Queue<DictationEvent, Cause.Done | DictationError>;

/**
 * Offers one validated native event; a final or error event ends the
 * stream and anything malformed fails it closed.
 */
export const relayDictationEvent = (
  queue: EventQueue,
  raw: unknown,
): boolean => {
  const decoded = decodeEvent(raw);
  if (decoded._tag === "None") {
    // Not a last event: closing the stream still cancels the native session.
    Queue.failCauseUnsafe(queue, Cause.fail(failure("engine_unavailable")));
    return false;
  }
  const event = decoded.value;
  Queue.offerUnsafe(queue, event);
  const terminal = event.kind === "final" || event.kind === "error";
  if (terminal) Queue.endUnsafe(queue);
  return terminal;
};

const ignore = (run: () => Promise<unknown>) =>
  Effect.ignore(Effect.tryPromise(run));

/**
 * One native session feeding `queue`. Closing it before its last event
 * cancels the native session; after it, there is nothing to cancel. A
 * refused start fails the stream, which the callback's own failure would
 * not do.
 */
type Native = {
  readonly bridge: DesktopDictationInvoke;
  readonly openChannel: OpenDictationChannel;
  /** The last start request, so a finish never overtakes it. */
  readonly pending: { start: Promise<unknown> };
};

const openSession = (
  { bridge, openChannel, pending }: Native,
  locale: DictationLocale,
  queue: EventQueue,
) => {
  const session = { ended: false };
  const start = Effect.tryPromise({
    catch: startFailure,
    try: () => {
      pending.start = bridge("dictation_start", {
        events: openChannel((raw) => {
          if (relayDictationEvent(queue, raw)) session.ended = true;
        }),
        locale,
      });
      return pending.start;
    },
  });
  return Effect.acquireRelease(start, () =>
    session.ended ? Effect.void : ignore(() => bridge("dictation_cancel", {})),
  ).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        Queue.failCauseUnsafe(queue, Cause.fail(error));
      }),
    ),
  );
};

/** The Desktop recognizer over the `dictation_*` commands. */
export const makeDesktopDictationEngine = (
  bridge: DesktopDictationInvoke,
  openChannel: OpenDictationChannel,
): DictationEngine => {
  const native: Native = {
    bridge,
    openChannel,
    pending: { start: Promise.resolve() },
  };
  return {
    // Two IPC calls have no order: a quick second press would otherwise
    // finish before the session began.
    finish: Effect.andThen(
      Effect.ignore(Effect.tryPromise(() => native.pending.start)),
      ignore(() => bridge("dictation_finish", {})),
    ),
    listen: (locale: DictationLocale) =>
      Stream.callback<DictationEvent, DictationError>((queue) =>
        openSession(native, locale, queue),
      ),
  };
};

export const createDesktopDictationEngine = (): DictationEngine =>
  "__TAURI_INTERNALS__" in globalThis
    ? makeDesktopDictationEngine(
        (command, parameters) => invoke(command, parameters),
        (onEvent) => new Channel<unknown>(onEvent),
      )
    : unavailableDictationEngine;
