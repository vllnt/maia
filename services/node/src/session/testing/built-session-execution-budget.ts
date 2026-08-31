import { Clock, Duration, Effect } from "effect";

import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import {
  builtSessionExecutionLimits,
  type BuiltSessionPhase,
} from "./built-session-execution-policy.js";

export type BuiltSessionExecutionBudget = {
  readonly absoluteDeadline: number;
  readonly cleanupReserveMilliseconds: number;
  readonly entryAt: number;
  readonly executionCutoff: number;
  readonly maximumTotalMilliseconds: number;
  readonly phaseMaximums: Readonly<Record<BuiltSessionPhase, number>>;
};

export type CaptureBudgetInput = {
  readonly cleanupReserveMilliseconds: number;
  readonly maximumTotalMilliseconds: number;
  readonly phaseMaximums?: Readonly<Record<BuiltSessionPhase, number>>;
};

export const monotonicMilliseconds = Effect.fn(
  "BuiltSessionExecutionBudget.now",
)(function* () {
  const nanos = yield* Clock.monotonicTimeNanos;
  return Number(nanos / 1_000_000n);
});

const invalidBudget = (message: string): BuiltSessionAuthorityFailure =>
  new BuiltSessionAuthorityFailure({
    message,
    reason: "spawn",
  });

const isSafePositiveInteger = (value: number): boolean =>
  Number.isFinite(value) &&
  Number.isInteger(value) &&
  Number.isSafeInteger(value) &&
  value > 0;

const validateBudgetInput = (
  input: CaptureBudgetInput,
): BuiltSessionAuthorityFailure | undefined => {
  const limits = builtSessionExecutionLimits;
  if (
    !isSafePositiveInteger(input.cleanupReserveMilliseconds) ||
    input.cleanupReserveMilliseconds > limits.maxCleanupReserveMilliseconds
  ) {
    return invalidBudget(
      "The cleanup reserve must be a finite positive safe integer within the configured maximum.",
    );
  }
  if (
    !isSafePositiveInteger(input.maximumTotalMilliseconds) ||
    input.maximumTotalMilliseconds > limits.maxMaximumTotalMilliseconds
  ) {
    return invalidBudget(
      "The public deadline must be a finite positive safe integer within the configured maximum.",
    );
  }
  if (input.cleanupReserveMilliseconds >= input.maximumTotalMilliseconds) {
    return invalidBudget(
      "The public deadline must exceed the mandatory cleanup reserve.",
    );
  }
};

export const captureExecutionBudget = Effect.fn(
  "BuiltSessionExecutionBudget.capture",
)(function* (input: CaptureBudgetInput) {
  const invalid = validateBudgetInput(input);
  if (invalid !== undefined) return yield* Effect.fail(invalid);
  const entryAt = yield* monotonicMilliseconds();
  return {
    absoluteDeadline: entryAt + input.maximumTotalMilliseconds,
    cleanupReserveMilliseconds: input.cleanupReserveMilliseconds,
    entryAt,
    executionCutoff:
      entryAt +
      input.maximumTotalMilliseconds -
      input.cleanupReserveMilliseconds,
    maximumTotalMilliseconds: input.maximumTotalMilliseconds,
    phaseMaximums:
      input.phaseMaximums ?? builtSessionExecutionLimits.phaseMaximums,
  } satisfies BuiltSessionExecutionBudget;
});

export const remainingUntilAbsolute = (
  budget: BuiltSessionExecutionBudget,
  now: number,
): number => Math.max(0, budget.absoluteDeadline - now);

export const remainingUntilExecutionCutoff = (
  budget: BuiltSessionExecutionBudget,
  now: number,
): number => Math.max(0, budget.executionCutoff - now);

const deadlineFailure = (
  phase: BuiltSessionPhase,
): BuiltSessionAuthorityFailure =>
  new BuiltSessionAuthorityFailure({
    message: `The ${phase} phase had no remaining public budget.`,
    reason: "deadline",
  });

const isCleanupPhase = (phase: BuiltSessionPhase): boolean =>
  phase === "cleanup_census" ||
  phase === "empty_proof" ||
  phase === "reclaim" ||
  phase === "session_empty" ||
  phase === "stream_close" ||
  phase === "terminate";

export const runWithinRemaining = <TValue, TEnvironment>(
  budget: BuiltSessionExecutionBudget,
  phase: BuiltSessionPhase,
  effect: Effect.Effect<TValue, BuiltSessionAuthorityFailure, TEnvironment>,
): Effect.Effect<TValue, BuiltSessionAuthorityFailure, TEnvironment> =>
  Effect.gen(function* () {
    const now = yield* monotonicMilliseconds();
    const remaining = isCleanupPhase(phase)
      ? remainingUntilAbsolute(budget, now)
      : remainingUntilExecutionCutoff(budget, now);
    if (!Number.isFinite(remaining) || remaining <= 0) {
      return yield* Effect.fail(deadlineFailure(phase));
    }
    const cap = Math.min(remaining, budget.phaseMaximums[phase]);
    if (!Number.isFinite(cap) || cap <= 0) {
      return yield* Effect.fail(deadlineFailure(phase));
    }
    return yield* effect.pipe(
      Effect.timeout(Duration.millis(cap)),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(deadlineFailure(phase)),
      ),
    );
  });
