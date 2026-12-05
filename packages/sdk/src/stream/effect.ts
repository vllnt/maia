import {
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  type ProtocolError,
  type RuntimeSchema,
} from "@maiaos/protocol";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../request/index.js";

import type { StreamRelay, StreamRelayEvent } from "./stream.js";

const utf8 = new TextEncoder();
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

/** A frame of the subscription `messageId`: within the frame bound, valid for `schema` and correlated; none for an invalid or foreign one. */
export const decodeSubscriptionFrame = <
  TFrame extends { readonly correlationId: string },
>(
  schema: RuntimeSchema<TFrame>,
  text: string,
  messageId: string,
): Option.Option<TFrame> => {
  if (utf8.encode(text).byteLength > MAX_NODE_API_OBSERVATION_FRAME_BYTES)
    return Option.none();
  return Option.flatMap(decodeJson(text), (json) => {
    const frame = schema.safeParse(json);
    return frame.success && frame.data.correlationId === messageId
      ? Option.some(frame.data)
      : Option.none();
  });
};

/** What one frame means to a resumed stream. */
export type ResumeStep<TCursor = string> =
  | { readonly cursor?: TCursor; readonly kind: "frame" }
  | { readonly error: ProtocolError; readonly kind: "error" }
  | { readonly kind: "resnapshot" };

/** The signal a consumer gets when its copy must be rebuilt from a snapshot. */
export const RESNAPSHOT = { kind: "resnapshot" } as const;

export type Resumable<TSubscribe, TFrame, TCursor = string> = {
  /** Where the first subscription starts, when the caller already holds a cursor. */
  readonly after?: TCursor;
  /** A frame of this subscription; none for an invalid or foreign one. */
  readonly decode: (text: string, messageId: string) => Option.Option<TFrame>;
  readonly nextId: (prefix: "request") => Effect.Effect<string>;
  readonly relay: StreamRelay<TSubscribe>;
  readonly step: (frame: TFrame) => ResumeStep<TCursor>;
  readonly subscribe: (messageId: string, cursor?: TCursor) => TSubscribe;
  readonly terminal: (frame: TFrame) => boolean;
};

/** Frames held for a slow consumer; one more forces a fresh snapshot. */
export const MAX_BUFFERED_FRAMES = 256;
/** Fresh snapshots in a row without a frame between them before the stream fails. */
const MAX_RESNAPSHOTS = 3;
const RECONNECT_AFTER = Duration.seconds(2);
const RESUBSCRIBE_AFTER = Duration.millis(250);

/** Why a subscription ended before its terminal frame while the stream goes on. */
const RELAY_CLOSED = Symbol("relay closed");
const OVERFLOWED = Symbol("buffer overflowed");

const ended = (reason: typeof OVERFLOWED | typeof RELAY_CLOSED) =>
  new MaiaClientError(
    "transport_failure",
    reason === RELAY_CLOSED
      ? "The Maia Node stream relay closed."
      : "The Maia Node stream outran its consumer.",
    { cause: reason },
  );

const invalidFrame = () =>
  new MaiaClientError(
    "invalid_response",
    "The Maia Node stream frame is invalid.",
  );

const tooManyResnapshots = () =>
  new MaiaClientError(
    "saturated",
    "The Maia Node stream keeps asking for a fresh snapshot.",
  );

type FrameQueue<TFrame> = Queue.Queue<TFrame, Cause.Done | MaiaClientError>;

const fail = <TFrame>(queue: FrameQueue<TFrame>, error: MaiaClientError) => {
  Queue.failCauseUnsafe(queue, Cause.fail(error));
};

/**
 * Offers a relayed frame. A terminal frame ends the queue; a bad frame, a
 * closed relay or a full buffer fails it.
 */
const offer =
  <TFrame>(
    queue: FrameQueue<TFrame>,
    decode: (text: string) => Option.Option<TFrame>,
    terminal: (frame: TFrame) => boolean,
  ) =>
  (event: StreamRelayEvent): void => {
    if (event.kind === "closed") {
      fail(queue, ended(RELAY_CLOSED));
      return;
    }
    const frame = decode(event.text);
    if (Option.isNone(frame)) {
      fail(queue, invalidFrame());
      return;
    }
    if (!Queue.offerUnsafe(queue, frame.value)) {
      fail(queue, ended(OVERFLOWED));
      return;
    }
    if (terminal(frame.value)) Queue.endUnsafe(queue);
  };

/** A relay's typed rejection reaches the stream unchanged; any other reads as a transport failure. */
const subscribeFailed = (cause: unknown) =>
  cause instanceof MaiaClientError
    ? cause
    : new MaiaClientError(
        "transport_failure",
        "The Maia Node stream relay could not subscribe.",
        { cause },
      );

