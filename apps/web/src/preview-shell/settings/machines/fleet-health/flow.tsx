import { cn } from "@vllnt/ui";

import { TONE_TEXT } from "../..";
import {
  ActionButton,
  ConfirmDialog,
  Item,
  META_TEXT,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../..";
/** What the person confirms: the Node's preview in words. */
export type Review = {
  readonly confirm: string;
  readonly description: string;
  readonly title: string;
};

/**
 * Where a preview → confirm → receipt change stands. It moves one way: the
 * person asks, the Node previews, the person confirms in a dialog that
 * repeats the preview, the Node answers with a receipt or refuses.
 */
export type FlowState =
  | { readonly review: Review; readonly step: "review" }
  | { readonly step: "confirming" }
  | { readonly step: "done"; readonly text: string }
  | { readonly step: "failed"; readonly text: string }
  | { readonly step: "idle" }
  | { readonly step: "previewing" };

/** A flow's state and the presses that move it. */
export type FlowControls = {
  readonly onAsk: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly state: FlowState;
};

const BUSY_LABEL: Partial<Record<FlowState["step"], string>> = {
  confirming: "Confirming…",
  previewing: "Asking the Node…",
};

/** The outcome under a row: the receipt, or the Node's words for a refusal. */
const Outcome = ({ state }: { readonly state: FlowState }) => {
  if (state.step === "done")
    return (
      <p className={cn("mt-2", META_TEXT, SECONDARY)} role="status">
        {state.text}
      </p>
    );
  if (state.step === "failed")
    return (
      <p className={cn("mt-2", META_TEXT, TONE_TEXT.broken)} role="alert">
        {state.text}
      </p>
    );
  return null;
};

/**
 * A change as a row: what it does and its button. The button asks the Node
 * for a preview; the dialog repeats it, and nothing changes until the
 * person confirms.
 */
export const FlowAction = ({
  controls: { onAsk, onCancel, onConfirm, state },
  detail,
  label,
}: {
  readonly controls: FlowControls;
  readonly detail: string;
  readonly label: string;
}) => {
  const busy = BUSY_LABEL[state.step];
  return (
    <Item>
      <div className="flex flex-col gap-y-2 sm:flex-row sm:items-center sm:justify-between sm:gap-x-4">
        <p className={cn("min-w-0", ROW_TEXT, PRIMARY)}>{detail}</p>
        <ActionButton disabled={busy !== undefined} onClick={onAsk}>
          {busy ?? label}
        </ActionButton>
      </div>
      <Outcome state={state} />
      <ConfirmDialog
        confirm={state.step === "review" ? state.review.confirm : label}
        description={state.step === "review" ? state.review.description : ""}
        onConfirm={onConfirm}
        onOpenChange={(open) => {
          if (!open) onCancel();
        }}
        open={state.step === "review"}
        title={state.step === "review" ? state.review.title : label}
      />
    </Item>
  );
};
