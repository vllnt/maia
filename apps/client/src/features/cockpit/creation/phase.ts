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
  `Project: ${projectName} (${preview.projectId})`,
  `Execution Workspace: ${preview.workspaceName} (${preview.workspaceId})`,
  `Executor: ${preview.executor === "claude-code" ? "Claude Code" : "Codex"}`,
  `Account: ${preview.connection === undefined ? "the Node picks the account with the most usage left" : `${preview.connection.name} (${preview.connection.connectionId})`}`,
  ...(preview.model === undefined ? [] : [`Model: ${preview.model}`]),
  preview.baseRef === undefined
    ? "Worktree: none; Sessions run in the execution Workspace"
    : `Worktree: one per Session, from ${preview.baseRef}`,
  `Confirm before ${expiry(preview.expiresAt)}; the preview expires then.`,
];
