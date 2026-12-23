import type { NodeChange, StreamRelay } from "@maiaos/sdk";
import {
  Duration,
  Effect,
  Queue,
  Ref,
  Schedule,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import type { Tries } from "../../link-state";

import { pageShown } from "./page";

/**
 * How often a read that follows the Node's changes still reads on its own,
 * while the change stream delivers: the net for a change the stream missed.
 */
export const SAFETY_EVERY = "30 seconds";

/**
 * The wait that gathers a burst of changes into one read: a change shows
 * within about this long, and one read follows a stream of changes at most
 * once per this long plus the read itself.
 */
export const CHANGE_SETTLE = "500 millis";

/** The wait before the page opens a stream that failed again; each next wait doubles, up to `RETRY_MOST`. */
export const RETRY_FIRST = "1 second";

/** The longest wait between two tries of a stream that keeps failing. */
export const RETRY_MOST = "30 seconds";

/**
 * How long the Node changes' stream waits for the Node's instance before it
 * tries again: a shell call that a page cache restore lost never answers,
 * and the stream must not wait on it for good.
 */
export const INSTANCE_READ_DEADLINE = "10 seconds";

/** The wait after the `attempt`-th failed try in a row: `RETRY_FIRST`, doubling each try, up to `RETRY_MOST`. */
export const retryWaitOf = (attempt: number): Duration.Duration =>
  Duration.millis(
    Math.min(
      Duration.toMillis(RETRY_FIRST) * 2 ** Math.max(0, attempt - 1),
      Duration.toMillis(RETRY_MOST),
    ),
  );

/** Tries that wait `retryWaitOf` and tell no one. */
export const quietTries: Tries = {
  delivered: Effect.void,
  stopped: Effect.void,
  wait: (_attempt, wait) => Effect.sleep(wait),
};

/**
 * The wait between two polls of a Node no stream carries changes from (a
 * remote Node in the shell), shown or hidden: a change there shows within
 * about this long plus the instance read and the read, as SYNC-HIDDEN asks
 * (p95 5 s).
 */
export const UNSTREAMED_EVERY = "3 seconds";

const RETRY = Schedule.min([
  Schedule.exponential(RETRY_FIRST),
  Schedule.spaced(RETRY_MOST),
]);

/** One signal that wakes a read. */
export type Wake = "wake";

const WAKE: Wake = "wake";

/** The records a read shows: their record types, or every change when it names none. */
export type Interest = { readonly types?: readonly string[] };

/** Whether a stream delivers now: up at its frames, down at a close or a failure. */
export type Link = SubscriptionRef.SubscriptionRef<boolean>;

export const makeLink = (): Link => Effect.runSync(SubscriptionRef.make(false));

/** A relay that sets `link` at each event of its socket: up at a frame (the Node's heartbeats too), down at a close. */
export const watchedRelay =
  <TSubscribe>(
    relay: StreamRelay<TSubscribe>,
    link: Link,
  ): StreamRelay<TSubscribe> =>
  (subscribe, onEvent) =>
    relay(subscribe, (event) => {
      Effect.runSync(SubscriptionRef.set(link, event.kind === "frame"));
      onEvent(event);
    });

/** Whether a change concerns a read: a resync concerns every read. */
export const concerns =
  ({ types }: Interest) =>
  (change: NodeChange): boolean =>
    change.kind === "resync" ||
    types === undefined ||
    change.aggregateTypes.some((type) => types.includes(type));

/**
 * Gathers a burst of signals into one: the first waits `CHANGE_SETTLE`,
 * every signal meanwhile joins it, and the signals that land while the
 * consumer still reads leave one more behind, never a queue. With `gap`,
 * two wakes stand at least that far apart, and the first comes no sooner
 * than `gap` after the stream opens (the read that opened the page counts),
 * so a costly read never runs more often than it polled before the stream.
 */
export const settled = <TContext>(
  signals: Stream.Stream<unknown, never, TContext>,
  gap: Duration.Input = "0 millis",
): Stream.Stream<Wake, never, TContext> =>
  Stream.callback<Wake, never, TContext>(
    (out) =>
      Effect.gen(function* () {
        const pending = yield* Queue.sliding<Wake>(1);
        yield* Effect.forkScoped(
          Stream.runForEach(signals, () => Queue.offer(pending, WAKE)),
        );
        yield* Effect.forkScoped(
          Effect.sleep(gap).pipe(
            Effect.andThen(
              Effect.forever(
                Queue.take(pending).pipe(
                  Effect.andThen(Effect.sleep(CHANGE_SETTLE)),
                  Effect.andThen(Queue.clear(pending)),
                  Effect.andThen(Queue.offer(out, WAKE)),
                  Effect.andThen(Effect.sleep(gap)),
                ),
              ),
            ),
          ),
        );
      }),
    { bufferSize: 1, strategy: "sliding" },
  );

/** One tick every `every` while `on` holds, the first `every` after it turns on; none while it does not. */
export const ticksWhile = (
  on: Stream.Stream<boolean>,
  every: Duration.Input,
): Stream.Stream<Wake> =>
  on.pipe(
    Stream.changes,
    Stream.switchMap((ticking) =>
      ticking
        ? Stream.fromSchedule(Schedule.spaced(every)).pipe(Stream.as(WAKE))
        : Stream.empty,
    ),
  );

/**
 * One tick every `fallback` while `up` says the stream is down and the page
 * shows; none while it delivers or the page hides: a hidden page polls
 * nothing, and its reads' safety pass reads once it shows again.
 */
export const whileDown = (
  up: Stream.Stream<boolean>,
  fallback: Duration.Input,
): Stream.Stream<Wake> =>
  ticksWhile(
    Stream.zipLatest(up, pageShown).pipe(
      Stream.map(([isUp, isShown]) => !isUp && isShown),
    ),
    fallback,
  );

/**
 * The failures in a row of a kept stream: each failed try counts one, and
 * the link coming up (a frame, a heartbeat or an element) clears them and
 * tells `tries` the stream delivers.
 */
const failuresOf = (link: Link, tries: Tries) =>
  Ref.make(0).pipe(
    Effect.map((failures) => ({
      cleared: SubscriptionRef.changes(link).pipe(
        Stream.changes,
        Stream.filter(Boolean),
        Stream.tap(() =>
          Ref.set(failures, 0).pipe(Effect.andThen(tries.delivered)),
        ),
        Stream.drain,
      ),
      failed: (error: unknown) =>
        Ref.updateAndGet(failures, (count) => count + 1).pipe(
          Effect.flatMap((count) =>
            tries.wait(count, retryWaitOf(count), error),
          ),
        ),
    })),
  );

/**
 * The wakes of a Node no stream carries changes from: one `UNSTREAMED_EVERY`
 * after the last, shown or hidden, each once the Node answers its instance
 * read. While it does not answer, the read tries again with the stream's
 * backoff and wakes nothing, so a Node that is unreachable pauses the reads,
 * and the first answer after it wakes them.
 */
export const polledOf = (
  instanceId: Effect.Effect<string, unknown>,
): Stream.Stream<Wake> =>
  Stream.fromSchedule(Schedule.spaced(UNSTREAMED_EVERY)).pipe(
    Stream.mapEffect(() =>
      instanceId.pipe(
        Effect.timeout(INSTANCE_READ_DEADLINE),
        Effect.retry(RETRY),
        Effect.orDie,
        Effect.as(WAKE),
      ),
    ),
  );

/**
 * A stream kept open: up at each element, down at a failure of any kind,
 * tried again once `tries` waited; down once it stops. The retries never
 * end, so no failure passes `Stream.ignore`.
 */
export const kept = <TValue>(
  stream: Stream.Stream<TValue, unknown>,
  link: Link,
  tries: Tries = quietTries,
): Stream.Stream<TValue> =>
  Stream.unwrap(
    failuresOf(link, tries).pipe(
      Effect.map(({ cleared, failed }) =>
        stream.pipe(
          Stream.tap(() => SubscriptionRef.set(link, true)),
          Stream.tapError(() => SubscriptionRef.set(link, false)),
          Stream.retry(
            Schedule.forever.pipe(Schedule.tap(({ input }) => failed(input))),
          ),
          Stream.ignore,
          Stream.merge(cleared, { haltStrategy: "left" }),
          Stream.ensuring(
            SubscriptionRef.set(link, false).pipe(
              Effect.andThen(tries.stopped),
            ),
          ),
        ),
      ),
    ),
  );

/** The stream while the page holds a sign-in; nothing while it has none. */
export const whileSignedIn = <TValue>(
  signedIn: Stream.Stream<boolean>,
  stream: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  signedIn.pipe(
    Stream.changes,
    Stream.switchMap((on) => (on ? stream : Stream.empty)),
  );

/** `stream` shared by every subscriber: it opens with the first and closes after the last. */
export const sharedOf = <TValue>(
  stream: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  Effect.runSync(
    Stream.share(stream, { capacity: "unbounded" }).pipe(
      Effect.provideService(Scope.Scope, Effect.runSync(Scope.make())),
    ),
  );
