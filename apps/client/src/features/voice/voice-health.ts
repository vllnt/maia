import { Effect, type Scope } from "effect";

/** Local client evidence: never a Node receipt or proof of audibility. */
export type VoiceHealth = {
  readonly acknowledged: boolean;
  readonly audible: "unknown";
  readonly audioEvents: number;
  readonly audioSent: "unavailable";
  readonly capture: boolean;
  readonly playback: boolean;
  readonly revoked: boolean;
  readonly status: "connected" | "connecting" | "disconnected" | "error";
  readonly toolsFailed: number;
  readonly toolsReturned: number;
  readonly transcriptionEvents: number;
};

const initial: VoiceHealth = {
  acknowledged: false,
  audible: "unknown",
  audioEvents: 0,
  audioSent: "unavailable",
  capture: false,
  playback: false,
  revoked: false,
  status: "disconnected",
  toolsFailed: 0,
  toolsReturned: 0,
  transcriptionEvents: 0,
};
export type VoiceHealthSignal =
  | {
      readonly capture: boolean;
      readonly playback: boolean;
      readonly status: VoiceHealth["status"];
      readonly type: "state";
    }
  | {
      readonly type:
        | "acknowledged"
        | "audio"
        | "failure"
        | "tool-failed"
        | "tool-returned"
        | "transcription";
    };

const increment = (value: number) => Math.min(999_999, value + 1);
export const advanceVoiceHealth = (
  state: VoiceHealth,
  signal: VoiceHealthSignal,
): VoiceHealth => {
  if (state.revoked) return state;
  switch (signal.type) {
    case "state":
      return {
        ...state,
        capture: signal.capture,
        playback: signal.playback,
        status: signal.status,
      };
    case "acknowledged":
      return { ...state, acknowledged: true };
    case "audio":
      return { ...state, audioEvents: increment(state.audioEvents) };
    case "transcription":
      return {
        ...state,
        transcriptionEvents: increment(state.transcriptionEvents),
      };
    case "tool-returned":
      return { ...state, toolsReturned: increment(state.toolsReturned) };
    case "tool-failed":
      return { ...state, toolsFailed: increment(state.toolsFailed) };
    case "failure":
      return { ...state, status: "error" };
  }
};

/** Fixed fields; no raw SDK objects, identities, labels, errors or content. */
export const formatVoiceHealth = (state: VoiceHealth): string =>
  `voice-health client-only status=${state.status} capture=${state.capture} playback=${state.playback} acknowledged=${state.acknowledged} audioEvents=${state.audioEvents} transcriptionEvents=${state.transcriptionEvents} toolsReturned=${state.toolsReturned} toolsFailed=${state.toolsFailed} revoked=${state.revoked} audioSent=unavailable audible=unknown`;

/** One bounded record/second when dirty, at most 120 plus a final revocation record.
 * No timer survives the owning Scope. State changes never log per audio frame.
 */
const makeRecorder = () => {
  let state = initial;
  let dirty = false;
  let records = 0;
  let released = false;
  return {
    flush: Effect.suspend(() => {
      if (released || !dirty || (!state.revoked && records >= 120))
        return Effect.void;
      dirty = false;
      released = state.revoked;
      records += 1;
      return Effect.logInfo(formatVoiceHealth(state));
    }),
    record: (signal: VoiceHealthSignal) => {
      if (state.revoked) return;
      state = advanceVoiceHealth(state, signal);
      dirty = true;
    },
    revoke: () => {
      if (state.revoked) return;
      // Revocation removes ownership, not proof of physical device teardown.
      state = { ...state, capture: false, playback: false, revoked: true };
      dirty = true;
    },
    snapshot: () => state,
  };
};

export const makeVoiceHealth = (): Effect.Effect<
  {
    readonly record: (signal: VoiceHealthSignal) => void;
    readonly revoke: () => void;
    readonly snapshot: () => VoiceHealth;
  },
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const recorder = yield* Effect.sync(makeRecorder);
    yield* Effect.forkScoped(
      Effect.forever(
        Effect.sleep("1 second").pipe(Effect.andThen(recorder.flush)),
      ),
    );
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        recorder.revoke();
        return recorder.flush;
      }),
    );
    return recorder;
  });
export type VoiceHealthRecorder = Effect.Success<
  ReturnType<typeof makeVoiceHealth>
>;
