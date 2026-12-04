"use client";

import { cn } from "@vllnt/ui";

import { ActionButton, ConfirmDialog, META_TEXT, SECONDARY } from "../settings";
import { TONE_TEXT } from "../settings";
import type { FlowControls, FlowState } from "../skills";

const BUSY: Partial<Record<FlowState["step"], string>> = {
  confirming: "Confirming…",
  previewing: "Asking the Node…",
};

/** What a flow left to say: the Node's receipt, its refusal, or the conflict that blocks a confirm. */
export const FlowOutcome = ({
  className,
  state,
}: {
  readonly className?: string;
  readonly state: FlowState;
}) => {
  if (state.step === "done")
    return (
      <p className={cn(META_TEXT, SECONDARY, className)} role="status">
        {state.text}
      </p>
    );
  if (state.step === "failed")
    return (
      <div className={cn(META_TEXT, className)} role="alert">
        <p className={TONE_TEXT.broken}>{state.text}</p>
        {state.detail === undefined ? null : (
          <details className={cn("mt-1", SECONDARY)}>
            <summary className="cursor-pointer select-none">
              What the Node said
            </summary>
            <span className="mt-0.5 block [overflow-wrap:anywhere]">
              {state.detail}
            </span>
          </details>
        )}
      </div>
    );
  if (state.step === "review" && state.review.blocked !== undefined)
    return (
      <p className={cn(META_TEXT, TONE_TEXT.broken, className)} role="alert">
        {state.review.blocked}
      </p>
    );
  return null;
};

/** The dialog that repeats the Node's preview; nothing changes until the person confirms. */
export const FlowDialog = ({
  controls: { onCancel, onConfirm, state },
  label,
}: {
  readonly controls: FlowControls;
  readonly label: string;
}) => {
  const review = state.step === "review" ? state.review : undefined;
  return (
    <ConfirmDialog
      confirm={review?.confirm ?? label}
      description={review?.description ?? ""}
      onConfirm={onConfirm}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open={review !== undefined && review.blocked === undefined}
      title={review?.title ?? label}
    />
  );
};

/**
 * A compact preview → confirm → receipt button: it asks the Node for a
 * preview, the dialog repeats it, and the Node's receipt or refusal shows
 * under it.
 */
export const FlowButton = ({
  controls,
  disabled = false,
  label,
  onAsk,
}: {
  readonly controls: FlowControls;
  readonly disabled?: boolean;
  readonly label: string;
  /** What the button sends; the flow's own `onAsk` when absent. */
  readonly onAsk?: () => void;
}) => {
  const busy = BUSY[controls.state.step];
  return (
    <span className="inline-flex flex-col items-start gap-y-1">
      <ActionButton
        disabled={disabled || busy !== undefined}
        onClick={onAsk ?? controls.onAsk}
      >
        {busy ?? label}
      </ActionButton>
      <FlowOutcome state={controls.state} />
      <FlowDialog controls={controls} label={label} />
    </span>
  );
};
