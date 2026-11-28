"use client";

import { useMemo } from "react";

import type { Effect } from "effect";

import type { Connection, WriteFailure } from "../connection";

import { type Command, type CommandState, useCommand } from "./use-command";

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

/** What a screen passes to run one change: the two programs and the words for the review and the receipt. */
export type FlowInput<TPreview, TReceipt, TReview> = {
  readonly confirm: (
    preview: TPreview,
  ) => Effect.Effect<TReceipt, WriteFailure, Connection>;
  readonly onDone: (receipt: TReceipt) => void;
  readonly preview: () => Effect.Effect<TPreview, WriteFailure, Connection>;
  readonly receipt: (receipt: TReceipt) => string;
  readonly review: (preview: TPreview) => TReview;
};

/**
 * Lets one confirmation through per preview: `pass` says yes once, until
 * `open` on the next ask. The screen's state lags a render behind, so two
 * presses in one tick both see the preview; the latch does not.
 */
export type ConfirmLatch = {
  readonly open: () => void;
  readonly pass: () => boolean;
};

/** A latch that starts open. */
export const makeConfirmLatch = (): ConfirmLatch => {
  let sent = false;
  return {
    open: () => {
      sent = false;
    },
    pass: () => {
      if (sent) return false;
      sent = true;
      return true;
    },
  };
};

/** The presses of one change over its two commands, outside React; `useFlow` keeps one latch per screen. */
export const flowControls = <TPreview, TReceipt, TReview>(
  commands: {
    readonly confirm: Command<TReceipt>;
    readonly latch: ConfirmLatch;
    readonly preview: Command<TPreview>;
  },
  input: FlowInput<TPreview, TReceipt, TReview>,
): FlowControls<TReview> => {
  const { confirm, latch, preview } = commands;
  return {
    onAsk: () => {
      latch.open();
      confirm.reset();
      preview.run(input.preview());
    },
    onCancel: () => {
      preview.reset();
    },
    onConfirm: () => {
      if (preview.state.status !== "done" || !latch.pass()) return;
      confirm.run(input.confirm(preview.state.value), input.onDone);
      preview.reset();
    },
    state: stepOf(preview.state, confirm.state, input),
  };
};

/**
 * Runs one preview → confirm → receipt change for a screen. `preview` builds
 * the program from the inputs of the moment the person asks; the
 * confirmation repeats the Node's preview and goes to the Node once, and
 * `onDone` gets the receipt.
 */
export const useFlow = <TPreview, TReceipt, TReview>(
  input: FlowInput<TPreview, TReceipt, TReview>,
): FlowControls<TReview> => {
  const preview = useCommand<TPreview>();
  const confirm = useCommand<TReceipt>();
  const latch = useMemo(() => makeConfirmLatch(), []);
  return flowControls({ confirm, latch, preview }, input);
};
