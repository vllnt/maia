import type {
  CreationOutcome,
  CreationPreview,
} from "@maiaos/client-core/cockpit";

type Ran = {
  readonly outcomes: readonly CreationOutcome[];
  readonly preview: CreationPreview;
};

export type CreationPhase =
  | (Ran & { readonly kind: "done" })
  | (Ran & { readonly kind: "running" })
  | { readonly kind: "draft" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "preview"; readonly preview: CreationPreview }
  | { readonly kind: "previewing" };

export const stageTone = (stage: CreationOutcome["stage"]) => {
  if (stage === "sent" || stage === "created") return "positive" as const;
  if (stage === "refused") return "danger" as const;
  if (stage === "unknown") return "warning" as const;
  return "neutral" as const;
};

export const taskOf = (preview: CreationPreview, index: number): string =>
  preview.items[index]?.task ?? "(no first message)";

export const outcomeDetail = (outcome: CreationOutcome): string => {
  if (outcome.error !== undefined)
    return `${outcome.error.operation}: ${outcome.error.code ?? outcome.error.reason}`;
  const session =
    outcome.sessionId === undefined ? "" : ` · ${outcome.sessionId}`;
  return `${String(outcome.receipts.length)} receipts${session}`;
};

/** Items a retry repeats with their original commands. */
export const unfinished = (outcomes: readonly CreationOutcome[]): boolean =>
  outcomes.some(
    (outcome) => outcome.stage === "unknown" || outcome.stage === "refused",
  );
