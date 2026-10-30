import {
  type BridgeClientFrame,
  type BridgeServerFrame,
  MAX_BRIDGE_STREAMS,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type { MaiaClientError } from "@maiaos/sdk";
import { encodeFrame } from "@maiaos/sdk/node/effect";
import {
  type Cause,
  Data,
  Deferred,
  Duration,
  Effect,
  FiberSet,
  Queue,
  Ref,
  type Semaphore,
  Stream,
} from "effect";

/** Frames one stream queues for the client; a reader further behind loses the stream, not the bridge. */
const MAX_QUEUED_FRAMES = 64;

/** The client left more replies unread than the bridge keeps: no reader, so the bridge ends. */
export class BridgeOverloaded extends Data.TaggedError("BridgeOverloaded")<
  Record<never, never>
> {}

export type SubscribeFrame = Extract<
  BridgeClientFrame,
  { readonly type: "subscribe" }
>;

/** Opens the Node's frames for a subscribe envelope, or says why it cannot. */
export type StreamAttach = (
  envelope: Record<string, unknown>,
) => Effect.Effect<
  Stream.Stream<SessionAttachFrame, MaiaClientError>,
  MaiaClientError
>;

export type StreamSession = {
  readonly attach: StreamAttach;
  readonly fibers: FiberSet.FiberSet<unknown, never>;
  readonly output: Queue.Queue<string, Cause.Done>;
  /** The monotonic time in milliseconds when the writer last finished a frame or began one, so a wait can tell a slow reader from a stopped one. */
  readonly progress: { readonly at: number };
  /** Room for the replies the reader hands aside, so a refusal never blocks it. */
  readonly refusals: Semaphore.Semaphore;
  /** The open streams by message ID, each with the signal that stops it. */
  readonly streams: Map<string, Deferred.Deferred<boolean>>;
};

type Ending = "completed" | "lost" | "unsubscribed" | { readonly code: string };

/** What one stream needs to run: its IDs, its subscribe envelope and its stop signal. */
type Ticket = {
  readonly cancel: Deferred.Deferred<boolean>;
  readonly envelope: Record<string, unknown>;
  readonly messageId: string;
};

type Reading = {
  readonly cancel: Deferred.Deferred<boolean>;
  readonly terminal: Ref.Ref<boolean>;
};

type Buffer = Queue.Queue<SessionAttachFrame, Cause.Done | Ending>;

/** A transport loss is `lost`, which the client retries; any other cause keeps its code. */
const failureOf = (failure: "lost" | MaiaClientError): Ending =>
  failure === "lost" || failure.code === "transport_failure"
    ? "lost"
    : { code: failure.code };

const send = (session: StreamSession, frame: BridgeServerFrame) =>
  Queue.offer(session.output, encodeFrame(frame));

/** How long the writer may go without progress before the reader calls the client a stalled reader. */
const REFUSAL_WINDOW = Duration.seconds(10);

/** The monotonic time in milliseconds, which a correction of the wall clock does not move. */
export const monotonicMillis: Effect.Effect<number> = Effect.clockWith(
  (clock) =>
    Effect.map(clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n)),
);

/** The time left before the writer has gone a whole window without progress. */
const untilStalled = (session: StreamSession): Effect.Effect<number> =>
  Effect.map(
    monotonicMillis,
    (now) => session.progress.at + Duration.toMillis(REFUSAL_WINDOW) - now,
  );

/**
 * Waits for a free permit until the writer has gone a window without
 * progress. When that deadline comes and the writer has moved since, the wait
 * runs on to the new deadline, not a whole fresh window.
 */
const awaitRoom = (
  session: StreamSession,
): Effect.Effect<void, BridgeOverloaded> =>
  untilStalled(session).pipe(
    Effect.flatMap((left) =>
      session.refusals.take(1).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(Math.max(left, 0)),
          orElse: () =>
            untilStalled(session).pipe(
              Effect.flatMap((rest) =>
                rest > 0
                  ? awaitRoom(session)
                  : Effect.fail(new BridgeOverloaded()),
              ),
            ),
        }),
      ),
    ),
  );

/**
 * Writes a reply on its own fiber, so a full output does not hold the reader
 * beyond a window. If the writer makes no progress for a whole window, the
 * client is not reading, so the bridge fails closed and ends. End of input
 * waits for the reader, so it waits until the writer finishes the waiting replies or
 * a window passes with no output progress.
 */
export const replyAside = (
  session: StreamSession,
  frame: BridgeServerFrame,
): Effect.Effect<void, BridgeOverloaded> =>
  awaitRoom(session).pipe(
    Effect.andThen(
      FiberSet.run(
        session.fibers,
        send(session, frame).pipe(Effect.ensuring(session.refusals.release(1))),
      ),
    ),
    Effect.asVoid,
  );

const endFrame = (messageId: string, ending: Ending): BridgeServerFrame =>
  typeof ending === "string"
    ? { messageId, reason: ending, type: "end" }
    : { code: ending.code, messageId, reason: "failure", type: "end" };

