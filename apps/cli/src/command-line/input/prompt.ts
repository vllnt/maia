import process from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/** `secret` hides what the person types; `signal` withdraws a pending question. */
export type PromptOptions = {
  readonly secret?: boolean;
  readonly signal?: AbortSignal;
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

/**
 * Asks one question on the terminal. Questions go to standard error, which
 * keeps standard output for results; ended or withdrawn input answers
 * `undefined`.
 */
export const promptLine = async (
  question: string,
  options: PromptOptions = {},
): Promise<string | undefined> => {
  const state = { muted: false };
  const lines = createInterface({
    input: process.stdin,
    output: promptStream(state),
    terminal: true,
  });
  try {
    const pending = lines.question(
      question,
      options.signal === undefined ? {} : { signal: options.signal },
    );
    state.muted = options.secret === true;
    const answer = await pending;
    if (state.muted) process.stderr.write("\n");
    return answer.trim();
  } catch {
    process.stderr.write("\n");
    return undefined;
  } finally {
    lines.close();
  }
};

/** A person can answer prompts: both input and the prompt stream are terminals. */
/** Node leaves `isTTY` unset, not `false`, on a pipe. */
const isTerminal = (stream: { readonly isTTY?: boolean }): boolean =>
  stream.isTTY === true;

export const terminalIsInteractive = (): boolean =>
  isTerminal(process.stdin) && isTerminal(process.stderr);
