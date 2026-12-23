import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaClientErrorCode,
  type MaiaTransport,
  type NodeChange,
  type SessionWatchItem,
} from "@maiaos/sdk";
import type { NodeChangeSource } from "@maiaos/sdk/browser/effect";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  PubSub,
  Queue,
  Ref,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readsOf, stepOf } from "../../host";
import type { Tries } from "../link-state";

import {
  CHANGE_SETTLE,
  INSTANCE_READ_DEADLINE,
  type Interest,
  makeChangeFeed,
  makeLink,
  restoresOf,
  RETRY_FIRST,
  retryWaitOf,
  SAFETY_EVERY,
} from "./changes";
import { makeReadGate, READS_AT_ONCE } from "./gate";

/** The interval a read polled at before the stream, which it falls back to. */
const FALLBACK = "10 seconds";

const recordsOf = (type: string): NodeChange => ({
  aggregateTypes: [type],
  changed: [{ id: `${type}_one`, revision: "1", type }],
  kind: "records",
});

const burstOf = (count: number): readonly NodeChange[] =>
  Array.from({ length: count }, () => recordsOf("session"));

type Subscription = Queue.Queue<NodeChange, MaiaClientError>;

const failureOf = (code: MaiaClientErrorCode) =>
  new MaiaClientError(code, "The fake stream failed.");

/** Lets the shared stream's own fiber run: it waits on the scheduler, not on the test clock. */
const idle = TestClock.withLive(Effect.sleep("10 millis"));

/** Moves the test clock on, with the fibers settled before and after. */
const pass = (duration: Duration.Input) =>
  idle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(idle));

/**
 * A Node's change source a test drives: `push` sends a change on the open
 * subscription, `drop` fails it with a code, and the next `refused`
 * subscriptions fail at once with that code before one opens again.
 */
const fakeSource = Effect.gen(function* () {
  const current = yield* Ref.make(Option.none<Subscription>());
  const refusals = yield* Ref.make<{
    readonly code: MaiaClientErrorCode;
    readonly left: number;
  }>({ code: "transport_failure", left: 0 });
  const opened = yield* Ref.make(0);
  const subscribe = Effect.gen(function* () {
    yield* Ref.update(opened, (count) => count + 1);
    const refusal = yield* Ref.get(refusals);
    if (refusal.left > 0) {
      yield* Ref.set(refusals, { ...refusal, left: refusal.left - 1 });
      return Stream.fail(failureOf(refusal.code));
    }
    const queue = yield* Queue.unbounded<NodeChange, MaiaClientError>();
    yield* Ref.set(current, Option.some(queue));
    return Stream.fromQueue(queue);
  });
  const sessionItems = yield* Queue.unbounded<SessionWatchItem>();
  const source: NodeChangeSource = {
    watchNodeChanges: () => Stream.unwrap(subscribe),
    watchSession: () => Stream.fromQueue(sessionItems),
  };
  // The shared stream subscribes on its own fiber: wait for it, on the scheduler.
  const open: Effect.Effect<Subscription> = Ref.get(current).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.yieldNow.pipe(Effect.andThen(Effect.suspend(() => open))),
        onSome: (queue) => Effect.succeed(queue),
      }),
    ),
  );
  return {
    drop: (code: MaiaClientErrorCode, refused: number) =>
      Effect.gen(function* () {
        yield* Ref.set(refusals, { code, left: refused });
        const queue = yield* open;
        yield* Ref.set(current, Option.none());
        yield* Queue.fail(queue, failureOf(code));
      }),
    opened: Ref.get(opened),
    push: (changes: readonly NodeChange[]) =>
      open.pipe(Effect.flatMap((queue) => Queue.offerAll(queue, changes))),
    /** Sends one item on the Session's stream, as a running turn does. */
    pushSessionItem: Queue.offer(sessionItems, { kind: "resync" }),
    source,
  };
});

