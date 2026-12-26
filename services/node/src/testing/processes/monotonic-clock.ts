import { Context, Effect, Layer, Ref } from "effect";

import {
  MonotonicClock,
  type MonotonicSources,
} from "../../monotonic-clock/index.js";

type Host = {
  readonly bootId: string;
  readonly hrtimeNanoseconds: bigint;
  readonly uptimeMilliseconds: number;
  readonly wallMilliseconds: number;
};

const firstBootId = "11111111-2222-4333-8444-555555555555";

/** The text Linux shows in /proc/uptime for a host up this long. */
export const procUptime = (milliseconds: number): string => {
  const hundredths = Math.floor(milliseconds / 10);
  const seconds = Math.floor(hundredths / 100);
  return `${String(seconds)}.${String(hundredths % 100).padStart(2, "0")} 0.00\n`;
};

const sourcesOf = (host: Ref.Ref<Host>): MonotonicSources => ({
  bootId: Ref.get(host).pipe(Effect.map((now) => `${now.bootId}\n`)),
  hrtimeNanoseconds: Ref.get(host).pipe(
    Effect.map((now) => now.hrtimeNanoseconds),
  ),
  uptime: Ref.get(host).pipe(
    Effect.map((now) => procUptime(now.uptimeMilliseconds)),
  ),
  wallMilliseconds: Ref.get(host).pipe(
    Effect.map((now) => now.wallMilliseconds),
  ),
});

/** Moves the clocks it names by milliseconds and leaves the others. */
const shift = (
  host: Ref.Ref<Host>,
  by: {
    readonly timer?: number;
    readonly uptime?: number;
    readonly wall?: number;
  },
) =>
  Ref.update(host, (now) => ({
    ...now,
    hrtimeNanoseconds:
      now.hrtimeNanoseconds + BigInt(by.timer ?? 0) * 1_000_000n,
    uptimeMilliseconds: now.uptimeMilliseconds + (by.uptime ?? 0),
    wallMilliseconds: now.wallMilliseconds + (by.wall ?? 0),
  }));

const controlsOf = (host: Ref.Ref<Host>) => ({
  advance: (milliseconds: number) =>
    shift(host, {
      timer: milliseconds,
      uptime: milliseconds,
      wall: milliseconds,
    }),
  reboot: (bootId: string) =>
    Ref.update(host, (now) => ({
      ...now,
      bootId,
      hrtimeNanoseconds: 0n,
      uptimeMilliseconds: 0,
    })),
  rewindUptime: (milliseconds: number) =>
    shift(host, { uptime: -milliseconds }),
  stepWall: (milliseconds: number) => shift(host, { wall: milliseconds }),
  suspend: (milliseconds: number) =>
    shift(host, { uptime: milliseconds, wall: milliseconds }),
});

/** A host whose clocks move when a test moves them; the real clock reads its Linux text. */
export class FakeMonotonicHost extends Context.Service<
  FakeMonotonicHost,
  {
    /** Time passes on every clock. */
    readonly advance: (milliseconds: number) => Effect.Effect<void>;
    /** A new boot: the uptime and the timer restart, the wall clock goes on. */
    readonly reboot: (bootId: string) => Effect.Effect<void>;
    /** The uptime moves back while nothing else does. */
    readonly rewindUptime: (milliseconds: number) => Effect.Effect<void>;
    /** The wall clock jumps and the other clocks stay. */
    readonly stepWall: (milliseconds: number) => Effect.Effect<void>;
    /** The host sleeps: the uptime and the wall clock go on, the timer stops. */
    readonly suspend: (milliseconds: number) => Effect.Effect<void>;
  }
>()("maia/testing/FakeMonotonicHost") {
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const host = yield* Ref.make<Host>({
        bootId: firstBootId,
        hrtimeNanoseconds: 5_000_000_000n,
        uptimeMilliseconds: 60_000,
        wallMilliseconds: 1_800_000_000_000,
      });
      return Layer.mergeAll(
        Layer.succeed(FakeMonotonicHost, controlsOf(host)),
        MonotonicClock.fromSources(sourcesOf(host)),
      );
    }),
  );
}
