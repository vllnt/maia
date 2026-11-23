import { useState } from "react";

import { Effect } from "effect";

import {
  advance,
  beginPreview,
  type Held,
  type PreviewConfirmRun,
  type PreviewConfirmState,
  type Transition,
} from "./preview.js";
import { useSingleFlight } from "./use-single-flight.js";

/** What a screen holds of one preview-then-confirm command. */
export type PreviewConfirmHandle<TInput, TPreview, TReceipt> = {
  /** Sends the confirmation of the held preview; no effect unless the state is `previewed`. */
  readonly confirm: () => void;
  /** Back to `idle`, dropping any preview; no effect while a request is in flight. */
  readonly reset: () => void;
  /** After a failure: sends the same request again, under the same command ID. */
  readonly retry: () => void;
  /** Asks the Node for a preview of a new command, under a fresh command ID; no effect while a request is in flight. */
  readonly start: (input: TInput) => void;
  readonly state: PreviewConfirmState<TPreview, TReceipt>;
};

const IDLE = { state: { status: "idle" } } as const;

/**
 * Runs a preview-then-confirm operation, such as `routine.create.preview` and
 * `.confirm`. The state holds the preview as the Node returned it and the
 * confirmation sends it back: the screen shows nothing the Node did not say.
 * A confirmation the Node refuses (the preview expired, or what it saw
 * changed) drops the preview, and the person starts again from a new one.
 * `retry` after an unanswered confirmation sends the same confirmation under
 * the same command ID. One request at most is in flight, and nothing retries
 * on its own.
 */
export const usePreviewConfirm = <TInput, TPreview, TReceipt>(
  run: PreviewConfirmRun<TInput, TPreview, TReceipt>,
): PreviewConfirmHandle<TInput, TPreview, TReceipt> => {
  const [transition, setTransition] =
    useState<Transition<TInput, TPreview, TReceipt>>(IDLE);
  const { held, state } = transition;
  const flight = useSingleFlight();
  const send = (next: Held<TInput, TPreview>) =>
    advance(run, next, setTransition);
  return {
    confirm: () => {
      if (held?.stage === "confirm" && state.status === "previewed")
        flight.launch(send(held));
    },
    reset: () => {
      if (!flight.busy()) setTransition(IDLE);
    },
    retry: () => {
      if (held !== undefined && state.status === "failed")
        flight.launch(send(held));
    },
    start: (input) => {
      flight.launch(
        Effect.flatMap(beginPreview<TInput, TPreview>(input), send),
      );
    },
    state,
  };
};