/** A signed-in page's feed over the fake source, and the count of forgets of the read gate. */
const feedOf = (forget: Effect.Effect<void> = Effect.void, tries?: Tries) =>
  Effect.gen(function* () {
    const fake = yield* fakeSource;
    const forgets = yield* Ref.make(0);
    const feed = makeChangeFeed({
      forget: Ref.update(forgets, (count) => count + 1).pipe(
        Effect.andThen(forget),
      ),
      instanceId: Effect.succeed("instance_one"),
      link: makeLink(),
      signedIn: Stream.concat(Stream.make(true), Stream.never),
      source: fake.source,
      ...(tries === undefined ? {} : { tries }),
    });
    return { fake, feed, forgets: Ref.get(forgets) };
  });

/** A live read that follows `interest`, counting its reads, as `followChanges` paces one. */
const follow = (
  feed: Effect.Success<ReturnType<typeof feedOf>>["feed"],
  interest: Interest,
) =>
  Effect.gen(function* () {
    const reads = yield* Ref.make(0);
    const fiber = yield* Effect.forkChild(
      readsOf(
        Ref.update(reads, (count) => count + 1),
        { every: SAFETY_EVERY, wake: feed.wakeOf(interest, FALLBACK) },
      ),
    );
    // Let the read open the shared stream before the test moves.
    yield* idle;
    return { fiber, reads: Ref.get(reads) };
  });

const onTestClock = <TValue, TError>(program: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

describe("a live read over the change feed", () => {
  it("reads once for a burst of changes it follows, forgetting the gate's answers first", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed, forgets } = yield* feedOf();
        const read = yield* follow(feed, { types: ["session"] });
        expect(yield* read.reads).toBe(1);
        yield* fake.push(burstOf(20));
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(2);
        expect(yield* forgets).toBe(1);
        yield* pass("5 seconds");
        expect(yield* read.reads).toBe(2);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });

  it("does not read for a change of records it does not follow, and reads for a resync", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* follow(feed, { types: ["session"] });
        yield* fake.push([recordsOf("terminal"), recordsOf("routine")]);
        yield* pass("5 seconds");
        expect(yield* read.reads).toBe(1);
        yield* fake.push([{ kind: "resync" }]);
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(2);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });

  it("still reads every SAFETY_EVERY while the stream delivers, and not at the old interval", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* follow(feed, {});
        yield* fake.push([recordsOf("node")]);
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(2);
        yield* pass("20 seconds");
        expect(yield* read.reads).toBe(2);
        yield* pass("10 seconds");
        expect(yield* read.reads).toBe(3);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });

  // The browser source fails with its relay's own code (an invalid ticket is
  // `invalid_response`); the fallback holds for any code.
  it.each<MaiaClientErrorCode>(["transport_failure", "invalid_response"])(
    "falls back to the old interval when the stream fails with %s, and leaves it once the stream delivers again",
    async (code) => {
      await onTestClock(
        Effect.gen(function* () {
          const { fake, feed } = yield* feedOf();
          const read = yield* follow(feed, {});
          yield* fake.push([recordsOf("session")]);
          yield* pass(CHANGE_SETTLE);
          expect(yield* read.reads).toBe(2);
          // Two more tries fail at once with the same code, before one opens (backoff 1 s, 2 s, 4 s).
          yield* fake.drop(code, 2);
          yield* pass(FALLBACK);
          expect(yield* read.reads).toBe(3);
          yield* pass(FALLBACK);
          expect(yield* read.reads).toBe(4);
          expect(yield* fake.opened).toBe(4);
          yield* fake.push([recordsOf("session")]);
          yield* pass(CHANGE_SETTLE);
          expect(yield* read.reads).toBe(5);
          // Up again: no tick at the old interval (the safety poll is due at 30 s).
          yield* pass("8 seconds");
          expect(yield* read.reads).toBe(5);
          yield* Fiber.interrupt(read.fiber);
        }),
      );
    },
  );
});

