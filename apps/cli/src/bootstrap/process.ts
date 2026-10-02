import process from "node:process";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Runtime from "effect/Runtime";

import type { CliIo } from "../command-line/index.js";
import {
  type BoundedStdinRequest,
  promptLine,
  terminalIsInteractive,
} from "../command-line/input/index.js";

/**
 * Node's Stdio service loads with the first read: on the startup path it
 * would cost every invocation about 13 ms.
 */
const readProcessStdin = (request: BoundedStdinRequest) =>
  Effect.promise(() => import("./stdio.js")).pipe(
    Effect.flatMap((stdio) => stdio.readStdin(request)),
  );

/** This process's terminal: standard input through the Stdio service, output written in order. */
export const processIo = (): CliIo => ({
  interactive: terminalIsInteractive(),
  prompt: promptLine,
  stderr(text: string) {
    process.stderr.write(text);
  },
  stdin: readProcessStdin,
  stdout(text: string) {
    process.stdout.write(text);
  },
});

const EXIT_INTERRUPTED = 130;

/**
 * Runs the process program on the one runtime and leaves its exit code for
 * Node to exit with once output drains. Ctrl-C keeps Node's default
 * termination, as before. An interrupted program exits 130 without output,
 * as a shell reports an interrupted command; an unexpected failure prints
 * its cause and exits 1.
 */
const runMain = Runtime.makeRunMain(({ fiber, teardown }) => {
  fiber.addObserver((exit) => {
    teardown(exit, (code) => {
      process.exitCode = code;
    });
  });
});

export const runProcessMain = (program: Effect.Effect<number>): void => {
  runMain(program, {
    disableErrorReporting: true,
    teardown: (exit, onExit) => {
      if (Exit.isSuccess(exit) && typeof exit.value === "number") {
        onExit(exit.value);
        return;
      }
      if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
        onExit(EXIT_INTERRUPTED);
        return;
      }
      if (Exit.isFailure(exit))
        process.stderr.write(`${Cause.pretty(exit.cause)}\n`);
      onExit(1);
    },
  });
};
