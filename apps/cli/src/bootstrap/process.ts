import process from "node:process";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as Runtime from "effect/Runtime";

import type { CliIo } from "../command-line/index.js";
import {
  type BoundedStdinRequest,
  promptLine,
  standardInputIsTerminal,
  standardOutputIsTerminal,
  terminalIsInteractive,
} from "../command-line/input/index.js";

import { exitAfterOutput } from "./exit.js";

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
  stdinIsTerminal: standardInputIsTerminal(),
  stdout(text: string) {
    process.stdout.write(text);
  },
  stdoutIsTerminal: standardOutputIsTerminal(),
});

/**
 * Runs the process program on the one runtime, which keeps Node alive until
 * exitAfterOutput ends the process. Ctrl-C keeps Node's default termination,
 * as before.
 */
const runMain = Runtime.makeRunMain(constVoid);

export const runProcessMain = (program: Effect.Effect<number>): void => {
  runMain(exitAfterOutput(program, process), { disableErrorReporting: true });
};