describe("the Node changes' tries", () => {
  it("tells each failed try in a row with its attempt, waits its backoff, and starts over once the stream delivers again", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const told: string[] = [];
        const tell = (line: string) =>
          Effect.sync(() => {
            told.push(line);
          });
        const tries: Tries = {
          delivered: tell("delivered"),
          stopped: tell("stopped"),
          wait: (attempt, wait) =>
            tell(`wait ${String(attempt)}`).pipe(
              Effect.andThen(Effect.sleep(wait)),
            ),
        };
        const { fake, feed } = yield* feedOf(Effect.void, tries);
        const read = yield* follow(feed, {});
        yield* fake.push([recordsOf("session")]);
        yield* pass(CHANGE_SETTLE);
        yield* fake.drop("transport_failure", 2);
        yield* pass("1 second");
        yield* pass("2 seconds");
        expect(yield* fake.opened).toBe(3);
        yield* pass("4 seconds");
        expect(yield* fake.opened).toBe(4);
        yield* fake.push([recordsOf("session")]);
        yield* idle;
        yield* fake.drop("transport_failure", 0);
        yield* idle;
        expect(told).toEqual([
          "delivered",
          "wait 1",
          "wait 2",
          "wait 3",
          "delivered",
          "wait 1",
        ]);
        yield* Fiber.interrupt(read.fiber);
        yield* idle;
        expect(told.at(-1)).toBe("stopped");
      }),
    );
  });

  it("waits RETRY_FIRST, doubling each try, up to RETRY_MOST", () => {
    expect(
      [1, 2, 3, 5, 6, 9].map((attempt) =>
        Duration.toMillis(retryWaitOf(attempt)),
      ),
    ).toEqual([1000, 2000, 4000, 16_000, 30_000, 30_000]);
  });
});

/** A stand-in document the test hides and shows: the feed and the reads both look at it. */
const hiddenPage = () => {
  const page = Object.assign(new EventTarget(), {
    visibilityState: "hidden",
  });
  vi.stubGlobal("document", page);
  return {
    show: () => {
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
    },
  };
};

// SYNC-HIDDEN: a hidden or minimized window keeps the Node's state as it
// changes, and still polls nothing while nothing changes.
describe("a live read on a hidden page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads for a change it follows within the settle, as a shown page does", async () => {
    hiddenPage();
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* follow(feed, {});
        expect(yield* read.reads).toBe(1);
        yield* fake.push([recordsOf("session")]);
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(2);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });

  it("does not tick at the old interval while its stream is down, and reads once it shows again", async () => {
    const page = hiddenPage();
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* follow(feed, {});
        // Every later try fails at once: the stream stays down.
        yield* fake.drop("transport_failure", 1000);
        yield* pass(FALLBACK);
        yield* pass(FALLBACK);
        yield* pass(FALLBACK);
        expect(yield* read.reads).toBe(1);
        // The safety pass came due while hidden: it reads as the page shows.
        page.show();
        yield* idle;
        expect(yield* read.reads).toBe(2);
        yield* pass(FALLBACK);
        expect(yield* read.reads).toBe(3);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });
});

/** The Node's interval with no stream to carry its changes, as `UNSTREAMED_EVERY` sets it. */
const UNSTREAMED = "3 seconds";

/**
 * A feed for a Node whose changes no stream carries, as the shell builds one
 * for a remote Node: every subscription fails at once, and the instance read
 * answers while `up` holds. It counts the instance reads and the forgets.
 */
const unstreamedFeedOf = (answering: boolean) =>
  Effect.gen(function* () {
    const up = yield* Ref.make(answering);
    const asked = yield* Ref.make(0);
    const forgets = yield* Ref.make(0);
    const feed = makeChangeFeed({
      forget: Ref.update(forgets, (count) => count + 1),
      instanceId: Ref.update(asked, (count) => count + 1).pipe(
        Effect.andThen(Ref.get(up)),
        Effect.flatMap((answers) =>
          answers
            ? Effect.succeed("instance_one")
            : Effect.fail(failureOf("transport_failure")),
        ),
      ),
      link: makeLink(),
      signedIn: Stream.concat(Stream.make(true), Stream.never),
      source: {
        watchNodeChanges: () => Stream.fail(failureOf("transport_failure")),
        watchSession: () => Stream.never,
      },
      streams: false,
    });
    return {
      answer: Ref.set(up, true),
      asked: Ref.get(asked),
      feed,
      forgets: Ref.get(forgets),
    };
  });

