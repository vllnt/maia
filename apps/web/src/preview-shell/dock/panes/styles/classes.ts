import type { CheckStatus, DockId, FileChange } from "../..";

/** Type and colour roles the panes share, all on the shell tokens (SPEC.md sections 2 and 3). */
export const ROW_TEXT =
  "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
export const META_TEXT =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";
export const MONO = "font-mono text-[12px] leading-[18px]";
export const PRIMARY = "text-[oklch(var(--shell-text-primary))]";
export const MUTED = "text-[oklch(var(--shell-text-muted))]";
export const DIVIDER = "border-[oklch(var(--shell-divider))]";
export const HOVER = "hover:bg-[oklch(var(--shell-row-hover))]";
export const SELECTED = "bg-[oklch(var(--shell-row-hover))]";
export const PAD_X = "px-[var(--shell-thread-pad-x)]";
export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] focus-visible:ring-inset";

/** A pane split in two: side by side in the wide bottom drawer, stacked in the right dock and on phones. */
export const splitOf = (dock: DockId) =>
  dock === "bottom" ? "flex-col md:flex-row" : "flex-col";

/** The edge between the two halves of a split. */
export const splitEdgeOf = (dock: DockId) =>
  dock === "bottom" ? "border-b md:border-b-0 md:border-r" : "border-b";

export const STATUS_TONE: Readonly<Record<CheckStatus, string>> = {
  failed: "text-[oklch(var(--status-failed))]",
  passed: "text-[oklch(var(--status-done))]",
  pending: "text-[oklch(var(--status-needs-you))]",
  running: "text-[oklch(var(--status-unread))]",
  skipped: "text-[oklch(var(--shell-text-muted))]",
};

/** Git's one-letter mark and its colour. */
export const CHANGE_MARK: Readonly<
  Record<FileChange, { readonly letter: string; readonly tone: string }>
> = {
  added: { letter: "A", tone: "text-[oklch(var(--status-done))]" },
  deleted: { letter: "D", tone: "text-[oklch(var(--status-failed))]" },
  modified: { letter: "M", tone: "text-[oklch(var(--status-needs-you))]" },
  renamed: { letter: "R", tone: "text-[oklch(var(--status-unread))]" },
};
