import { nextCompactId } from "@maiaos/client-core/id-generator";
import { Effect } from "effect";

import { type CommandFailure, failureOf } from "./failure.js";

/** What one request of a command carries to the SDK call: the command's identity and the request options. */
export type CommandCall = {
  /** The command's ID: the same for every request of one command, retries included. */
  readonly commandId: string;
  /** Pass these as the options of the SDK call. */
  readonly options: {
    readonly messageId: string;
    readonly signal: AbortSignal;
  };
};

/**
 * One SDK call of a command, from the person's input. Return the SDK's
 * promise unchanged and put `call.commandId` in the parameters that take one;
 * the helper lifts it into an Effect and maps its failure.
 */
export type CommandRun<TInput, TReceipt> = (
  input: TInput,
  call: CommandCall,
) => Promise<TReceipt>;

/** One command: what the person asked, under the ID the Node deduplicates it by. */
export type Attempt<TInput> = {
  readonly commandId: string;
  readonly input: TInput;
};

/** A failed command as a screen's state: `status`, the failure's `reason`, and its `message` when `invalid`. */
export type Failed = CommandFailure & { readonly status: "failed" };

/** The state of a command that failed. */
export const failed = (failure: CommandFailure): Failed => ({
  ...failure,
  status: "failed",
});

/** Where a command is: not started, in flight, done with the SDK's answer, or failed. */
export type CommandState<TReceipt> =
  | Failed
  | { readonly receipt: TReceipt; readonly status: "done" }
  | { readonly status: "idle" }
  | { readonly status: "running" };

/** A command's state with the attempt a retry sends again; `attempt` is absent before the first request. */
export type Progress<TInput, TReceipt> = {
  readonly attempt?: Attempt<TInput>;
  readonly state: CommandState<TReceipt>;
};

/** A request's end: what the Node answered, or why it did not. */
export type Outcome<TValue> =
  | { readonly failure: CommandFailure; readonly ok: false }
  | { readonly ok: true; readonly value: TValue };

/** How long a request waits for the Node before the screen calls it `offline`. */
const DEADLINE = "30 seconds";

const NO_ANSWER: CommandFailure = { reason: "offline" };

/** A new command: the input under a fresh command ID. */
export const beginCommand = <TInput>(
  input: TInput,
): Effect.Effect<Attempt<TInput>> =>
  Effect.map(nextCompactId("command"), (commandId) => ({ commandId, input }));

/**
 * One request of a command, sent once: a fresh message ID, the command's own
 * ID, a deadline that fails as `offline`, and the SDK's failure in the
 * screen's words. Interrupting it aborts the request. It never retries.
 */
const send = <TValue>(
  commandId: string,
  request: (call: CommandCall) => Promise<TValue>,
): Effect.Effect<TValue, CommandFailure> =>
  Effect.flatMap(nextCompactId("panel"), (messageId) =>
    Effect.tryPromise({
      catch: failureOf,
      try: (signal) => request({ commandId, options: { messageId, signal } }),
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: DEADLINE,
      orElse: () => Effect.fail(NO_ANSWER),
    }),
  );

/** Sends one request of a command and reports how it ended; it does not fail. */
export const settle = <TValue>(
  commandId: string,
  request: (call: CommandCall) => Promise<TValue>,
): Effect.Effect<Outcome<TValue>> =>
  Effect.match(send(commandId, request), {
    onFailure: (failure): Outcome<TValue> => ({ failure, ok: false }),
    onSuccess: (value): Outcome<TValue> => ({ ok: true, value }),
  });

const finished = <TReceipt>(
  outcome: Outcome<TReceipt>,
): CommandState<TReceipt> =>
  outcome.ok
    ? { receipt: outcome.value, status: "done" }
    : failed(outcome.failure);

/**
 * Sends one request of a command and reports its progress: `running`, then
 * `done` or `failed`. It reports each change to `publish` and does not fail.
 */
export const runAttempt = <TInput, TReceipt>(
  run: CommandRun<TInput, TReceipt>,
  attempt: Attempt<TInput>,
  publish: (progress: Progress<TInput, TReceipt>) => void,
): Effect.Effect<void> =>
  Effect.sync(() => {
    publish({ attempt, state: { status: "running" } });
  }).pipe(
    Effect.flatMap(() =>
      settle(attempt.commandId, (call) => run(attempt.input, call)),
    ),
    Effect.flatMap((outcome) =>
      Effect.sync(() => {
        publish({ attempt, state: finished(outcome) });
      }),
    ),
  );
