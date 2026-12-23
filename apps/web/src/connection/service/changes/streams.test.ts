import { Duration, Effect, Fiber, Ref, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Tries } from "../../link-state";
import {
  failureOf,
  feedOf,
  follow,
  hiddenPage,
  idle,
  onTestClock,
  pass,
  recordsOf,
} from "../testing/feed-fixture";

import { makeChangeFeed } from "./changes";
import { CHANGE_SETTLE, makeLink, retryWaitOf } from "./streams";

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
