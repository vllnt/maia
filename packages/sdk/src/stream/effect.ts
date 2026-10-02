import type { ProtocolError } from "@maiaos/protocol";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { MaiaClientError } from "../request/index.js";

import type { StreamRelay, StreamRelayEvent } from "./stream.js";

/** What one frame means to a resumed stream. */
export type ResumeStep =
  | { readonly cursor?: string; readonly kind: "frame" }
  | { readonly error: ProtocolError; readonly kind: "error" }
  | { readonly kind: "resnapshot" };

/** The signal a consumer gets when its copy must be rebuilt from a snapshot. */
export const RESNAPSHOT = { kind: "resnapshot" } as const;

export type Resumable<TSubscribe, TFrame> = {
  /** A frame of this subscription; none for an invalid or foreign one. */
  readonly decode: (text: string, messageId: string) => Option.Option<TFrame>;
  readonly nextId: (prefix: "request") => Effect.Effect<string>;
  readonly relay: StreamRelay<TSubscribe>;
  readonly step: (frame: TFrame) => ResumeStep;
  readonly subscribe: (messageId: string, cursor?: string) => TSubscribe;
  readonly terminal: (frame: TFrame) => boolean;
};

const RECONNECT_AFTER = "2 seconds";

const relayClosed = () =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node stream relay closed.",
  );

const invalidFrame = () =>
  new MaiaClientError(
    "invalid_response",
    "The Maia Node stream frame is invalid.",
  );

type FrameQueue<TFrame> = Queue.Queue<TFrame, Cause.Done | MaiaClientError>;

/** Offers a relayed frame; a terminal frame ends the queue, a bad one or a closed relay fails it. */
const offer =
  <TFrame>(
    queue: FrameQueue<TFrame>,
    decode: (text: string) => Option.Option<TFrame>,
    terminal: (frame: TFrame) => boolean,
  ) =>
  (event: StreamRelayEvent): void => {
    if (event.kind === "closed") {
      Queue.failCauseUnsafe(queue, Cause.fail(relayClosed()));
      return;
    }
    const frame = decode(event.text);
    if (Option.isNone(frame)) {
      Queue.failCauseUnsafe(queue, Cause.fail(invalidFrame()));
      return;
    }
    Queue.offerUnsafe(queue, frame.value);
    if (terminal(frame.value)) Queue.endUnsafe(queue);
  };

const subscribeFailed = (cause: unknown) =>
  new MaiaClientError(
    "transport_failure",
    "The Maia Node stream relay could not subscribe.",
    { cause },
  );

/** One subscription's frames; it ends after a terminal frame. */
const subscription = <TSubscribe, TFrame>(
  input: Resumable<TSubscribe, TFrame>,
  cursor: string | undefined,
) =>
  Stream.unwrap(
    Effect.map(input.nextId("request"), (messageId) =>
      Stream.callback<TFrame, MaiaClientError>((queue) =>
        Effect.acquireRelease(
          Effect.tryPromise({
            catch: subscribeFailed,
            try: () =>
              input.relay(
                input.subscribe(messageId, cursor),
                offer(
                  queue,
                  (text) => input.decode(text, messageId),
                  input.terminal,
                ),
              ),
          }),
          (cancel) =>
            Effect.ignore(Effect.tryPromise(() => Promise.resolve(cancel()))),
        ),
      ),
    ),
  );

/** Applies a frame's step to the cursor: what the consumer receives, or the Node's error. */
const advance = <TFrame>(
  cursor: Ref.Ref<Option.Option<string>>,
  frame: TFrame,
  step: ResumeStep,
): Effect.Effect<TFrame | typeof RESNAPSHOT, MaiaClientError> => {
  if (step.kind === "error")
    return Effect.fail(
      new MaiaClientError("remote_error", step.error.message, {
        remoteError: step.error,
      }),
    );
  if (step.kind === "resnapshot")
    return Effect.as(Ref.set(cursor, Option.none()), RESNAPSHOT);
  return step.cursor === undefined
    ? Effect.succeed(frame)
    : Effect.as(Ref.set(cursor, Option.some(step.cursor)), frame);
};

/**
 * One stream that outlives its subscriptions. After a terminal frame it
 * resubscribes at once, and after a closed relay two seconds later, both
 * from the last cursor. A frame that asks for a fresh snapshot clears the
 * cursor and yields `RESNAPSHOT`. An invalid frame or the Node's error frame
 * fails the stream. It ends when its consumer stops.
 */
export const resumeStream = <TSubscribe, TFrame>(
  input: Resumable<TSubscribe, TFrame>,
): Stream.Stream<TFrame | typeof RESNAPSHOT, MaiaClientError> =>
  Stream.unwrap(
    Effect.map(Ref.make(Option.none<string>()), (cursor) => {
      const once = Stream.unwrap(
        Effect.map(Ref.get(cursor), (last) =>
          subscription(input, Option.getOrUndefined(last)),
        ),
      ).pipe(
        Stream.mapEffect((frame) => advance(cursor, frame, input.step(frame))),
      );
      const resumed: Stream.Stream<
        TFrame | typeof RESNAPSHOT,
        MaiaClientError
      > = once.pipe(
        Stream.catchIf(
          (error) => error.code === "transport_failure",
          () => Stream.drain(Stream.fromEffect(Effect.sleep(RECONNECT_AFTER))),
        ),
        Stream.concat(Stream.suspend(() => resumed)),
      );
      return resumed;
    }),
  );
