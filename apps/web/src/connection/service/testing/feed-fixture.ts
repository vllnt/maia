import {
  MaiaClientError,
  type MaiaClientErrorCode,
  type NodeChange,
  type SessionWatchItem,
} from "@maiaos/sdk";
import type { NodeChangeSource } from "@maiaos/sdk/browser/effect";
import { type Duration, Effect, Option, Queue, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { vi } from "vitest";

import { readsOf, stepOf } from "../../../host";
import type { Tries } from "../../link-state";
import {
  type Interest,
  makeChangeFeed,
  makeLink,
  SAFETY_EVERY,
} from "../changes";

/** The interval a read polled at before the stream, which it falls back to. */
export const FALLBACK = "10 seconds";

export const recordsOf = (type: string): NodeChange => ({
  aggregateTypes: [type],
  changed: [{ id: `${type}_one`, revision: "1", type }],
  kind: "records",
});

export const burstOf = (count: number): readonly NodeChange[] =>
  Array.from({ length: count }, () => recordsOf("session"));

type Subscription = Queue.Queue<NodeChange, MaiaClientError>;

export const failureOf = (code: MaiaClientErrorCode) =>
  new MaiaClientError(code, "The fake stream failed.");

/** Lets the shared stream's own fiber run: it waits on the scheduler, not on the test clock. */
export const idle = TestClock.withLive(Effect.sleep("10 millis"));

/** Moves the test clock on, with the fibers settled before and after. */
export const pass = (duration: Duration.Input) =>
  idle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(idle));

/** The subscriptions of a fake source: the open one, the refusals still to give, and the count opened. */
const subscriptionsOf = Effect.gen(function* () {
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
  return { current, opened, refusals, subscribe };
});

/** The open subscription. The shared stream subscribes on its own fiber: wait for it, on the scheduler. */
const openOf = (
  current: Ref.Ref<Option.Option<Subscription>>,
): Effect.Effect<Subscription> =>
  Ref.get(current).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.yieldNow.pipe(
            Effect.andThen(Effect.suspend(() => openOf(current))),
          ),
        onSome: (queue) => Effect.succeed(queue),
      }),
    ),
  );

/**
 * A Node's change source a test drives: `push` sends a change on the open
 * subscription, `drop` fails it with a code, and the next `refused`
 * subscriptions fail at once with that code before one opens again.
 */
export const fakeSource = Effect.gen(function* () {
  const { current, opened, refusals, subscribe } = yield* subscriptionsOf;
  const sessionItems = yield* Queue.unbounded<SessionWatchItem>();
  const source: NodeChangeSource = {
    watchNodeChanges: () => Stream.unwrap(subscribe),
    watchSession: () => Stream.fromQueue(sessionItems),
  };
  const open = openOf(current);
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
export const feedOf = (
  forget: Effect.Effect<void> = Effect.void,
  tries?: Tries,
) =>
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
export const follow = (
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

export const onTestClock = <TValue, TError>(
  program: Effect.Effect<TValue, TError>,
) => Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));

/** A stand-in document the test hides and shows: the feed and the reads both look at it. */
export const hiddenPage = () => {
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

/** How long a transcript waits before it reads again after a busy answer: its interval before the stream. */
export const TRANSCRIPT_RETRY = "3 seconds";

/** One read of a transcript, which counts itself in `reads` and answers as `answers` says, read by read. */
const answeringStep = (
  reads: Ref.Ref<number>,
  answers: readonly ("busy" | "failed" | "whole")[],
) => {
  const program = Ref.updateAndGet(reads, (count) => count + 1).pipe(
    Effect.flatMap((count) => {
      const answer = answers[count - 1] ?? "whole";
      return answer === "failed"
        ? Effect.fail("offline" as const)
        : Effect.succeed(answer === "busy" ? { fault: "busy" } : {});
    }),
  );
  return stepOf(
    program,
    () => {
      // The test reads the count of reads, not the held state.
    },
    {
      unsettled: ({ fault }: { readonly fault?: string }) =>
        fault !== undefined,
    },
  );
};

/**
 * A transcript read over the feed, as `followSession` paces it: `answers`
 * says, read by read, whether the Node gave the transcript ("whole"), held
 * it back as busy ("busy") or failed the read ("failed").
 */
export const transcriptRead = (
  wake: Stream.Stream<unknown>,
  answers: readonly ("busy" | "failed" | "whole")[] = [],
) =>
  Effect.gen(function* () {
    const reads = yield* Ref.make(0);
    const fiber = yield* Effect.forkChild(
      readsOf(answeringStep(reads, answers), {
        every: SAFETY_EVERY,
        retry: TRANSCRIPT_RETRY,
        wake,
      }),
    );
    yield* idle;
    return { fiber, reads: Ref.get(reads) };
  });
