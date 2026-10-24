import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { MACHINE_CLOCK_ERROR_BUDGET_MS as budget } from "@maiaos/protocol";
import { Context, Effect, FileSystem, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { FakeMonotonicHost, procUptime } from "../testing/monotonic-clock.js";

import {
  MonotonicClock,
  MonotonicClockUnreadable,
  type MonotonicSources,
  parseBootId,
  parseUptime,
} from "./monotonic-clock.js";
import { readTextNow } from "./read-text-now.js";

/** An eighth of the budget: the longest sample the clock accepts. */
const sampleWindow = budget / 8;
/** What the clock detects: the budget less two windows and 13 ms of rounding. */
const tripwire = budget - 2 * sampleWindow - 13;
/** The largest skew in whole 10 ms steps that stays under the tripwire. */
const fitting = Math.floor(tripwire / 10) * 10;

/** Each test gets a host of its own, so no test moves another's clocks. */
const onHost = <TValue, TError>(
  program: Effect.Effect<TValue, TError, FakeMonotonicHost | MonotonicClock>,
) => program.pipe(Effect.provide(FakeMonotonicHost.layer));

/** Reads once, lets the host change, and returns the failure of the next read. */
const failureAfter = (
  disturb: (host: FakeMonotonicHost["Service"]) => Effect.Effect<void>,
) =>
  onHost(
    Effect.gen(function* () {
      const clock = yield* MonotonicClock;
      const host = yield* FakeMonotonicHost;
      yield* clock.read;
      yield* host.advance(1000);
      yield* disturb(host);
      return yield* Effect.flip(clock.read);
    }),
  );

describe("MonotonicClock readings", () => {
  it.effect("count on with the host and keep one epoch", () =>
    onHost(
      Effect.gen(function* () {
        const clock = yield* MonotonicClock;
        const host = yield* FakeMonotonicHost;
        const first = yield* clock.read;
        yield* host.advance(1500);
        const second = yield* clock.read;
        expect(first).toEqual({ epoch: 0, milliseconds: 60_000 });
        expect(second).toEqual({ epoch: 0, milliseconds: 61_500 });
      }),
    ),
  );

  it.effect("accept a skew up to the tripwire", () =>
    onHost(
      Effect.gen(function* () {
        const clock = yield* MonotonicClock;
        const host = yield* FakeMonotonicHost;
        yield* host.suspend(fitting);
        expect((yield* clock.read).epoch).toBe(0);
        yield* host.stepWall(-fitting);
        expect((yield* clock.read).epoch).toBe(0);
      }),
    ),
  );
});

describe("MonotonicClock discontinuities", () => {
  it.effect("fire when the host slept past the error budget", () =>
    Effect.gen(function* () {
      // /proc/uptime has a resolution of 10 ms, so the smallest excess is 10.
      const found = yield* failureAfter((host) => host.suspend(budget + 10));
      expect(found).toMatchObject({
        _tag: "MonotonicDiscontinuity",
        epoch: 1,
        milliseconds: 61_000 + budget + 10,
        reason: "monotonic_disagreement",
      });
    }),
  );

  it.effect("fire past the tripwire, short of the budget", () =>
    Effect.gen(function* () {
      const found = yield* failureAfter((host) => host.suspend(fitting + 10));
      expect(found).toMatchObject({ reason: "monotonic_disagreement" });
    }),
  );

  it.effect("fire when the boot id changes", () =>
    Effect.gen(function* () {
      const found = yield* failureAfter((host) =>
        host.reboot("99999999-2222-4333-8444-555555555555"),
      );
      expect(found).toMatchObject({ epoch: 1, reason: "boot_id_changed" });
    }),
  );

  it.effect("fire when the uptime goes backwards", () =>
    Effect.gen(function* () {
      const found = yield* failureAfter((host) => host.rewindUptime(1010));
      expect(found).toMatchObject({ epoch: 1, reason: "uptime_decreased" });
    }),
  );

  it.effect("fire when the wall clock steps past the error budget", () =>
    Effect.gen(function* () {
      const forward = yield* failureAfter((host) => host.stepWall(budget + 1));
      const backward = yield* failureAfter((host) =>
        host.stepWall(-budget - 1),
      );
      expect(forward).toMatchObject({ reason: "wall_disagreement" });
      expect(backward).toMatchObject({ reason: "wall_disagreement" });
    }),
  );

  it.effect(
    "leave later readings fine, in a new epoch that outdates an older deadline",
    () =>
      onHost(
        Effect.gen(function* () {
          const clock = yield* MonotonicClock;
          const host = yield* FakeMonotonicHost;
          const before = yield* clock.read;
          yield* host.suspend(60_000);
          yield* Effect.flip(clock.read);
          yield* host.advance(1000);
          const after = yield* clock.read;
          expect(before.epoch).toBe(0);
          expect(after.epoch).toBe(1);
          expect(after.milliseconds).toBeGreaterThan(before.milliseconds);
          yield* host.suspend(60_000);
          expect(yield* Effect.flip(clock.read)).toMatchObject({ epoch: 2 });
        }),
      ),
  );

  it.effect("fire when suspends that each fit the budget add up past it", () =>
    onHost(
      Effect.gen(function* () {
        const clock = yield* MonotonicClock;
        const host = yield* FakeMonotonicHost;
        yield* host.suspend(budget * 0.7);
        expect((yield* clock.read).epoch).toBe(0);
        yield* host.suspend(budget * 0.7);
        expect(yield* Effect.flip(clock.read)).toMatchObject({
          epoch: 1,
          reason: "monotonic_disagreement",
        });
      }),
    ),
  );

  it.effect(
    "fire when wall steps that each fit the budget add up past it",
    () =>
      onHost(
        Effect.gen(function* () {
          const clock = yield* MonotonicClock;
          const host = yield* FakeMonotonicHost;
          yield* host.stepWall(budget * 0.3);
          expect((yield* clock.read).epoch).toBe(0);
          yield* host.stepWall(budget * 0.3);
          expect((yield* clock.read).epoch).toBe(0);
          yield* host.stepWall(budget * 0.5);
          expect(yield* Effect.flip(clock.read)).toMatchObject({
            epoch: 1,
            reason: "wall_disagreement",
          });
        }),
      ),
  );

  it.effect("accept a wall step that later steps back inside the budget", () =>
    onHost(
      Effect.gen(function* () {
        const clock = yield* MonotonicClock;
        const host = yield* FakeMonotonicHost;
        yield* host.stepWall(budget * 0.7);
        yield* clock.read;
        yield* host.stepWall(-budget * 0.7);
        expect((yield* clock.read).epoch).toBe(0);
      }),
    ),
  );

  it.effect("measure the next epoch from the reading that ended the last", () =>
    onHost(
      Effect.gen(function* () {
        const clock = yield* MonotonicClock;
        const host = yield* FakeMonotonicHost;
        yield* host.suspend(budget * 1.5);
        yield* Effect.flip(clock.read);
        yield* host.suspend(budget * 0.7);
        expect((yield* clock.read).epoch).toBe(1);
      }),
    ),
  );
});

const goodBootId = "11111111-2222-4333-8444-555555555555\n";
const goodSources: MonotonicSources = {
  bootId: Effect.succeed(goodBootId),
  hrtimeNanoseconds: Effect.succeed(0n),
  uptime: Effect.succeed("12.34 56.78\n"),
  wallMilliseconds: Effect.succeed(0),
};
const construct = (sources: MonotonicSources) =>
  Effect.flip(Layer.build(MonotonicClock.fromSources(sources)));

describe("MonotonicClock strict input", () => {
  it.each([
    ["an empty file", ""],
    ["no final newline", "12.34 56.78"],
    ["one field", "12.34\n"],
    ["a third field", "12.34 56.78 90.12\n"],
    ["one decimal", "12.3 56.78\n"],
    ["three decimals", "12.345 56.78\n"],
    ["no decimals", "12 56\n"],
    ["a sign", "-12.34 56.78\n"],
    ["a plus sign", "+12.34 56.78\n"],
    ["an exponent", "1e3.00 56.78\n"],
    ["a hexadecimal number", "0x1.00 56.78\n"],
    ["leading space", " 12.34 56.78\n"],
    ["two spaces", "12.34  56.78\n"],
    ["a tab", "12.34\t56.78\n"],
    ["a carriage return", "12.34 56.78\r\n"],
    ["text", "up 3 days\n"],
    ["thirteen digits", "1234567890123.00 56.78\n"],
    ["a second line", "12.34 56.78\n1.00 2.00\n"],
  ])("rejects /proc/uptime with %s", (_name, text) => {
    expect(parseUptime(text)).toBeUndefined();
  });

  it("reads /proc/uptime in milliseconds, the hundredth included", () => {
    expect(parseUptime("12.34 56.78\n")).toBe(12_340);
    expect(parseUptime("0.00 0.00\n")).toBe(0);
    expect(parseUptime("123456789012.99 1.00\n")).toBe(123_456_789_012_990);
    expect(parseUptime(procUptime(12_345))).toBe(12_340);
  });

  it.each([
    ["an empty file", ""],
    ["no final newline", "11111111-2222-4333-8444-555555555555"],
    ["upper case", "AAAAAAAA-2222-4333-8444-555555555555\n"],
    ["no dashes", "11111111222243338444555555555555\n"],
    ["a short group", "1111111-2222-4333-8444-555555555555\n"],
    ["a non-hex digit", "g1111111-2222-4333-8444-555555555555\n"],
    ["trailing text", "11111111-2222-4333-8444-555555555555 x\n"],
    ["two lines", "11111111-2222-4333-8444-555555555555\n\n"],
  ])("rejects a boot id with %s", (_name, text) => {
    expect(parseBootId(text)).toBeUndefined();
  });

  it("accepts the boot id Linux serves", () => {
    expect(parseBootId("0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0\n")).toBe(
      "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
    );
  });

  it.effect("fails to construct on garbage in /proc/uptime", () =>
    Effect.gen(function* () {
      const failure = yield* construct({
        ...goodSources,
        uptime: Effect.succeed("not a number\n"),
      });
      expect(failure).toMatchObject({
        _tag: "MonotonicClockUnreadable",
        source: "uptime",
      });
    }),
  );

  it.effect("fails to construct on a garbage boot id", () =>
    Effect.gen(function* () {
      const failure = yield* construct({
        ...goodSources,
        bootId: Effect.succeed("nope\n"),
      });
      expect(failure).toMatchObject({
        _tag: "MonotonicClockUnreadable",
        source: "boot_id",
      });
    }),
  );

  it.effect("fails to construct when a source cannot be read", () =>
    Effect.gen(function* () {
      const failure = yield* construct({
        ...goodSources,
        bootId: Effect.fail(
          new MonotonicClockUnreadable({
            message: "No such file.",
            source: "boot_id",
          }),
        ),
      });
      expect(failure).toMatchObject({
        _tag: "MonotonicClockUnreadable",
        source: "boot_id",
      });
    }),
  );

  it.effect(
    "fails a read on garbage and still sees a suspend that the failed read hid",
    () =>
      Effect.gen(function* () {
        const uptime = yield* Ref.make("10.00 0.00\n");
        const hrtime = yield* Ref.make(0n);
        const context = yield* Layer.build(
          MonotonicClock.fromSources({
            ...goodSources,
            hrtimeNanoseconds: Ref.get(hrtime),
            uptime: Ref.get(uptime),
          }),
        );
        const { read } = Context.get(context, MonotonicClock);
        yield* Ref.set(uptime, "garbage\n");
        const unreadable = yield* Effect.flip(read);
        expect(unreadable).toMatchObject({
          _tag: "MonotonicClockUnreadable",
          source: "uptime",
        });
        // The host slept 90 s while the read failed: the timer moved one second.
        yield* Ref.set(uptime, "100.00 0.00\n");
        yield* Ref.set(hrtime, 1_000_000_000n);
        const later = yield* Effect.flip(read);
        expect(later).toMatchObject({
          _tag: "MonotonicDiscontinuity",
          reason: "monotonic_disagreement",
        });
      }),
  );
});

describe("MonotonicClock uptime capture", () => {
  it("reads a file in one synchronous step", () => {
    // runSync throws when the effect waits on the event loop.
    const text = Effect.runSync(readTextNow(fileURLToPath(import.meta.url)));
    expect(text).toContain("readTextNow");
  });
});

describe("MonotonicClock on another platform", () => {
  it.effect.each(["darwin", "win32", "freebsd"] as const)(
    "refuses to be built on %s, with no fallback",
    (platform) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          Layer.build(
            MonotonicClock.forPlatform(platform).pipe(
              Layer.provide(FileSystem.layerNoop({})),
            ),
          ),
        );
        expect(failure).toMatchObject({
          _tag: "MonotonicClockUnsupported",
          platform,
        });
      }),
  );
});