/** Moves the test clock on by `UNSTREAMED`, `count` times. */
const passTimes = (count: number) =>
  Effect.forEach(Array.from({ length: count }), () => pass(UNSTREAMED), {
    discard: true,
  });

// SYNC-HIDDEN, remote Node: the Desktop shell relays no change from a remote
// Node, so its pages poll it, and keep polling while a person hides the window.
describe("a live read of a Node no stream carries, on a hidden page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads again every few seconds while hidden, every read on one poll", async () => {
    hiddenPage();
    await onTestClock(
      Effect.gen(function* () {
        const node = yield* unstreamedFeedOf(true);
        const one = yield* follow(node.feed, {});
        const other = yield* follow(node.feed, { types: ["session"] });
        expect([yield* one.reads, yield* other.reads]).toEqual([1, 1]);
        yield* pass(UNSTREAMED);
        expect([yield* one.reads, yield* other.reads]).toEqual([2, 2]);
        yield* pass(UNSTREAMED);
        expect([yield* one.reads, yield* other.reads]).toEqual([3, 3]);
        // One instance read and one forget per poll, whatever the count of reads.
        expect([yield* node.asked, yield* node.forgets]).toEqual([2, 2]);
        yield* Fiber.interrupt(one.fiber);
        yield* Fiber.interrupt(other.fiber);
      }),
    );
  });

  it("reads nothing while the Node does not answer, asks it again on the backoff, and reads once it answers", async () => {
    hiddenPage();
    await onTestClock(
      Effect.gen(function* () {
        const node = yield* unstreamedFeedOf(false);
        const read = yield* follow(node.feed, {});
        yield* passTimes(10);
        expect(yield* read.reads).toBe(1);
        // The poll at 3 s, then 1, 2, 4 and 8 s after each failed try: not every 3 s.
        expect(yield* node.asked).toBe(5);
        expect(yield* node.forgets).toBe(0);
        yield* node.answer;
        // The next try, 16 s after the last (at 34 s), answers and wakes the read.
        yield* pass("4 seconds");
        expect(yield* read.reads).toBe(2);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });
});

/** How long a transcript waits before it reads again after a busy answer: its interval before the stream. */
const TRANSCRIPT_RETRY = "3 seconds";

/**
 * A transcript read over the feed, as `followSession` paces it: `answers`
 * says, read by read, whether the Node gave the transcript ("whole"), held
 * it back as busy ("busy") or failed the read ("failed").
 */
const transcriptRead = (
  wake: Stream.Stream<unknown>,
  answers: readonly ("busy" | "failed" | "whole")[] = [],
) =>
  Effect.gen(function* () {
    const reads = yield* Ref.make(0);
    const program = Ref.updateAndGet(reads, (count) => count + 1).pipe(
      Effect.flatMap((count) => {
        const answer = answers[count - 1] ?? "whole";
        return answer === "failed"
          ? Effect.fail("offline" as const)
          : Effect.succeed(answer === "busy" ? { fault: "busy" } : {});
      }),
    );
    const step = stepOf(
      program,
      () => {
        // The test reads the count of reads, not the held state.
      },
      {
        unsettled: ({ fault }: { readonly fault?: string }) =>
          fault !== undefined,
      },
    );
    const fiber = yield* Effect.forkChild(
      readsOf(step, {
        every: SAFETY_EVERY,
        retry: TRANSCRIPT_RETRY,
        wake,
      }),
    );
    yield* idle;
    return { fiber, reads: Ref.get(reads) };
  });

describe("a woken read the Node does not settle", () => {
  it.each(["busy", "failed"] as const)(
    "reads again at its old interval after a %s answer until one settles, then waits for changes",
    async (answer) => {
      await onTestClock(
        Effect.gen(function* () {
          const { fake, feed } = yield* feedOf();
          // The first read settles; the change's read and the first retry do not.
          const read = yield* transcriptRead(
            feed.wakeOf({}, TRANSCRIPT_RETRY),
            ["whole", answer, answer],
          );
          yield* fake.push([recordsOf("session")]);
          yield* pass(CHANGE_SETTLE);
          expect(yield* read.reads).toBe(2);
          // A change while the read waits to retry adds no read: the retry reads it.
          yield* fake.push([recordsOf("session")]);
          yield* pass("2900 millis");
          expect(yield* read.reads).toBe(2);
          yield* pass("100 millis");
          expect(yield* read.reads).toBe(3);
          yield* pass(TRANSCRIPT_RETRY);
          expect(yield* read.reads).toBe(4);
          // Settled: no more reads until a change or the safety poll (30 s after the first read).
          yield* pass("20 seconds");
          expect(yield* read.reads).toBe(4);
          yield* Fiber.interrupt(read.fiber);
        }),
      );
    },
  );
});

describe("a read the Node does not settle on a hidden page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads for each change while hidden, never on its retry clock, and retries once it shows", async () => {
    const page = hiddenPage();
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* transcriptRead(feed.wakeOf({}, TRANSCRIPT_RETRY), [
          "whole",
          "busy",
          "busy",
          "busy",
        ]);
        yield* fake.push([recordsOf("session")]);
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(2);
        // Busy while hidden: no read at the retry interval.
        yield* pass(TRANSCRIPT_RETRY);
        yield* pass(TRANSCRIPT_RETRY);
        expect(yield* read.reads).toBe(2);
        // A later change still reads, though the last answer was busy.
        yield* fake.push([recordsOf("session")]);
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(3);
        // Shown again and still busy: one retry per interval, no burst.
        page.show();
        yield* idle;
        expect(yield* read.reads).toBe(3);
        yield* pass(TRANSCRIPT_RETRY);
        expect(yield* read.reads).toBe(4);
        yield* pass(TRANSCRIPT_RETRY);
        expect(yield* read.reads).toBe(5);
        // Settled: no more reads before the safety read.
        yield* pass("5 seconds");
        expect(yield* read.reads).toBe(5);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });
});

