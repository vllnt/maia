import { it } from "@effect/vitest";
import { Effect, Fiber, Logger } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { logStep } from "./step-log.js";

const lines = (entries: readonly { date: Date; message: string }[]) =>
  entries.map(({ message }) => message);

/** Runs `effect` with a logger that keeps each message and its time. */
const logged = <TValue, TError>(
  effect: (
    entries: { date: Date; message: string }[],
  ) => Effect.Effect<TValue, TError>,
) => {
  const entries: { date: Date; message: string }[] = [];
  const collect = Logger.make(({ date, message }) => {
    entries.push({ date, message: [message].flat().map(String).join(" ") });
  });
  return effect(entries).pipe(Effect.provide(Logger.layer([collect])));
};

it.effect("logs the start and the end of a step, with its duration", () =>
  logged((entries) =>
    Effect.gen(function* () {
      const fiber = yield* logStep("drain")(
        Effect.sleep("250 millis").pipe(Effect.as("drained")),
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("250 millis");
      expect(yield* Fiber.join(fiber)).toBe("drained");
      expect(lines(entries)).toEqual([
        "step=drain state=start",
        "step=drain state=ok ms=250",
      ]);
      expect(entries.map(({ date }) => date.getTime())).toEqual([0, 250]);
    }),
  ),
);

it.effect("keeps the result and error of the step, and logs a failure", () =>
  logged((entries) =>
    Effect.gen(function* () {
      const error = yield* logStep("swap")(Effect.fail("not ready")).pipe(
        Effect.flip,
      );
      expect(error).toBe("not ready");
      expect(lines(entries)).toEqual([
        "step=swap state=start",
        "step=swap state=failed ms=0",
      ]);
    }),
  ),
);

it.effect("logs a defect and an interruption as their own outcomes", () =>
  logged((entries) =>
    Effect.gen(function* () {
      yield* logStep("ready")(Effect.die("boom")).pipe(Effect.exit);
      const fiber = yield* logStep("rollback")(Effect.never).pipe(
        Effect.forkChild,
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(fiber);
      expect(lines(entries)).toEqual([
        "step=ready state=start",
        "step=ready state=defect ms=0",
        "step=rollback state=start",
        "step=rollback state=interrupted ms=0",
      ]);
    }),
  ),
);
