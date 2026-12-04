import process from "node:process";
import { createInterface, type Interface } from "node:readline/promises";
import { Writable } from "node:stream";

import * as Effect from "effect/Effect";

/** `secret` hides what the person types; `signal` withdraws a pending question. */
export type PromptOptions = {
  readonly secret?: boolean;
  readonly signal?: AbortSignal;
};

type PromptSession = {
  readonly lines: Interface;
  readonly state: { muted: boolean };
};

/** Standard error that stops echoing typed characters while `muted` holds. */
const promptStream = (state: { muted: boolean }) =>
  new Writable({
    write: (chunk: unknown, _encoding, done) => {
      if (
        !state.muted &&
        (typeof chunk === "string" || chunk instanceof Uint8Array)
      ) {
        process.stderr.write(chunk);
      }
      done();
    },
  });

const openPrompt = Effect.sync((): PromptSession => {
  const state = { muted: false };
  return {
    lines: createInterface({
      input: process.stdin,
      output: promptStream(state),
      terminal: true,
    }),
    state,
  };
});

const ask = (
  { lines, state }: PromptSession,
  question: string,
  options: PromptOptions,
) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: (interrupted) => {
      const pending = lines.question(question, {
        signal: options.signal ?? interrupted,
      });
      state.muted = options.secret === true;
      return pending;
    },
  }).pipe(
    Effect.map((answer) => {
      if (state.muted) process.stderr.write("\n");
      return answer.trim();
    }),
    Effect.catch(() =>
      Effect.andThen(
        Effect.sync(() => process.stderr.write("\n")),
        Effect.undefined,
      ),
    ),
  );

/**
 * Asks one question on the terminal. Questions go to standard error, which
 * keeps standard output for results; ended or withdrawn input answers
 * `undefined`, and interruption withdraws the question.
 */
export const promptLine = (
  question: string,
  options: PromptOptions = {},
): Effect.Effect<string | undefined> =>
  Effect.acquireUseRelease(
    openPrompt,
    (session) => ask(session, question, options),
    ({ lines }) =>
      Effect.sync(() => {
        lines.close();
      }),
  );

/** A person can answer prompts: both input and the prompt stream are terminals. */
/** Node leaves `isTTY` unset, not `false`, on a pipe. */
const isTerminal = (stream: { readonly isTTY?: boolean }): boolean =>
  stream.isTTY === true;

export const terminalIsInteractive = (): boolean =>
  isTerminal(process.stdin) && isTerminal(process.stderr);

/** Standard input is a terminal, so reading it would wait for a person to type. */
export const standardInputIsTerminal = (): boolean => isTerminal(process.stdin);

/** Standard output is a terminal, so status words may take colour. */
export const standardOutputIsTerminal = (): boolean =>
  isTerminal(process.stdout);