describe("a transcript over its Session's stream", () => {
  it("reads at most once per its old interval while a turn streams items, and soon after a lone item", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf();
        const read = yield* transcriptRead(
          feed.wakeOfSession("session_one", TRANSCRIPT_RETRY),
        );
        expect(yield* read.reads).toBe(1);
        // The Node changes' socket delivers, so no fallback ticks; its change wakes no transcript.
        yield* fake.push([recordsOf("terminal")]);
        // A running turn: an item every 250 ms for 10 s.
        yield* Effect.forEach(
          Array.from({ length: 40 }, (_, index) => index),
          () => fake.pushSessionItem.pipe(Effect.andThen(pass("250 millis"))),
          { discard: true },
        );
        // The read that opened counts: reads at 3.5 s, 7 s and 10.5 s at most.
        expect(yield* read.reads).toBe(3);
        yield* pass("10 seconds");
        expect(yield* read.reads).toBe(4);
        // A lone item after quiet reads within the settle.
        yield* fake.pushSessionItem;
        yield* pass(CHANGE_SETTLE);
        expect(yield* read.reads).toBe(5);
        yield* Fiber.interrupt(read.fiber);
      }),
    );
  });
});

/** A Node that answers each read after 20 ms, counting the reads it holds at once. */
const slowNode = () => {
  const seen = { inFlight: 0, most: 0, sent: 0 };
  const transport: MaiaTransport = {
    request: (envelope) =>
      Effect.runPromise(
        Effect.gen(function* () {
          seen.sent += 1;
          seen.inFlight += 1;
          seen.most = Math.max(seen.most, seen.inFlight);
          yield* Effect.sleep("20 millis");
          seen.inFlight -= 1;
          return {
            correlationId: envelope.messageId,
            kind: "response",
            messageId: "response_fake",
            payload: { ok: true, result: {} },
            protocolVersion: MAIA_PROTOCOL_VERSION,
          };
        }),
      ),
  };
  return { seen, transport };
};

/** Waits until the Node saw `count` reads, on the real clock, for 5 s at most: a busy host runs the reads late. */
const sentReaches = (seen: { readonly sent: number }, count: number) =>
  Effect.sleep("10 millis").pipe(
    Effect.repeat({ times: 500, until: () => seen.sent >= count }),
    Effect.andThen(Effect.sync(() => seen.sent)),
    Effect.map((sent) => {
      expect(sent).toBe(count);
    }),
  );

