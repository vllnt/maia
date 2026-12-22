"use client";

import { Button } from "@vllnt/ui";
import { MessagesSquare, X } from "lucide-react";

import { SessionsGroups, type SessionsGroupsProps } from "./sessions-groups";

export type SessionsPanelProps = SessionsGroupsProps & {
  readonly onClose: () => void;
};

/** The header: the Sessions mark, the title and the close button. */
const PanelHeader = ({ onClose }: { readonly onClose: () => void }) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] pl-[var(--shell-header-pad-x)] pr-0.5 md:pr-2.5">
    <MessagesSquare
      aria-hidden="true"
      className="h-[var(--shell-header-icon)] w-[var(--shell-header-icon)] shrink-0 text-[oklch(var(--shell-text-secondary))]"
      strokeWidth={1.5}
    />
    <h2 className="flex-1 truncate text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]">
      Sessions
    </h2>
    <Button
      aria-label="Close Sessions"
      className="h-11 w-11 shrink-0 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))] md:h-[var(--shell-header-btn)] md:w-[var(--shell-header-btn)]"
      onClick={onClose}
      size="icon"
      type="button"
      variant="ghost"
    >
      <X aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.5} />
    </Button>
  </header>
);

/**
 * The right panel on its own: a header with a close button over the Sessions
 * groups. A dock that holds the groups in a tab uses `SessionsGroups` and its
 * own header instead.
 */
export const SessionsPanel = ({ onClose, ...groups }: SessionsPanelProps) => (
  <section
    aria-label="Sessions"
    className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))] font-[family-name:var(--shell-font-sans)] text-[oklch(var(--shell-text-primary))]"
  >
    <PanelHeader onClose={onClose} />
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
      <SessionsGroups {...groups} />
    </div>
  </section>
);
