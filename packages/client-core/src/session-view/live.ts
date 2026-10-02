import type { SessionAttachFrame } from "@maiaos/sdk";
import { Data, Effect, Schedule, Stream } from "effect";

import { CockpitError } from "../cockpit/index.js";
import {
  initialSessionAttachView,
  reduceSessionAttach,
  sessionAttachCursor,
  type SessionAttachView,
} from "../session-attach/index.js";

/** One `session.attach` subscription; `after` resumes after a cursor. */
export type SessionAttachRequest = {
  readonly after?: { readonly epoch: string; readonly sequence: number };
  readonly sessionId: string;
};

/**
 * A platform transport for `session.attach`: the Desktop relay today. It
 * yields the Node's validated frames in order and ends after a terminal one.
 */
export type SessionAttach = (
  request: SessionAttachRequest,
) => Stream.Stream<SessionAttachFrame, CockpitError>;

/**
 * Where the live item stream stands. `connecting` until the Node sends
 * `synchronized` after the replay or snapshot, `live` after it, `reconnecting` while it
 * reattaches after its cursor (a resync or a lost relay), `ended` when the
 * Node refused the attachment and `unavailable` when this client has no
 * attach transport.
 */
export type LiveStatus =
  "connecting" | "ended" | "live" | "reconnecting" | "unavailable";

export type LiveState = {
  /** Why the stream ended: the Node's error message, or the client reason. */
  readonly failure?: string;
  /** Reattachments after a resync or a lost relay, since the view opened. */
  readonly reattaches: number;
  readonly status: LiveStatus;
  readonly view: SessionAttachView;
};

export const initialLiveState: LiveState = {
  reattaches: 0,
  status: "connecting",
  view: initialSessionAttachView,
};

/** The Node ended the attachment with an error frame; reattaching cannot help. */
class AttachEnded extends Data.TaggedError("AttachEnded")<{
  readonly message: string;
}> {}

/** Folds one frame through the SDK reducer and tracks the stream status. */
export const applyLiveFrame = (
  live: LiveState,
  frame: SessionAttachFrame,
): LiveState => {
  const view = reduceSessionAttach(live.view, frame);
  if (frame.kind === "synchronized") return { ...live, status: "live", view };
  return { ...live, view };
};

/** A turn started or settled: the Session, its turns and its diff changed. */
export const turnsChanged = (
  before: SessionAttachView,
  after: SessionAttachView,
): boolean =>
  before.turns.length !== after.turns.length ||
  before.turns.some(
    (turn, index) =>
      turn.turnId !== after.turns[index]?.turnId ||
      turn.status !== after.turns[index]?.status,
  );

/** Reattach backoff after a lost relay: 250 ms doubling, at most 5 s. */
const REATTACH = Schedule.min([
  Schedule.exponential("250 millis"),
  Schedule.spaced("5 seconds"),
]);

/** A short pause before reattaching after a resync, so a resync loop idles. */
const RESYNC_PAUSE = "250 millis";

type Follow = {
  readonly attach: SessionAttach;
  /** Runs after a frame that started or settled a turn. */
  readonly onTurns: Effect.Effect<void>;
  readonly read: Effect.Effect<LiveState>;
  readonly sessionId: string;
  readonly update: (
    change: (live: LiveState) => LiveState,
  ) => Effect.Effect<void>;
};

const request = (sessionId: string, view: SessionAttachView) => {
  const after = sessionAttachCursor(view);
  return after === undefined ? { sessionId } : { after, sessionId };
};

/**
 * One attachment from the view's cursor. It succeeds after a `resync`
 * frame, so the caller reattaches at once; it fails with `AttachEnded`
 * after an error frame and with the transport's error when the relay ends
 * without a terminal frame.
 */
const attachOnce = (follow: Follow) =>
  Effect.gen(function* () {
    const { view } = yield* follow.read;
    yield* follow.attach(request(follow.sessionId, view)).pipe(
      Stream.runForEach((frame) =>
        Effect.gen(function* () {
          const before = (yield* follow.read).view;
          yield* follow.update((live) => applyLiveFrame(live, frame));
          if (turnsChanged(before, (yield* follow.read).view))
            yield* follow.onTurns;
        }),
      ),
    );
    const { end } = (yield* follow.read).view;
    if (end?.kind === "error")
      return yield* new AttachEnded({ message: end.message });
    if (end === undefined)
      return yield* new CockpitError({
        message: "The attach stream ended without a terminal frame.",
        operation: "session.attach",
        reason: "offline",
      });
  });

const reattaching = (live: LiveState): LiveState => ({
  ...live,
  reattaches: live.reattaches + 1,
  status: "reconnecting",
});

/** A lost relay may recover; a refusal or an invalid frame would repeat. */
const retryable = (error: AttachEnded | CockpitError) =>
  error._tag === "CockpitError" && error.reason === "offline";

/**
 * Follows one Session's item stream until interrupted. A `resync`
 * reattaches after the cursor at once; a lost relay reattaches with
 * backoff; the reducer drops replayed duplicates and restarts on a new
 * epoch. An error frame ends the stream, and a transport this client does
 * not have marks it unavailable, so the view keeps its final-text source.
 */
export const followLive = (follow: Follow): Effect.Effect<void> =>
  attachOnce(follow).pipe(
    Effect.tapError((error) =>
      retryable(error) ? follow.update(reattaching) : Effect.void,
    ),
    Effect.retry({ schedule: REATTACH, while: retryable }),
    Effect.andThen(follow.update(reattaching)),
    Effect.andThen(Effect.sleep(RESYNC_PAUSE)),
    Effect.forever,
    Effect.catch((error: AttachEnded | CockpitError) =>
      follow.update((live) => ({
        ...live,
        failure: error.message,
        status:
          error._tag === "CockpitError" && error.reason === "unavailable"
            ? "unavailable"
            : "ended",
      })),
    ),
  );