describe("a burst of changes over many live reads", () => {
  it("never sends the Node more than READS_AT_ONCE reads at once, and each read once", async () => {
    const node = slowNode();
    const gate = makeReadGate(node.transport);
    const client = createLocalNodeClient(gate.transport);
    const readPage = (offset: number) =>
      Effect.ignore(
        Effect.tryPromise(() =>
          client.readSessionHistory(
            {
              limit: 50,
              offset,
              target: { kind: "session", sessionId: "session_one" },
            },
            { messageId: `request_${String(offset)}` },
          ),
        ),
      );
    await Effect.runPromise(
      Effect.gen(function* () {
        const { fake, feed } = yield* feedOf(gate.forget);
        const fibers = yield* Effect.forEach(
          Array.from({ length: 12 }, (_, offset) => offset),
          (offset) =>
            Effect.forkChild(
              readsOf(readPage(offset), { wake: feed.wakeOf({}, FALLBACK) }),
            ),
        );
        yield* sentReaches(node.seen, 12);
        yield* fake.push(burstOf(50));
        yield* sentReaches(node.seen, 24);
        // Each read once: nothing more comes once the burst settled.
        yield* Effect.sleep("1 second");
        expect(node.seen.sent).toBe(24);
        expect(node.seen.most).toBeLessThanOrEqual(READS_AT_ONCE);
        yield* Fiber.interruptAll(fibers);
      }),
    );
  });
});

type Counts = { readonly changes: number; readonly session: number };

const ZERO: Counts = { changes: 0, session: 0 };

const plus = (key: keyof Counts, by: number) => (counts: Counts) => ({
  ...counts,
  [key]: counts[key] + by,
});

/**
 * A page the page cache can freeze: it counts its Node changes' and one
 * Session's subscriptions while they live, `release` ends them as the
 * shell's page release does when the next page loads, and `restore` sends
 * the `pageshow` a page cache restore fires. `liveAt` and `openedAt` wait,
 * up to two seconds, for the counts to reach a goal and give what they hold.
 */
const cachedPageWith = (
  instanceId: Effect.Effect<string, unknown> = Effect.succeed("instance_one"),
) =>
  Effect.gen(function* () {
    const live = yield* Ref.make(ZERO);
    const opened = yield* Ref.make(ZERO);
    const ended = yield* Ref.make(yield* Deferred.make<"released">());
    const restores = yield* PubSub.unbounded<"restored">();
    const subscription = (key: keyof Counts) =>
      Stream.unwrap(
        Effect.gen(function* () {
          yield* Ref.update(live, plus(key, 1));
          yield* Ref.update(opened, plus(key, 1));
          const release = yield* Ref.get(ended);
          return Stream.never.pipe(
            Stream.interruptWhen(Deferred.await(release)),
            Stream.ensuring(Ref.update(live, plus(key, -1))),
          );
        }),
      );
    const feed = makeChangeFeed({
      forget: Effect.void,
      instanceId,
      link: makeLink(),
      restored: Stream.fromPubSub(restores),
      signedIn: Stream.concat(Stream.make(true), Stream.never),
      source: {
        watchNodeChanges: () => subscription("changes"),
        watchSession: () => subscription("session"),
      },
    });
    const reads = Stream.merge(
      feed.wakeOf({}, FALLBACK),
      feed.wakeOfSession("session_one", FALLBACK),
    );
    const reached = (counts: Ref.Ref<Counts>) => (goal: Counts) =>
      Effect.andThen(idle, Ref.get(counts)).pipe(
        Effect.repeat({
          times: 200,
          until: (now) =>
            now.changes === goal.changes && now.session === goal.session,
        }),
      );
    return {
      live: Effect.andThen(idle, Ref.get(live)),
      liveAt: reached(live),
      opened: Ref.get(opened),
      openedAt: reached(opened),
      reads,
      release: Effect.gen(function* () {
        yield* Deferred.succeed(yield* Ref.get(ended), "released");
        yield* Ref.set(ended, yield* Deferred.make<"released">());
      }),
      restore: PubSub.publish(restores, "restored"),
    };
  });

