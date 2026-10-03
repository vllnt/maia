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
  if (stage === "sent" || stage === "started") return "positive" as const;
  if (stage === "refused") return "danger" as const;
  if (stage === "unknown") return "warning" as const;
  return "neutral" as const;
};

export const taskOf = (preview: CreationPreview, index: number): string =>
  preview.items[index]?.task ?? "(no first message)";

/**
 * One item's result line: the Node's refusal, an unconfirmed step's command
 * (which Retry sends again) and the receipt of its last committed step.
 */
export const outcomeDetail = ({
  error,
  receipts,
  stage,
}: CreationOutcome): string => {
  const committed = [receipts.create, receipts.start, receipts.send].filter(
    (receipt) => receipt !== undefined,
  );
  const last = committed.at(-1);
  const parts = [
    error === undefined
      ? undefined
      : `${error.operationId}: ${error.code ?? error.kind}`,
    stage === "unknown" && error?.commandId !== undefined
      ? `unconfirmed, command ${error.commandId}; Retry reuses it`
      : undefined,
  ];
  if (last !== undefined)
    parts.push(
      committed.length > 1
        ? `${String(committed.length)} receipts, last ${last.receiptId}`
        : `receipt ${last.receiptId}`,
    );
  return parts.filter((part) => part !== undefined).join(" · ");
};

/** Items a retry repeats with their original commands. */
export const unfinished = (outcomes: readonly CreationOutcome[]): boolean =>
  outcomes.some(
    (outcome) => outcome.stage === "unknown" || outcome.stage === "refused",
  );

/** Tasks longer than this show their head and an explicit size marker. */
const SHOWN_TASK_CHARACTERS = 2000;
const utf8 = new TextEncoder();

/** The whole task, or its head and "N bytes, truncated in this view". */
export const shownTask = (task?: string): string => {
  if (task === undefined) return "(no first message)";
  if (task.length <= SHOWN_TASK_CHARACTERS) return task;
  return `${task.slice(0, SHOWN_TASK_CHARACTERS)}… (${String(utf8.encode(task).byteLength)} bytes, truncated in this view; the full text is sent)`;
};

/** Where the batch lands, as the confirmation must show it. */
export const previewTarget = (
  preview: CreationPreview,
  projectName: string,
  expiry: (at: number) => string,
): readonly string[] => [
  `Project: ${projectName}`,
  `Checkout: ${preview.workspaceName}`,
  `Agent: ${preview.executor === "claude-code" ? "Claude Code" : "Codex"}`,
  `Account: ${preview.connection === undefined ? "Auto" : preview.connection.name}`,
  ...(preview.model === undefined ? [] : [`Model: ${preview.model}`]),
  preview.baseRef === undefined
    ? "Worktree: none"
    : `Worktree: from ${preview.baseRef}`,
  `Confirm by ${expiry(preview.expiresAt)}.`,
];
