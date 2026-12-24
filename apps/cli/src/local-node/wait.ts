import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { CliNodeEffect } from "./node-operation/index.js";

type BoundedWait<TValue> = {
  /** The longest one Node request holds; each request asks for at most this. */
  readonly maxRequestMilliseconds: number;
  /** One bounded Node wait that holds for at most `waitMilliseconds`. */
  readonly once: (waitMilliseconds: number) => CliNodeEffect<TValue>;
  readonly satisfied: (value: TValue) => boolean;
  /** The whole budget, counted from the first request. */
  readonly timeoutMilliseconds: number;
};

const monotonicMilliseconds = Effect.map(Clock.monotonicTimeNanos, (nanos) =>
  Number(nanos / 1_000_000n),
);

/**
 * Repeats bounded Node waits until one answers yes or the budget ends. One
 * monotonic reading fixes the deadline (a wall-clock jump cannot stretch or
 * cut the budget), so time between and inside requests
 * counts against the budget and each request asks for the time remaining.
 * `Effect.repeat` asks again in place: a wait that calls itself again keeps
 * each pass (about 0.85 KB), and `session wait` asks every 4 seconds for up
 * to its whole timeout.
 */
export const repeatBoundedWait = <TValue>(
  input: BoundedWait<TValue>,
): CliNodeEffect<TValue> =>
  Effect.gen(function* () {
    const deadline = (yield* monotonicMilliseconds) + input.timeoutMilliseconds;
    const ask = Effect.gen(function* () {
      const remaining = deadline - (yield* monotonicMilliseconds);
      const result = yield* input.once(
        Math.max(0, Math.min(input.maxRequestMilliseconds, remaining)),
      );
      const ended =
        !result.ok ||
        input.satisfied(result.value) ||
        (yield* monotonicMilliseconds) >= deadline;
      return { ended, result };
    });
    const { result } = yield* Effect.repeat(ask, {
      until: ({ ended }) => ended,
    });
    return result;
  });
