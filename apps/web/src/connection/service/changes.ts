import type { NodeChange, StreamRelay } from "@maiaos/sdk";
import type { NodeChangeSource } from "@maiaos/sdk/browser/effect";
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

import type { Tries } from "../link-state";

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

/**
 * The page's change signals, which a live read takes as its `wake`. One
 * socket per tab carries the Node's changes; each Session a page follows
 * has its own. While a stream is down, the wake ticks at the read's old
 * interval instead, so the screen keeps working and shows no error.
 */
export type ChangeFeed = {
  /** Each change of the records `interest` names and each resync, settled; every `fallback` while the stream is down. */
  readonly wakeOf: (
    interest: Interest,
    fallback: Duration.Input,
  ) => Stream.Stream<Wake>;
  /** Each new item of one Session's transcript, settled; every `fallback` while its stream is down. */
  readonly wakeOfSession: (
    sessionId: string,
    fallback: Duration.Input,
  ) => Stream.Stream<Wake>;
};

/** What the feed runs on: the source, the sign-in, the Node's instance and the reads it makes fresh. */
export type FeedInput = {
  /** Forgets the answers the read gate holds, so a read a change woke asks the Node. */
  readonly forget: Effect.Effect<void>;
  /** The instance the Node runs now: a restart gives a new one, and its stream follows it. */
  readonly instanceId: Effect.Effect<string, unknown>;
  /** The Node changes' link; its relay may set it too (`watchedRelay`). */
  readonly link: Link;
  /** Each time the page comes back from the page cache; `pageRestores` when absent. */
  readonly restored?: Stream.Stream<unknown>;
  /** True while the page holds a sign-in: no stream opens before, or stays open after. */
  readonly signedIn: Stream.Stream<boolean>;
  readonly source: NodeChangeSource;
  /**
   * False for a Node whose changes no stream carries (a remote Node in the
   * shell): every read wakes on one poll, `UNSTREAMED_EVERY` apart, shown
   * or hidden, while the Node answers. Streams by default.
   */
  readonly streams?: boolean;
  /** The Node changes' tries: how they wait, and who hears of them; `quietTries` when absent. */
  readonly tries?: Tries;
};

/**
 * Each time a page comes back from the page cache (`pageshow` with
 * `persisted`, after Back or Forward): the page runs on with the state it
 * had, but the browser or the shell's page release closed the streams it
 * held while it slept. A first load's `pageshow` is not one.
 */
export const restoresOf = (target: EventTarget): Stream.Stream<unknown> =>
  Stream.fromEventListener<PageTransitionEvent>(target, "pageshow").pipe(
    Stream.filter((event) => event.persisted),
  );

/** This window's restores from the page cache; none without a window. */
export const pageRestores: Stream.Stream<unknown> = Stream.suspend(() =>
  typeof window === "undefined" ? Stream.empty : restoresOf(window),
);

/** Whether `target`'s page shows on screen: now, then at each `visibilitychange`. */
const shownOf = (
  target: EventTarget & { readonly visibilityState: string },
): Stream.Stream<boolean> => {
  const now = () => target.visibilityState === "visible";
  return Stream.concat(
    Stream.sync(now),
    Stream.fromEventListener(target, "visibilitychange").pipe(Stream.map(now)),
  );
};

/** Whether this page shows on screen; always shown without a document. */
export const pageShown: Stream.Stream<boolean> = Stream.suspend(() =>
  typeof document === "undefined"
    ? Stream.concat(Stream.make(true), Stream.never)
    : shownOf(document),
);

/**
 * `open` at once, and fresh again at each restore from the page cache: the
 * restore ends what was open, delivering or not, and opens one new
 * subscription, so a restored page holds one per stream, never none or two.
 */
