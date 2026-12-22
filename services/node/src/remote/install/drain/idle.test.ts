import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { drainToIdle } from "./drain.js";
import { type BusyRestart, DEFAULT_DRAIN, IDLE_POLL } from "./idle.js";
import {
  fakeNode,
  FAST,
  IDLE_WAIT,
  WITH_IDLE_WAIT,
} from "./testing/fake-node.js";

describe("draining a Node before an update", () => {
  it.effect(
    "defers at the first busy check, with no hold, when there is no idle wait",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [2]);
        const error = yield* Effect.flip(
          drainToIdle(node.client, "n", DEFAULT_DRAIN),
        );
        expect(error.code).toBe("busy");
        expect(error.message).toContain("2 Sessions are active");
        expect(node.calls).toEqual(["busy:2"]);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "waits with no hold for the Node to go idle, then drains as usual",
    () =>
      Effect.gen(function* () {
        const checks =
          Duration.toMillis(Duration.minutes(3)) / Duration.toMillis(IDLE_POLL);
        const node = fakeNode(3, [
          ...Array.from({ length: checks }, () => 1),
          0,
        ]);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", WITH_IDLE_WAIT),
        );
        yield* TestClock.adjust(Duration.minutes(2));
        expect(node.calls.length).toBeGreaterThan(0);
        expect(node.calls.some((call) => call.startsWith("place"))).toBe(false);
        yield* TestClock.adjust(Duration.minutes(1));
        yield* Fiber.join(drain);
        expect(node.calls).toEqual([
          ...Array.from({ length: checks }, () => "busy:1"),
          "busy:0",
          "place:3",
          "busy:0",
          "release:hold_1",
        ]);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "defers when the Node stays busy for the whole idle wait, and not before",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [1]);
        const done = yield* Ref.make(false);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", WITH_IDLE_WAIT)).pipe(
            Effect.tap(() => Ref.set(done, true)),
          ),
        );
        yield* TestClock.adjust(Duration.toMillis(IDLE_WAIT) - 1000);
        expect(yield* Ref.get(done)).toBe(false);
        yield* TestClock.adjust(Duration.seconds(1));
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(error.message).toContain(Duration.format(IDLE_WAIT));
        expect(error.remedy).toContain("No hold was placed");
        expect(node.calls.every((call) => call === "busy:1")).toBe(true);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "keeps the settle wait after the holds, whatever the idle wait was",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [1, 0, 1]);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", WITH_IDLE_WAIT)),
        );
        yield* TestClock.adjust(IDLE_POLL);
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(error.message).toContain("did not finish their work");
        expect(error.message).toContain(Duration.format(DEFAULT_DRAIN.wait));
        expect(node.calls.slice(0, 3)).toEqual(["busy:1", "busy:0", "place:1"]);
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect(
    "gives up as busy when a Session starts after the check, and still releases",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [0, 1]);
        const drain = yield* Effect.forkChild(
          Effect.flip(drainToIdle(node.client, "n", DEFAULT_DRAIN)),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        const error = yield* Fiber.join(drain);
        expect(error.code).toBe("busy");
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
      }),
  );

  it("drains at once when a started Session sits between turns", async () => {
    const node = fakeNode(1, [0], { running: [{ active: false, queued: 0 }] });
    await Effect.runPromise(drainToIdle(node.client, "n", FAST));
    expect(node.calls).toEqual([
      "busy:0",
      "place:1",
      "busy:0",
      "release:hold_1",
    ]);
  });

  it.effect.each([
    { label: "an active turn", turns: { active: true, queued: 0 } },
    { label: "a queued turn", turns: { active: false, queued: 1 } },
  ])("defers with no hold for a running Session with $label", ({ turns }) =>
    Effect.gen(function* () {
      const node = fakeNode(1, [0], { running: [turns] });
      const error = yield* Effect.flip(
        drainToIdle(node.client, "n", DEFAULT_DRAIN),
      );
      expect(error.code).toBe("busy");
      expect(node.calls).toEqual(["busy:0"]);
      expect(node.held()).toEqual([]);
    }),
  );
});

const restarting = (cut: BusyRestart["cut"]) => ({
  ...DEFAULT_DRAIN,
  busyRestart: { cut },
});

describe("restarting a Node that stays busy", () => {
  it.effect(
    "holds first with no idle check, waits the settle time, then goes ahead with the Sessions still busy",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(3, [2]);
        const cut = yield* Ref.make(0);
        const done = yield* Ref.make(false);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "ab-12", restarting(cut)).pipe(
            Effect.tap(() => Ref.set(done, true)),
          ),
        );
        yield* TestClock.adjust(Duration.toMillis(DEFAULT_DRAIN.wait) - 1000);
        expect(yield* Ref.get(done)).toBe(false);
        expect(node.held()).toEqual(["hold_1"]);
        yield* TestClock.adjust(Duration.seconds(1));
        yield* Fiber.join(drain);
        expect(node.calls[0]).toBe("place:3");
        expect(node.calls.at(-2)).toBe("busy:2");
        expect(node.calls.at(-1)).toBe("release:hold_1");
        expect(node.held()).toEqual([]);
        expect(yield* Ref.get(cut)).toBe(2);
      }),
  );

  it.effect(
    "counts the running Sessions that have an active or queued turn",
    () =>
      Effect.gen(function* () {
        const node = fakeNode(1, [0], {
          running: [
            { active: true, queued: 0 },
            { active: false, queued: 2 },
            { active: false, queued: 0 },
          ],
        });
        const cut = yield* Ref.make(0);
        const drain = yield* Effect.forkChild(
          drainToIdle(node.client, "n", restarting(cut)),
        );
        yield* TestClock.adjust(DEFAULT_DRAIN.wait);
        yield* Fiber.join(drain);
        expect(yield* Ref.get(cut)).toBe(2);
        expect(node.held()).toEqual([]);
      }),
  );

  it.effect("counts no Session when the work ends within the settle wait", () =>
    Effect.gen(function* () {
      const node = fakeNode(1, [1, 0]);
      const cut = yield* Ref.make(0);
      const drain = yield* Effect.forkChild(
        drainToIdle(node.client, "n", restarting(cut)),
      );
      yield* TestClock.adjust(DEFAULT_DRAIN.poll);
      yield* Fiber.join(drain);
      expect(node.calls).toEqual([
        "place:1",
        "busy:1",
        "busy:0",
        "release:hold_1",
      ]);
      expect(yield* Ref.get(cut)).toBe(0);
    }),
  );
});
