import { MACHINE_CLOCK_ERROR_BUDGET_MS } from "@maiaos/protocol";
import {
  Clock,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  SynchronizedRef,
} from "effect";

import { readTextNow } from "./read-text-now.js";

/**
 * A time source for lease deadlines that keeps counting through host suspend.
 * A deadline holder keeps the `epoch` of the reading that set its deadline. A
 * later epoch means this clock lost continuity and no deadline it measured
 * before holds. A Node stops the work its own lease covers; Control moves each
 * horizon to now plus the longest TTL and never infers that a remote lease ended.
 *
 * Within an epoch the clock tracks how far two offsets have spread: the uptime
 * from the timer, which stops while the host sleeps, and the wall clock from
 * the uptime. A spread past the tripwire starts the next epoch and fails that
 * one read with `MonotonicDiscontinuity`. A read that fails moves nothing.
 */

/** Each bracket of a sample (timer, wall clock, uptime) spans this long at most; a sample can take two windows. */
const SAMPLE_WINDOW_MS = MACHINE_CLOCK_ERROR_BUDGET_MS / 8;
/**
 * A sample's wall offset errs by a window at most in each direction, and by 10 ms
 * for /proc/uptime and 3 ms for the wall clock's rounding. Two samples can err
 * against each other, so the tripwire sits two windows and that rounding under
 * the budget: no step past the budget hides in the error.
 */
const TRIPWIRE_MS = MACHINE_CLOCK_ERROR_BUDGET_MS - 2 * SAMPLE_WINDOW_MS - 13;

export type DiscontinuityReason =
  | "boot_id_changed"
  | "monotonic_disagreement"
  | "uptime_decreased"
  | "wall_disagreement";

export type MonotonicReading = {
  readonly epoch: number;
  /** Milliseconds since boot, including time the host slept. */
  readonly milliseconds: number;
};

export class MonotonicClockUnsupported extends Data.TaggedError(
  "MonotonicClockUnsupported",
)<{
  readonly message: string;
  readonly platform: string;
}> {}

export class MonotonicClockUnreadable extends Data.TaggedError(
  "MonotonicClockUnreadable",
)<{
  readonly message: string;
  readonly source: "boot_id" | "sampling_window" | "uptime";
}> {}

export class MonotonicDiscontinuity extends Data.TaggedError(
  "MonotonicDiscontinuity",
)<{
  /** The epoch that starts with this reading. */
  readonly epoch: number;
  readonly message: string;
  readonly milliseconds: number;
  readonly reason: DiscontinuityReason;
}> {}

/** What the clock reads: the files' text, undecoded, and the two clocks. */
export type MonotonicSources = {
  readonly bootId: Effect.Effect<string, MonotonicClockUnreadable>;
  readonly hrtimeNanoseconds: Effect.Effect<bigint>;
  readonly uptime: Effect.Effect<string, MonotonicClockUnreadable>;
  readonly wallMilliseconds: Effect.Effect<number>;
};

const uptimePattern = /^(\d{1,12})\.(\d{2}) \d{1,12}\.\d{2}\n$/u;
const bootIdPattern =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\n$/u;

/** The uptime in milliseconds from /proc/uptime, undefined for any other text. */
export const parseUptime = (text: string): number | undefined => {
  const match = uptimePattern.exec(text);
  if (match === null) return undefined;
  const [, seconds, hundredths] = match;
  return Number(seconds) * 1000 + Number(hundredths) * 10;
};

/** The boot id without its newline, undefined for any other text. */
export const parseBootId = (text: string): string | undefined =>
  bootIdPattern.exec(text)?.[1];

type Sample = {
  readonly bootId: string;
  readonly timerMilliseconds: number;
  readonly uptimeMilliseconds: number;
  readonly wallMilliseconds: number;
};

const unreadable = (
  source: MonotonicClockUnreadable["source"],
  message: string,
) => Effect.fail(new MonotonicClockUnreadable({ message, source }));

