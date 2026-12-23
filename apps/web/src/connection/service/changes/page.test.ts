import { Deferred, Effect, Fiber, PubSub, Ref, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FALLBACK,
  feedOf,
  follow,
  hiddenPage,
  idle,
  onTestClock,
  pass,
  recordsOf,
  TRANSCRIPT_RETRY,
  transcriptRead,
} from "../testing/feed-fixture";

import { makeChangeFeed } from "./changes";
import { restoresOf } from "./page";
import {
  CHANGE_SETTLE,
  INSTANCE_READ_DEADLINE,
  makeLink,
  RETRY_FIRST,
} from "./streams";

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