/**
 * A host that can lose time inside one sample: `delay` passes on every clock
 * before the opening uptime read, `sleep` and `closeSleep` on the uptime and
 * the wall clock alone after the opening and the closing uptime read,
 * `earlyWall` and `lateWall` on every clock before the opening and the closing
 * wall read, and `jolt` and `stepAfter` step the wall clock once during and
 * once after the opening uptime read. The wall clock reads whole milliseconds;
 * the others keep fractions.
 */
const slowHost = (initialDelay: number) =>
  Effect.gen(function* () {
    const uptime = yield* Ref.make(60_000);
    const timer = yield* Ref.make(5_000_000_000n);
    const wall = yield* Ref.make(1_800_000_000_000);
    const delay = yield* Ref.make(initialDelay);
    const sleep = yield* Ref.make(0);
    const closeSleep = yield* Ref.make(0);
    const uptimeReads = yield* Ref.make(0);
    const earlyWall = yield* Ref.make(0);
    const jolt = yield* Ref.make(0);
    const lateWall = yield* Ref.make(0);
    const stepAfter = yield* Ref.make(0);
    const wallReads = yield* Ref.make(0);
    const stepWall = (milliseconds: number) =>
      Ref.update(wall, (now) => now + milliseconds);
    const pass = (milliseconds: number, timerToo: boolean) =>
      Effect.all([
        Ref.update(uptime, (now) => now + milliseconds),
        stepWall(milliseconds),
        Ref.update(
          timer,
          (now) =>
            now +
            (timerToo ? BigInt(Math.round(milliseconds * 1_000_000)) : 0n),
        ),
      ]);
    const sources: MonotonicSources = {
      bootId: Effect.succeed(goodBootId),
      hrtimeNanoseconds: Ref.get(timer),
      // The first uptime read of each sample opens it and the second closes it.
      uptime: Effect.gen(function* () {
        const reads = yield* Ref.getAndUpdate(uptimeReads, (now) => now + 1);
        const closing = reads % 2 === 1;
        yield* pass(closing ? 0 : yield* Ref.get(delay), true);
        yield* stepWall(yield* Ref.getAndSet(jolt, 0));
        const text = procUptime(yield* Ref.get(uptime));
        yield* pass(yield* Ref.get(closing ? closeSleep : sleep), false);
        yield* stepWall(yield* Ref.getAndSet(stepAfter, 0));
        return text;
      }),
      // The first wall read of each sample opens it and the second closes it.
      wallMilliseconds: Effect.gen(function* () {
        const reads = yield* Ref.getAndUpdate(wallReads, (now) => now + 1);
        const pause = reads % 2 === 0 ? earlyWall : lateWall;
        yield* pass(yield* Ref.get(pause), true);
        return Math.floor(yield* Ref.get(wall));
      }),
    };
    return {
      closeSleep,
      delay,
      earlyWall,
      jolt,
      lateWall,
      sleep,
      sources,
      stepAfter,
      stepWall,
      timer,
    };
  });