/**
 * The files sit inside the wall clock's reads, and those inside the timer's. A
 * second uptime read closes the sample, after the timer's last read: a suspend
 * between the two uptime reads moves the uptime, whatever the wall clock did.
 * The span is the longer of the timer's and the wall clock's, since a suspend
 * stops the timer alone. A wall clock that ran back inside the sample leaves
 * its opening reading unbounded.
 */
const bracketed = Effect.fn("MonotonicClock.bracketed")(function* (
  sources: MonotonicSources,
) {
  const timerBefore = yield* sources.hrtimeNanoseconds;
  const wallBefore = yield* sources.wallMilliseconds;
  const bootText = yield* sources.bootId;
  const uptimeText = yield* sources.uptime;
  const wallAfter = yield* sources.wallMilliseconds;
  const timerAfter = yield* sources.hrtimeNanoseconds;
  const closingText = yield* sources.uptime;
  return {
    bootText,
    closingText,
    spanMilliseconds: Math.max(
      Number(timerAfter - timerBefore) / 1e6,
      wallAfter - wallBefore,
    ),
    steppedBack: wallAfter < wallBefore,
    timerMilliseconds: Number(timerBefore) / 1e6,
    uptimeText,
    wallMilliseconds: wallBefore,
  };
});

const sample = Effect.fn("MonotonicClock.sample")(function* (
  sources: MonotonicSources,
) {
  const {
    bootText,
    closingText,
    spanMilliseconds,
    steppedBack,
    uptimeText,
    ...clocks
  } = yield* bracketed(sources);
  const bootId = parseBootId(bootText);
  if (bootId === undefined)
    return yield* unreadable("boot_id", "The boot id is malformed.");
  const uptimeMilliseconds = parseUptime(uptimeText);
  const closingMilliseconds = parseUptime(closingText);
  if (uptimeMilliseconds === undefined || closingMilliseconds === undefined)
    return yield* unreadable("uptime", "The uptime is malformed.");
  const uptimeSpan = closingMilliseconds - uptimeMilliseconds;
  if (Math.max(spanMilliseconds, uptimeSpan) > SAMPLE_WINDOW_MS || steppedBack)
    return yield* unreadable("sampling_window", "The sample was not steady.");
  return { ...clocks, bootId, uptimeMilliseconds } satisfies Sample;
});

type Spread = { readonly highest: number; readonly lowest: number };
type Spreads = { readonly suspend: Spread; readonly wall: Spread };
type State = Spreads & { readonly epoch: number; readonly last: Sample };

/** The uptime gains on the timer across a suspend; the wall clock gains on the uptime across a step. */
const offsetsOf = (reading: Sample) => ({
  suspend: reading.uptimeMilliseconds - reading.timerMilliseconds,
  wall: reading.wallMilliseconds - reading.uptimeMilliseconds,
});

const widen = (spread: Spread, value: number): Spread => ({
  highest: Math.max(spread.highest, value),
  lowest: Math.min(spread.lowest, value),
});

const beyondTripwire = (spread: Spread) =>
  spread.highest - spread.lowest > TRIPWIRE_MS;

const discontinuity = (
  last: Sample,
  next: Sample,
  spreads: Spreads,
): DiscontinuityReason | undefined => {
  if (next.bootId !== last.bootId) return "boot_id_changed";
  if (next.uptimeMilliseconds < last.uptimeMilliseconds)
    return "uptime_decreased";
  if (beyondTripwire(spreads.suspend)) return "monotonic_disagreement";
  if (beyondTripwire(spreads.wall)) return "wall_disagreement";
  return undefined;
};

const begin = (epoch: number, first: Sample): State => {
  const { suspend, wall } = offsetsOf(first);
  return {
    epoch,
    last: first,
    suspend: { highest: suspend, lowest: suspend },
    wall: { highest: wall, lowest: wall },
  };
};

