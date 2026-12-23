import type { MaiaClientErrorCode } from "@maiaos/sdk";
import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  burstOf,
  FALLBACK,
  feedOf,
  follow,
  onTestClock,
  pass,
  recordsOf,
  TRANSCRIPT_RETRY,
  transcriptRead,
} from "../testing/feed-fixture";

import { CHANGE_SETTLE } from "./streams";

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