const clockOver = (sources: MonotonicSources) =>
  Layer.build(MonotonicClock.fromSources(sources)).pipe(
    Effect.map((context) => Context.get(context, MonotonicClock).read),
  );

const unreadableWindow = {
  _tag: "MonotonicClockUnreadable",
  source: "sampling_window",
};

describe("MonotonicClock sampling window", () => {
  it.effect(
    "fails a slow read as unreadable and keeps the earlier sample",
    () =>
      Effect.gen(function* () {
        const { delay, sources } = yield* slowHost(0);
        const read = yield* clockOver(sources);
        yield* Ref.set(delay, 3 * budget);
        expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
        yield* Ref.set(delay, 0);
        expect(yield* read).toMatchObject({ epoch: 0 });
      }),
  );

  it.effect(
    "accepts a window of an eighth budget and refuses a longer one",
    () =>
      Effect.gen(function* () {
        const { delay, sources, timer } = yield* slowHost(0);
        const read = yield* clockOver(sources);
        const start = yield* Ref.get(timer);
        yield* Ref.set(delay, sampleWindow);
        expect((yield* read).epoch).toBe(0);
        // The accepted sample took the window and no longer.
        expect((yield* Ref.get(timer)) - start).toBe(
          BigInt(sampleWindow) * 1_000_000n,
        );
        yield* Ref.set(delay, sampleWindow + 1);
        expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
      }),
  );

  it.effect("catches a step just past the budget through a slow sample", () =>
    Effect.gen(function* () {
      const { delay, sources, stepWall } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      // The slow sample reads the uptime at the end of its window, which
      // shrinks the step it shows by the whole window.
      yield* Ref.set(delay, sampleWindow);
      yield* stepWall(budget + 1);
      expect(yield* Effect.flip(read)).toMatchObject({
        reason: "wall_disagreement",
      });
    }),
  );

  it.effect("fires on a step after a refused backward step", () =>
    Effect.gen(function* () {
      const { delay, jolt, sources, stepWall } = yield* slowHost(sampleWindow);
      const read = yield* clockOver(sources);
      // The grant sample steps the wall back a quarter budget inside a full window.
      yield* Ref.set(jolt, -budget / 4);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
      yield* Ref.set(delay, 20);
      expect((yield* read).epoch).toBe(0);
      yield* stepWall(budget + 1);
      expect(yield* Effect.flip(read)).toMatchObject({
        reason: "wall_disagreement",
      });
    }),
  );

  it.effect("fires when two accepted samples each hide a step inside", () =>
    Effect.gen(function* () {
      const { jolt, lateWall, sources, stepWall } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      // A backward step and a full window of waiting leave a wall span of 0.
      yield* Ref.set(jolt, -sampleWindow);
      yield* Ref.set(lateWall, sampleWindow);
      expect((yield* read).epoch).toBe(0);
      yield* Ref.set(lateWall, 0);
      // The second sample steps forward a window; the pair ends a millisecond past the budget.
      yield* stepWall(budget + 1 - sampleWindow);
      yield* Ref.set(jolt, sampleWindow);
      expect(yield* Effect.flip(read)).toMatchObject({
        reason: "wall_disagreement",
      });
    }),
  );

  it.effect("refuses a closing wall read a fraction past the window", () =>
    Effect.gen(function* () {
      const { lateWall, sources } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      // The wall clock rounds this pause down to the window; the timer keeps the half.
      yield* Ref.set(lateWall, sampleWindow + 0.5);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
    }),
  );

  it.effect("refuses a sample whose opening wall read came late", () =>
    Effect.gen(function* () {
      const { earlyWall, sources } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      yield* Ref.set(earlyWall, 6 * budget);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
      yield* Ref.set(earlyWall, 0);
      expect(yield* read).toMatchObject({ epoch: 0 });
    }),
  );

  it.effect("refuses a sample whose closing wall read came late", () =>
    Effect.gen(function* () {
      const { lateWall, sources } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      yield* Ref.set(lateWall, 6 * budget);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
      yield* Ref.set(lateWall, 0);
      expect(yield* read).toMatchObject({ epoch: 0 });
    }),
  );

  it.effect("refuses a sample that a suspend cut in two, then sees it", () =>
    Effect.gen(function* () {
      const { sleep, sources } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      yield* Ref.set(sleep, 3 * budget);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
      yield* Ref.set(sleep, 0);
      expect(yield* Effect.flip(read)).toMatchObject({
        _tag: "MonotonicDiscontinuity",
        reason: "monotonic_disagreement",
      });
    }),
  );

  it.effect("refuses a suspend that a backward wall step hides", () =>
    Effect.gen(function* () {
      const { sleep, sources, stepAfter } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      // The host sleeps a minute after the uptime read and the wall clock steps
      // back that minute: the timer and the wall endpoints both show nothing.
      yield* Ref.set(sleep, 60_000);
      yield* Ref.set(stepAfter, -60_000);
      expect(yield* Effect.flip(read)).toMatchObject(unreadableWindow);
    }),
  );

  it.effect("keeps a reading and sees a suspend after its capture next", () =>
    Effect.gen(function* () {
      const { closeSleep, sources } = yield* slowHost(0);
      const read = yield* clockOver(sources);
      // The host sleeps once the closing uptime read has captured its text.
      yield* Ref.set(closeSleep, 3 * budget);
      expect(yield* read).toEqual({ epoch: 0, milliseconds: 60_000 });
      yield* Ref.set(closeSleep, 0);
      expect(yield* Effect.flip(read)).toMatchObject({
        reason: "monotonic_disagreement",
      });
    }),
  );

  it.effect("fails to construct on a slow first sample", () =>
    Effect.gen(function* () {
      const { sources } = yield* slowHost(3 * budget);
      expect(yield* construct(sources)).toMatchObject(unreadableWindow);
    }),
  );
});

describe("MonotonicClock on Linux files", () => {
  it.effect(
    "follows the Effect clock, so a test clock moves with the host",
    () =>
      Effect.gen(function* () {
        const uptime = yield* Ref.make(60_000);
        const files = FileSystem.layerNoop({
          readFileString: () => Effect.succeed(goodBootId),
        });
        const context = yield* Layer.build(
          MonotonicClock.forPlatform(
            "linux",
            Ref.get(uptime).pipe(Effect.map(procUptime)),
          ).pipe(Layer.provide(files)),
        );
        const { read } = Context.get(context, MonotonicClock);
        yield* TestClock.adjust("10 seconds");
        yield* Ref.update(uptime, (now) => now + 10_000);
        expect(yield* read).toEqual({ epoch: 0, milliseconds: 70_000 });
      }),
  );
});
