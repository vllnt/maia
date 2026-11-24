import type { RollbackPreview, RollbackReceipt } from "./commands";

/**
 * Where a rollback stands. It moves one way: a person asks, the Node
 * previews, the person confirms in a dialog that names the preview, the Node
 * records the request and gives a receipt. A refusal at either step ends the
 * flow with the Node's words.
 */
export type RollbackFlow =
  | { readonly preview: RollbackPreview; readonly step: "confirming" }
  | { readonly preview: RollbackPreview; readonly step: "review" }
  | { readonly receipt: RollbackReceipt; readonly step: "requested" }
  | { readonly step: "failed"; readonly text: string }
  | { readonly step: "idle" }
  | { readonly step: "previewing" };

export type RollbackEvent =
  | { readonly preview: RollbackPreview; readonly type: "previewed" }
  | { readonly receipt: RollbackReceipt; readonly type: "answered" }
  | { readonly text: string; readonly type: "refused" }
  | { readonly type: "asked" }
  | { readonly type: "cancelled" }
  | { readonly type: "confirmed" };

export const NO_ROLLBACK: RollbackFlow = { step: "idle" };

/** Whether a command of the flow is in flight, so another press waits. */
export const isBusy = (flow: RollbackFlow): boolean =>
  flow.step === "previewing" || flow.step === "confirming";

/** Whether the flow has ended and shows its outcome, which a new ask or a dismissal clears. */
const hasEnded = (flow: RollbackFlow): boolean =>
  flow.step === "failed" || flow.step === "requested";

/** The next state of a rollback; an event that does not fit the state changes nothing. */
export const nextRollback = (
  flow: RollbackFlow,
  event: RollbackEvent,
): RollbackFlow => {
  switch (event.type) {
    case "asked":
      return flow.step === "idle" || hasEnded(flow)
        ? { step: "previewing" }
        : flow;
    case "previewed":
      return flow.step === "previewing"
        ? { preview: event.preview, step: "review" }
        : flow;
    case "confirmed":
      return flow.step === "review"
        ? { preview: flow.preview, step: "confirming" }
        : flow;
    case "answered":
      return flow.step === "confirming"
        ? { receipt: event.receipt, step: "requested" }
        : flow;
    case "refused":
      return isBusy(flow) ? { step: "failed", text: event.text } : flow;
    case "cancelled":
      return flow.step === "review" || hasEnded(flow) ? NO_ROLLBACK : flow;
  }
};