/** Calls the relay; its frames go to `queue`, and a failed subscribe fails it. */
const relayInto = <TSubscribe, TFrame, TCursor>(
  input: Resumable<TSubscribe, TFrame, TCursor>,
  queue: FrameQueue<TFrame>,
  subscribe: {
    readonly cursor?: TCursor;
    readonly messageId: string;
  },
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      catch: subscribeFailed,
      try: () =>
        input.relay(
          input.subscribe(subscribe.messageId, subscribe.cursor),
          offer(
            queue,
            (text) => input.decode(text, subscribe.messageId),
            input.terminal,
          ),
        ),
    }),
    (cancel) =>
      Effect.ignore(Effect.tryPromise(() => Promise.resolve(cancel()))),
  ).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        fail(queue, error);
      }),
    ),
  );

/**
 * One subscription's frames; it ends after a terminal frame. The relay runs
 * in a forked fiber, so a failed subscribe fails the queue itself.
 */
const subscription = <TSubscribe, TFrame, TCursor>(
  input: Resumable<TSubscribe, TFrame, TCursor>,
  cursor: TCursor | undefined,
) =>
  Stream.unwrap(
    Effect.map(input.nextId("request"), (messageId) =>
      Stream.callback<TFrame, MaiaClientError>(
        (queue) =>
          relayInto(input, queue, {
            messageId,
            ...(cursor === undefined ? {} : { cursor }),
          }),
        { bufferSize: MAX_BUFFERED_FRAMES, strategy: "suspend" },
      ),
    ),
  );

type Position<TCursor> = {
  readonly cursor: Option.Option<TCursor>;
  readonly resnapshots: number;
};

/** Applies a frame's step: what the consumer receives, or why the stream fails. */
const advance = <TFrame, TCursor>(
  position: Ref.Ref<Position<TCursor>>,
  frame: TFrame,
  step: ResumeStep<TCursor>,
): Effect.Effect<TFrame | typeof RESNAPSHOT, MaiaClientError> => {
  if (step.kind === "error")
    return Effect.fail(
      new MaiaClientError("remote_error", step.error.message, {
        remoteError: step.error,
      }),
    );
  if (step.kind === "resnapshot") return resnapshot(position);
  return Effect.as(
    Ref.update(position, (current) => ({
      cursor:
        step.cursor === undefined ? current.cursor : Option.some(step.cursor),
      resnapshots: 0,
    })),
    frame,
  );
};

/** Clears the cursor; a run of fresh snapshots with no frame between fails. */
const resnapshot = <TCursor>(position: Ref.Ref<Position<TCursor>>) =>
  Effect.flatMap(
    Ref.updateAndGet(position, (current) => ({
      cursor: Option.none(),
      resnapshots: current.resnapshots + 1,
    })),
    (current) =>
      current.resnapshots > MAX_RESNAPSHOTS
        ? Effect.fail(tooManyResnapshots())
        : Effect.succeed(RESNAPSHOT),
  );

const endedBy =
  (reason: typeof OVERFLOWED | typeof RELAY_CLOSED) =>
  (error: MaiaClientError): boolean =>
    error.cause === reason;

const pause = (duration: Duration.Duration) =>
  Stream.drain(Stream.fromEffect(Effect.sleep(duration)));

/** One subscription from the current cursor, each frame applied to the position. */
const once = <TSubscribe, TFrame, TCursor>(
  input: Resumable<TSubscribe, TFrame, TCursor>,
  position: Ref.Ref<Position<TCursor>>,
) =>
  Stream.unwrap(
    Effect.map(Ref.get(position), ({ cursor }) =>
      subscription(input, Option.getOrUndefined(cursor)),
    ),
  ).pipe(
    Stream.mapEffect((frame) => advance(position, frame, input.step(frame))),
  );

/**
 * One stream that outlives its subscriptions. After a terminal frame it
 * resubscribes from the last cursor a moment later, and two seconds after a
 * closed relay. A frame that asks for a fresh snapshot, or a buffer that
 * overflows, clears the cursor and yields `RESNAPSHOT`; more than three in a
 * row fail the stream. An invalid frame, the Node's error frame or a relay
 * that cannot subscribe fails it too. It ends when its consumer stops.
 *
 * `Stream.forever` repeats the subscription in place. A stream that concats
 * itself again (`Stream.suspend(() => self)`) nests one level per
 * resubscription and keeps each one (about 1.4 KB), so a page that
 * reconnects all day would grow without bound.
 */
export const resumeStream = <TSubscribe, TFrame, TCursor = string>(
  input: Resumable<TSubscribe, TFrame, TCursor>,
): Stream.Stream<TFrame | typeof RESNAPSHOT, MaiaClientError> =>
  Stream.unwrap(
    Effect.map(
      Ref.make<Position<TCursor>>({
        cursor: Option.fromNullishOr(input.after),
        resnapshots: 0,
      }),
      (position) =>
        once(input, position).pipe(
          Stream.catchIf(endedBy(RELAY_CLOSED), () => pause(RECONNECT_AFTER)),
          Stream.catchIf(endedBy(OVERFLOWED), () =>
            Stream.fromEffect(resnapshot(position)),
          ),
          Stream.concat(pause(RESUBSCRIBE_AFTER)),
          Stream.forever,
        ),
    ),
  );
