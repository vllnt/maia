import { cn } from "@vllnt/ui";

import { ShellLink as Link } from "../../navigation";

import { canSee } from "./access";
import type { MentionKind, MentionTarget, Viewer } from "./model";

/** The glyph of each mention kind (owner, 25 Nov): one look in chips, menus and rows. */
export const MENTION_GLYPHS: Readonly<Record<MentionKind, string>> = {
  agent: "◆",
  person: "○",
  project: "▣",
  session: "⌗",
  task: "☐",
  team: "⧉",
  workspace: "◉",
};

export const KIND_WORD: Readonly<Record<MentionKind, string>> = {
  agent: "Agent",
  person: "Person",
  project: "Project",
  session: "Session",
  task: "Task",
  team: "Team",
  workspace: "Workspace",
};

const CHIP =
  "inline-flex max-w-[min(16rem,100%)] items-center gap-x-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-bubble-bg))] px-1.5 align-baseline text-[length:var(--shell-fs-meta)] leading-[1.125rem] text-[oklch(var(--shell-text-primary))]";

/** What a chip says: its label, or "Restricted" once the viewer has lost access. */
export const chipTextOf = (target: MentionTarget, viewer: Viewer) =>
  canSee(viewer, target.scope)
    ? { label: target.label, restricted: false }
    : { label: "Restricted", restricted: true };

/**
 * A mention in text: the kind glyph and the label, linking to the object's
 * route. A target the viewer may not see reads "Restricted" and links nowhere.
 */
export const MentionChip = ({
  target,
  viewer,
}: {
  readonly target: MentionTarget;
  readonly viewer: Viewer;
}) => {
  const { label, restricted } = chipTextOf(target, viewer);
  const glyph = (
    <span aria-hidden="true" className="text-[oklch(var(--shell-text-muted))]">
      {MENTION_GLYPHS[target.kind]}
    </span>
  );
  if (restricted)
    return (
      <span
        aria-label={`${KIND_WORD[target.kind]}: restricted, you no longer have access`}
        className={cn(CHIP, "text-[oklch(var(--shell-text-muted))]")}
        title="You no longer have access"
      >
        {glyph}
        <span className="min-w-0 truncate italic">{label}</span>
      </span>
    );
  return (
    <Link
      aria-label={`${KIND_WORD[target.kind]}: ${label}`}
      className={cn(
        CHIP,
        "hover:border-[oklch(var(--shell-text-muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]",
      )}
      href={target.href}
    >
      {glyph}
      <span className="min-w-0 truncate">{label}</span>
    </Link>
  );
};
