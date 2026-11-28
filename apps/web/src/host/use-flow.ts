"use client";

import type { Effect } from "effect";

import type { Connection, WriteFailure } from "../connection";

import { type CommandState, useCommand } from "./use-command";

/**
 * Where a preview → confirm → receipt change stands: the person asks, the
 * Node previews, the person confirms in a dialog that repeats the preview,
 * and the Node answers with a receipt or refuses.
 */
export type FlowState<TReview> =
  | {
      /** The Node's own words, folded under `text` when the page says it plainer. */
      readonly detail?: string;
      readonly step: "failed";
      readonly text: string;
    }
  | { readonly review: TReview; readonly step: "review" }
  | { readonly step: "confirming" }
  | { readonly step: "done"; readonly text: string }
  | { readonly step: "idle" }
  | { readonly step: "previewing" };

/** A flow's state and the presses that move it. */
export type FlowControls<TReview> = {
  readonly onAsk: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly state: FlowState<TReview>;
};

/** A refusal as the flow's step, with the Node's own words when the page said it plainer. */
const failedStep = <TReview>(
  failed: Extract<CommandState<unknown>, { readonly status: "failed" }>,
): FlowState<TReview> => ({
  ...(failed.detail === undefined ? {} : { detail: failed.detail }),
  step: "failed",
  text: failed.text,
});

/** The step the two commands stand at: the confirmation first, then the preview. */
const stepOf = <TPreview, TReceipt, TReview>(
  preview: CommandState<TPreview>,
  confirm: CommandState<TReceipt>,
  words: {
    readonly receipt: (receipt: TReceipt) => string;
    readonly review: (preview: TPreview) => TReview;
  },
): FlowState<TReview> => {
  if (confirm.status === "running") return { step: "confirming" };
  if (confirm.status === "done")
    return { step: "done", text: words.receipt(confirm.value) };
  if (confirm.status === "failed") return failedStep(confirm);
  if (preview.status === "running") return { step: "previewing" };
  if (preview.status === "done")
    return { review: words.review(preview.value), step: "review" };
  if (preview.status === "failed") return failedStep(preview);
  return { step: "idle" };
};

/**
 * Runs one preview → confirm → receipt change for a screen. `preview` builds
 * the program from the inputs of the moment the person asks; the
 * confirmation repeats the Node's preview, and `onDone` gets the receipt.
 */
export const useFlow = <TPreview, TReceipt, TReview>(input: {
  readonly confirm: (
    preview: TPreview,
  ) => Effect.Effect<TReceipt, WriteFailure, Connection>;
  readonly onDone: (receipt: TReceipt) => void;
  readonly preview: () => Effect.Effect<TPreview, WriteFailure, Connection>;
  readonly receipt: (receipt: TReceipt) => string;
  readonly review: (preview: TPreview) => TReview;
}): FlowControls<TReview> => {
  const preview = useCommand<TPreview>();
  const confirm = useCommand<TReceipt>();
  const state = stepOf(preview.state, confirm.state, input);
  return {
    onAsk: () => {
      confirm.reset();
      preview.run(input.preview());
    },
    onCancel: () => {
      preview.reset();
    },
    onConfirm: () => {
      if (preview.state.status !== "done") return;
      confirm.run(input.confirm(preview.state.value), input.onDone);
      preview.reset();
    },
    state,
  };
};