const cachedPage = cachedPageWith();

/** An instance read that answers, except the `lost`-th time, which never answers, as a shell call lost while its page slept. */
const instanceReadLosing = (lost: number) =>
  Effect.gen(function* () {
    const calls = yield* Ref.make(0);
    return {
      /** Waits, up to two seconds, until the page has started `count` reads, so the clock moves after the read began. */
      reached: (count: number) =>
        Effect.andThen(idle, Ref.get(calls)).pipe(
          Effect.repeat({ times: 200, until: (seen) => seen >= count }),
        ),
      read: Ref.updateAndGet(calls, (count) => count + 1).pipe(
        Effect.flatMap((call) =>
          call === lost ? Effect.never : Effect.succeed("instance_one"),
        ),
      ),
    };
  });

describe("a page the page cache restores", () => {
  it("opens the Node's changes again when the instance read a restore waits on never answers", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const instance = yield* instanceReadLosing(2);
        const page = yield* cachedPageWith(instance.read);
        const fiber = yield* Effect.forkChild(Stream.runDrain(page.reads));
        yield* page.openedAt({ changes: 1, session: 1 });
        yield* page.release;
        yield* page.restore;
        yield* page.openedAt({ changes: 1, session: 2 });
        yield* instance.reached(2);
        yield* pass(INSTANCE_READ_DEADLINE);
        yield* pass(RETRY_FIRST);
        expect(yield* page.openedAt({ changes: 2, session: 2 })).toEqual({
          changes: 2,
          session: 2,
        });
        expect(yield* page.live).toEqual({ changes: 1, session: 1 });
        yield* Fiber.interrupt(fiber);
      }),
    );
  });

  it("counts a pageshow the page cache fires, not a first load's", async () => {
    const target = new EventTarget();
    const shown = (persisted: boolean) =>
      Effect.sync(() =>
        target.dispatchEvent(
          Object.assign(new Event("pageshow"), { persisted }),
        ),
      );
    const restores = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(restoresOf(target), 1)),
        );
        yield* Effect.sleep("10 millis");
        yield* shown(false);
        yield* shown(true);
        return yield* Fiber.join(fiber);
      }),
    );
    expect(restores).toHaveLength(1);
  });

  it("holds one subscription per stream on a normal load", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const page = yield* cachedPage;
        const fiber = yield* Effect.forkChild(Stream.runDrain(page.reads));
        yield* page.openedAt({ changes: 1, session: 1 });
        expect(yield* page.live).toEqual({ changes: 1, session: 1 });
        expect(yield* page.opened).toEqual({ changes: 1, session: 1 });
        yield* Fiber.interrupt(fiber);
      }),
    );
  });

  it("opens each stream again after the shell released it, once", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const page = yield* cachedPage;
        const fiber = yield* Effect.forkChild(Stream.runDrain(page.reads));
        yield* page.openedAt({ changes: 1, session: 1 });
        yield* page.release;
        expect(yield* page.liveAt(ZERO)).toEqual(ZERO);
        yield* page.restore;
        yield* page.openedAt({ changes: 2, session: 2 });
        expect(yield* page.live).toEqual({ changes: 1, session: 1 });
        expect(yield* page.opened).toEqual({ changes: 2, session: 2 });
        yield* Fiber.interrupt(fiber);
      }),
    );
  });

  it("replaces a stream that still looked open, never holding two", async () => {
    await onTestClock(
      Effect.gen(function* () {
        const page = yield* cachedPage;
        const fiber = yield* Effect.forkChild(Stream.runDrain(page.reads));
        yield* page.openedAt({ changes: 1, session: 1 });
        yield* page.restore;
        yield* page.openedAt({ changes: 2, session: 2 });
        expect(yield* page.live).toEqual({ changes: 1, session: 1 });
        expect(yield* page.opened).toEqual({ changes: 2, session: 2 });
        yield* Fiber.interrupt(fiber);
        expect(yield* page.liveAt(ZERO)).toEqual(ZERO);
      }),
    );
  });
});
