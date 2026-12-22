import { useState } from "react";

import { Effect } from "effect";

import {
  type Attempt,
  beginCommand,
  type CommandRun,
  type CommandState,
  type Progress,
  runAttempt,
} from "../command/index.js";
import { useSingleFlight } from "../command/index.js";

/** What a screen holds of one command. */
export type CommandHandle<TInput, TReceipt> = {
  /** Back to `idle`; no effect while a request is in flight. */
  readonly reset: () => void;
  /** After a failure: sends the same command again, under the same command ID. */
  readonly retry: () => void;
  /** Sends a new command, under a fresh command ID; no effect while a request is in flight. */
  readonly start: (input: TInput) => void;
  readonly state: CommandState<TReceipt>;
};

const IDLE = { state: { status: "idle" } } as const;

/**
 * Runs one consequential or mutating SDK call on the person's request.
 * `start` gives the command a fresh ID; `retry` sends the same command again
 * under the ID it had, so a Node that already ran it answers its receipt
 * instead of running it twice. Nothing retries on its own, and one request at
 * most is in flight. A request in flight is not cancelled when the screen
 * unmounts: the person asked for it.
 */
export const useCommand = <TInput, TReceipt>(
  run: CommandRun<TInput, TReceipt>,
): CommandHandle<TInput, TReceipt> => {
  const [progress, setProgress] = useState<Progress<TInput, TReceipt>>(IDLE);
  const { attempt, state } = progress;
  const flight = useSingleFlight();
  const send = (next: Attempt<TInput>) => runAttempt(run, next, setProgress);
  return {
    reset: () => {
      if (!flight.busy()) setProgress(IDLE);
    },
    retry: () => {
      if (attempt !== undefined && state.status === "failed")
        flight.launch(send(attempt));
    },
    start: (input) => {
      flight.launch(Effect.flatMap(beginCommand(input), send));
    },
    state,
  };
};
