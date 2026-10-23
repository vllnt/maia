import { closeSync, openSync } from "node:fs";
import { createInterface, type Interface } from "node:readline";
import { isatty, ReadStream, WriteStream } from "node:tty";

import * as Effect from "effect/Effect";

export type TerminalAnswer = "confirmed" | "declined" | "unavailable";

export type TerminalRequest = {
  readonly description: string;
  readonly expected: string;
};

export type ConfirmOnTerminal = (
  request: TerminalRequest,
) => Effect.Effect<TerminalAnswer>;

const CONTROLLING_TERMINAL = "/dev/tty";

const openDescriptor = (flags: "r" | "w"): number => {
  const descriptor = openSync(CONTROLLING_TERMINAL, flags);
  if (isatty(descriptor)) return descriptor;
  closeSync(descriptor);
  throw new TypeError("The controlling terminal is not a terminal.");
};

const destroyOnRelease = (stream: ReadStream | WriteStream) =>
  Effect.sync(() => {
    stream.destroy();
  });

const openInput = Effect.acquireRelease(
  Effect.try(() => new ReadStream(openDescriptor("r"))),
  destroyOnRelease,
);

const openOutput = Effect.acquireRelease(
  Effect.try(() => new WriteStream(openDescriptor("w"))),
  destroyOnRelease,
);

const openLines = Effect.gen(function* () {
  const input = yield* openInput;
  const output = yield* openOutput;
  return yield* Effect.acquireRelease(
    Effect.sync(() => createInterface({ input, output, terminal: true })),
    (lines) =>
      Effect.sync(() => {
        lines.close();
      }),
  );
});

const readAnswer = (lines: Interface, question: string) =>
  Effect.callback<string | undefined>((resume) => {
    const ended = () => {
      resume(Effect.undefined);
    };
    lines.once("close", ended);
    lines.once("SIGINT", ended);
    lines.question(question, (answer) => {
      resume(Effect.succeed(answer));
    });
    return Effect.sync(() => {
      lines.off("close", ended);
      lines.off("SIGINT", ended);
    });
  });

export const confirmOnControllingTerminal: ConfirmOnTerminal = ({
  description,
  expected,
}) =>
  Effect.gen(function* () {
    const lines = yield* openLines;
    const answer = yield* readAnswer(
      lines,
      `${description}\nType ${expected} to confirm, or anything else to cancel: `,
    );
    return answer?.trim() === expected
      ? ("confirmed" as const)
      : ("declined" as const);
  }).pipe(
    Effect.scoped,
    Effect.orElseSucceed(() => "unavailable" as const),
  );
