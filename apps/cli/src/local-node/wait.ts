import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import type { CliNodeEffect } from "./client.js";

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
 */
export const repeatBoundedWait = <TValue>(
  input: BoundedWait<TValue>,
): CliNodeEffect<TValue> =>
  Effect.gen(function* () {
    const deadline = (yield* monotonicMilliseconds) + input.timeoutMilliseconds;
    const next = (): CliNodeEffect<TValue> =>
      Effect.gen(function* () {
        const remaining = deadline - (yield* monotonicMilliseconds);
        const result = yield* input.once(
          Math.max(0, Math.min(input.maxRequestMilliseconds, remaining)),
        );
        if (!result.ok || input.satisfied(result.value)) return result;
        return (yield* monotonicMilliseconds) >= deadline
          ? result
          : yield* next();
      });
    return yield* next();
  });