const eachVisit = <TValue>(
  restored: Stream.Stream<unknown>,
  open: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  Stream.concat(Stream.make(true), restored).pipe(Stream.switchMap(() => open));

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
const whileDown = (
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
const polledOf = (instanceId: FeedInput["instanceId"]): Stream.Stream<Wake> =>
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
const kept = <TValue>(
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
const whileSignedIn = <TValue>(
  signedIn: Stream.Stream<boolean>,
  stream: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  signedIn.pipe(
    Stream.changes,
    Stream.switchMap((on) => (on ? stream : Stream.empty)),
  );

/**
 * The Node's changes as one stream every read shares: it opens with the
 * first read that follows it and closes after the last. The page's one
 * connection lives as long as the page, so its scope never closes.
 */
/** `stream` shared by every subscriber: it opens with the first and closes after the last. */
const sharedOf = <TValue>(
  stream: Stream.Stream<TValue>,
): Stream.Stream<TValue> =>
  Effect.runSync(
    Stream.share(stream, { capacity: "unbounded" }).pipe(
      Effect.provideService(Scope.Scope, Effect.runSync(Scope.make())),
    ),
  );

const sharedChanges = (input: FeedInput): Stream.Stream<NodeChange> => {
  const changes = whileSignedIn(
    input.signedIn,
    eachVisit(
      input.restored ?? pageRestores,
      kept(
        Stream.unwrap(
          input.instanceId.pipe(
            Effect.timeout(INSTANCE_READ_DEADLINE),
            Effect.map(input.source.watchNodeChanges),
          ),
        ),
        input.link,
        input.tries,
      ),
    ),
  );
  return sharedOf(changes);
};

/**
 * One poll for every read of a Node no stream carries changes from, while
 * the page holds a sign-in: one instance read and one forget per wake,
 * whatever the count of reads.
 */
const sharedPoll = (input: FeedInput): Stream.Stream<Wake> =>
  sharedOf(
    whileSignedIn(
      input.signedIn,
      polledOf(input.instanceId).pipe(Stream.tap(() => input.forget)),
    ),
  );

/** One Session's stream, kept open while the page holds a sign-in and opened fresh at each restore. */
const sessionStreamOf = (
  input: FeedInput,
  sessionId: string,
  link: Link,
): Stream.Stream<unknown> =>
  whileSignedIn(
    input.signedIn,
    eachVisit(
      input.restored ?? pageRestores,
      kept(input.source.watchSession(sessionId), link),
    ),
  );

/**
 * One Session's wake: its own stream, which ticks while it or the Node
 * changes' socket is down. It keeps the shared stream open meanwhile, whose
 * socket says whether sockets reach the Node at all.
 */
const sessionWakeOf = (
  input: FeedInput,
  shared: Stream.Stream<NodeChange>,
  fresh: (
    signals: Stream.Stream<unknown>,
    gap?: Duration.Input,
  ) => Stream.Stream<Wake>,
): ChangeFeed["wakeOfSession"] => {
  // A transcript read goes through the Session's vendor: never more often than `fallback`.
  const watched = (sessionId: string, link: Link, fallback: Duration.Input) =>
    fresh(sessionStreamOf(input, sessionId, link), fallback);
  return (sessionId, fallback) =>
    Stream.unwrap(
      SubscriptionRef.make(false).pipe(
        Effect.map((link) =>
          Stream.mergeAll(
            [watched(sessionId, link, fallback), Stream.drain(shared)],
            {
              concurrency: "unbounded",
            },
          ).pipe(Stream.merge(whileDown(bothUp(link, input.link), fallback))),
        ),
      ),
    );
};

/** Up while both links are up. */
const bothUp = (one: Link, other: Link): Stream.Stream<boolean> =>
  Stream.zipLatest(
    SubscriptionRef.changes(one),
    SubscriptionRef.changes(other),
  ).pipe(Stream.map(([first, second]) => first && second));

/**
 * The page's change feed. Each signal a read takes forgets the read gate's
 * answers first, so the read it wakes asks the Node and not the gate.
 */
export const makeChangeFeed = (input: FeedInput): ChangeFeed => {
  if (input.streams === false) {
    // No stream to open: every read wakes on one poll, shown or hidden.
    const polled = sharedPoll(input);
    return { wakeOf: () => polled, wakeOfSession: () => polled };
  }
  const shared = sharedChanges(input);
  const fresh = (signals: Stream.Stream<unknown>, gap?: Duration.Input) =>
    settled(signals, gap).pipe(Stream.tap(() => input.forget));
  return {
    wakeOf: (interest, fallback) =>
      Stream.merge(
        fresh(shared.pipe(Stream.filter(concerns(interest)))),
        whileDown(SubscriptionRef.changes(input.link), fallback),
      ),
    wakeOfSession: sessionWakeOf(input, shared, fresh),
  };
};
