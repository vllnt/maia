import type { SessionAttachFrame } from "@maiaos/sdk";
import { Data, Duration, Effect, Result, Stream } from "effect";

import type { CockpitError } from "../cockpit/index.js";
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
const reattachDelay = (failures: number): Duration.Duration =>
  Duration.millis(Math.min(250 * 2 ** failures, 5000));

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
 * How one attachment ended when following goes on: the Node asked for a
 * resync, or the relay dropped, after the view went live or before.
 */
type Ending =
  | { readonly kind: "lost"; readonly wentLive: boolean }
  | { readonly kind: "resync" };

/** A lost relay may recover; a refusal or an invalid frame would repeat. */
const retryable = (error: AttachEnded | CockpitError) =>
  error._tag === "CockpitError" && error.reason === "offline";

/** An earlier attachment's ending never decides how this one ended. */
const withoutEnd = (live: LiveState): LiveState => {
  const { end: _end, ...view } = live.view;
  return { ...live, view };
};

/** Folds one frame and runs `onTurns` when it started or settled a turn. */
const applyFrame = (follow: Follow, frame: SessionAttachFrame) =>
  Effect.gen(function* () {
    const before = (yield* follow.read).view;
    yield* follow.update((live) => applyLiveFrame(live, frame));
    if (turnsChanged(before, (yield* follow.read).view)) yield* follow.onTurns;
  });

/**
 * One attachment from the view's cursor. It fails with `AttachEnded`
 * after an error frame and with any transport error but a lost relay.
 * Every attachment starts `connecting` or `reconnecting`, so a `live`
 * status at its end means this one went live.
 */
const attachOnce = (
  follow: Follow,
): Effect.Effect<Ending, AttachEnded | CockpitError> =>
  Effect.gen(function* () {
    yield* follow.update(withoutEnd);
    const { view } = yield* follow.read;
    const outcome = yield* follow.attach(request(follow.sessionId, view)).pipe(
      Stream.runForEach((frame) => applyFrame(follow, frame)),
      Effect.result,
    );
    if (Result.isFailure(outcome) && !retryable(outcome.failure))
      return yield* Effect.fail(outcome.failure);
    const live = yield* follow.read;
    if (live.view.end?.kind === "error")
      return yield* new AttachEnded({ message: live.view.end.message });
    if (live.view.end?.kind === "resync") return { kind: "resync" };
    return { kind: "lost", wentLive: live.status === "live" };
  });

const reattaching = (live: LiveState): LiveState => ({
  ...live,
  reattaches: live.reattaches + 1,
  status: "reconnecting",
});

/**
 * Reattaches after each ending: at once after a resync, and with backoff
 * after a lost relay. `failures` counts the lost attachments in a row that
 * never went live, so a reconnect that went live starts the backoff over;
 * a `Schedule` retry keeps its count across attempts, which is why this
 * recursion owns it. A Node that goes live and drops every time gets a retry
 * every 250 ms, the same pace as a resync loop.
 */
const followFrom = (
  follow: Follow,
  failures: number,
): Effect.Effect<void, AttachEnded | CockpitError> =>
  attachOnce(follow).pipe(
    Effect.flatMap((ending) => {
      const streak = ending.kind === "lost" && !ending.wentLive ? failures : 0;
      return follow
        .update(reattaching)
        .pipe(
          Effect.andThen(
            Effect.sleep(
              ending.kind === "resync" ? RESYNC_PAUSE : reattachDelay(streak),
            ),
          ),
          Effect.andThen(
            Effect.suspend(() =>
              followFrom(follow, ending.kind === "resync" ? 0 : streak + 1),
            ),
          ),
        );
    }),
  );

/**
 * Follows one Session's item stream until interrupted. A `resync`
 * reattaches after the cursor at once; a lost relay reattaches with
 * backoff; the reducer drops replayed duplicates and restarts on a new
 * epoch. An error frame ends the stream, and a transport this client does
 * not have marks it unavailable, so the view keeps its final-text source.
 */
export const followLive = (follow: Follow): Effect.Effect<void> =>
  followFrom(follow, 0).pipe(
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