const step = (current: State, next: Sample) => {
  const offsets = offsetsOf(next);
  const spreads = {
    suspend: widen(current.suspend, offsets.suspend),
    wall: widen(current.wall, offsets.wall),
  };
  const reason = discontinuity(current.last, next, spreads);
  const state =
    reason === undefined
      ? { ...spreads, epoch: current.epoch, last: next }
      : begin(current.epoch + 1, next);
  return [
    { epoch: state.epoch, milliseconds: next.uptimeMilliseconds, reason },
    state,
  ] as const;
};

const makeClock = Effect.fn("MonotonicClock.make")(function* (
  sources: MonotonicSources,
) {
  const state = yield* SynchronizedRef.make(begin(0, yield* sample(sources)));
  const read = SynchronizedRef.modifyEffect(state, (current) =>
    sample(sources).pipe(Effect.map((next) => step(current, next))),
  ).pipe(
    Effect.flatMap(({ reason, ...reading }) =>
      reason === undefined
        ? Effect.succeed(reading)
        : Effect.fail(
            new MonotonicDiscontinuity({
              ...reading,
              message: `The clock lost continuity (${reason}); deadlines measured before it no longer hold.`,
              reason,
            }),
          ),
    ),
  );
  return { read };
});

const unreadableFile = (source: "boot_id" | "uptime", path: string) => () =>
  new MonotonicClockUnreadable({
    message: `Could not read ${path}.`,
    source,
  });

const linuxSources = (uptime: MonotonicSources["uptime"]) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const bootIdPath = "/proc/sys/kernel/random/boot_id";
    return {
      bootId: files
        .readFileString(bootIdPath)
        .pipe(Effect.mapError(unreadableFile("boot_id", bootIdPath))),
      hrtimeNanoseconds: Clock.monotonicTimeNanos,
      uptime,
      wallMilliseconds: Clock.currentTimeMillis,
    } satisfies MonotonicSources;
  });

/** Both uptime reads run synchronously: no wait on the event loop follows a capture. */
const procUptime = readTextNow("/proc/uptime").pipe(
  Effect.mapError(unreadableFile("uptime", "/proc/uptime")),
);

export class MonotonicClock extends Context.Service<
  MonotonicClock,
  {
    /**
     * Callers fail closed: no reading, no grant, no extension. A sample with a
     * bracket past its window, or with the wall clock running back, fails as
     * unreadable, and throttling can repeat that; nobody has measured its Linux
     * rate. A skew under the budget can still expire a lease ahead of time. A
     * reading counts the suspended time its opening uptime read saw and can
     * trail the closing capture by a window plus the uptime's rounding. Re-read
     * before acting on an expiry.
     */
    readonly read: Effect.Effect<
      MonotonicReading,
      MonotonicClockUnreadable | MonotonicDiscontinuity
    >;
  }
>()("@maiaos/node/monotonic-clock/MonotonicClock") {
  /** The clock over readers the caller supplies, such as a test host. */
  static readonly fromSources = (
    sources: MonotonicSources,
  ): Layer.Layer<MonotonicClock, MonotonicClockUnreadable> =>
    Layer.effect(MonotonicClock, makeClock(sources));

  /**
   * Linux alone offers a source that counts through suspend; any other platform
   * fails, with no fallback. The uptime defaults to /proc, and a test host
   * without /proc supplies its own.
   */
  static readonly forPlatform = (
    platform: string,
    uptime: MonotonicSources["uptime"] = procUptime,
  ): Layer.Layer<
    MonotonicClock,
    MonotonicClockUnreadable | MonotonicClockUnsupported,
    FileSystem.FileSystem
  > =>
    platform === "linux"
      ? Layer.effect(
          MonotonicClock,
          linuxSources(uptime).pipe(Effect.flatMap(makeClock)),
        )
      : Layer.effect(
          MonotonicClock,
          Effect.fail(
            new MonotonicClockUnsupported({
              message: `No clock that counts across suspend is available on ${platform}, so the Node issues no lease there.`,
              platform,
            }),
          ),
        );

  static readonly layer = MonotonicClock.forPlatform(process.platform);
}
