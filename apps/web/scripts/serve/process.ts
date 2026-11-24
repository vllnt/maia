import process from "node:process";

import { Cause, type Effect, Exit } from "effect";
import * as Runtime from "effect/Runtime";

const runMain = Runtime.makeRunMain(({ fiber, teardown }) => {
  const stop = () => {
    fiber.interruptUnsafe();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  fiber.addObserver((exit) => {
    teardown(exit, (code) => {
      process.exitCode = code;
    });
  });
});

/**
 * Runs `program` as the process's one program. SIGINT and SIGTERM interrupt
 * it, so its finalizers run, and the process ends with the code the program
 * returns, `interruptedCode` when a signal ended it, or 1 for a defect.
 */
export const runProcess = (
  program: Effect.Effect<number>,
  interruptedCode: number,
): void => {
  runMain(program, {
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      if (Exit.isSuccess(exit))
        onExit(typeof exit.value === "number" ? exit.value : 0);
      else onExit(Cause.hasInterruptsOnly(exit.cause) ? interruptedCode : 1);
    },
  });
};