/**
 * Why a subscribe cannot open, as a failure code. A coordinator's mark is
 * refused here: the Node's observation socket has no coordinator gate, and
 * `session.attach` is no coordinator tool, so the bridge fails closed.
 */
const refusal = (
  session: StreamSession,
  { envelope, principal }: SubscribeFrame,
): string | undefined => {
  if (principal !== undefined) return "role_denied";
  if (envelope.operationId !== "session.attach") return "stream_unsupported";
  if (session.streams.has(String(envelope.messageId))) return "invalid_request";
  return session.streams.size >= MAX_BRIDGE_STREAMS ? "saturated" : undefined;
};

/**
 * Reads the Node's frames into the buffer. Whatever stops the read ends the
 * buffer for a reason: a terminal frame is `completed`, a stop request
 * `unsubscribed`, and anything else (a full buffer, a dropped socket, an end
 * without a terminal frame) `lost`.
 */
const fill = (
  frames: Stream.Stream<SessionAttachFrame, MaiaClientError>,
  buffer: Buffer,
  { cancel, terminal }: Reading,
) =>
  frames.pipe(
    Stream.interruptWhen(Deferred.await(cancel)),
    Stream.takeUntil((frame) => frame.terminal),
    Stream.runForEach((frame) =>
      Queue.offer(buffer, frame).pipe(
        Effect.flatMap((accepted) =>
          accepted
            ? Ref.set(terminal, frame.terminal)
            : Effect.fail("lost" as const),
        ),
      ),
    ),
    Effect.result,
    Effect.flatMap((read) =>
      Effect.all([Deferred.isDone(cancel), Ref.get(terminal)]).pipe(
        Effect.flatMap(([stopped, finished]) => {
          if (read._tag === "Failure")
            return Queue.fail(buffer, failureOf(read.failure));
          if (stopped) return Queue.fail(buffer, "unsubscribed");
          return finished ? Queue.end(buffer) : Queue.fail(buffer, "lost");
        }),
      ),
    ),
  );

/** Sends the buffered frames as items and returns how the stream ended. */
const drain = (
  session: StreamSession,
  messageId: string,
  buffer: Buffer,
): Effect.Effect<Ending> =>
  Stream.fromQueue(buffer).pipe(
    Stream.runForEach((frame) =>
      send(session, { frame: { ...frame }, messageId, type: "item" }),
    ),
    Effect.as<Ending>("completed"),
    Effect.catch((error) => Effect.succeed<Ending>(error)),
  );

const open = (
  session: StreamSession,
  { cancel, envelope, messageId }: Ticket,
): Effect.Effect<Ending> =>
  Effect.gen(function* () {
    const opened = yield* Effect.result(session.attach(envelope));
    if (opened._tag === "Failure") return { code: opened.failure.code };
    const buffer = yield* Queue.make<SessionAttachFrame, Cause.Done | Ending>({
      capacity: MAX_QUEUED_FRAMES,
      strategy: "dropping",
    });
    const terminal = yield* Ref.make(false);
    yield* Effect.forkScoped(
      fill(opened.success, buffer, { cancel, terminal }),
    );
    return yield* drain(session, messageId, buffer);
  }).pipe(Effect.scoped);

/**
 * One stream on its own fiber. It holds its slot until its `end` frame is
 * written, or the bridge drops it, so a stalled reader of standard output
 * cannot pile up endings beyond the cap. Leaving the fiber closes the Node's
 * socket.
 */
const serve = (session: StreamSession, ticket: Ticket) =>
  open(session, ticket).pipe(
    Effect.flatMap((ending) =>
      send(session, endFrame(ticket.messageId, ending)),
    ),
    Effect.ensuring(
      Effect.sync(() => session.streams.delete(ticket.messageId)),
    ),
  );

/**
 * Opens a stream on its own fiber, separate from the request permits, or
 * answers `end failure` aside, without waiting for room in the output.
 */
export const handleSubscribe = (
  session: StreamSession,
  frame: SubscribeFrame,
): Effect.Effect<void, BridgeOverloaded> => {
  const messageId = String(frame.envelope.messageId);
  const code = refusal(session, frame);
  if (code !== undefined)
    return replyAside(session, endFrame(messageId, { code }));
  return Deferred.make<boolean>().pipe(
    Effect.flatMap((cancel) => {
      session.streams.set(messageId, cancel);
      return FiberSet.run(
        session.fibers,
        serve(session, { cancel, envelope: frame.envelope, messageId }),
      );
    }),
    Effect.asVoid,
  );
};

const stopStream = (cancel: Deferred.Deferred<boolean> | undefined) =>
  cancel === undefined
    ? Effect.void
    : Deferred.succeed(cancel, true).pipe(Effect.asVoid);

/** Stops one stream; an unknown ID needs no action, as the stream may have ended. */
export const handleUnsubscribe = (
  session: StreamSession,
  messageId: string,
): Effect.Effect<void> => stopStream(session.streams.get(messageId));

/** Stops every stream, as the client's input ends. */
export const stopStreams = (session: StreamSession): Effect.Effect<void> =>
  Effect.forEach([...session.streams.values()], stopStream, { discard: true });
