import type { NodeChange } from "@maiaos/sdk";
import type { NodeChangeSource } from "@maiaos/sdk/browser/effect";
import { type Duration, Effect, Stream, SubscriptionRef } from "effect";

import type { Tries } from "../../link-state";

import { eachVisit, pageRestores } from "./page";
import {
  concerns,
  INSTANCE_READ_DEADLINE,
  type Interest,
  kept,
  type Link,
  polledOf,
  settled,
  sharedOf,
  type Wake,
  whileDown,
  whileSignedIn,
} from "./streams";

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
 * The Node's changes as one stream every read shares: it opens with the
 * first read that follows it and closes after the last. The page's one
 * connection lives as long as the page, so its scope never closes.
 */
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
