"use client";

import { cn } from "@vllnt/ui";
import { Search } from "lucide-react";

import { handleRailKey } from "../state";
import { ICON, ROW_BASE } from "../state";

export type RailSearchProps = {
  readonly isMac: boolean;
  /** Opens the launcher, which does the searching. */
  readonly onSearch: () => void;
};

/** The shortcut hint: `⌘K` on a Mac, `Ctrl K` elsewhere. */
export const searchHintOf = (isMac: boolean) => (isMac ? "⌘K" : "Ctrl K");

/** A rail row's height, a hairline border and the dim text of a placeholder. */
const FIELD = cn(
  ROW_BASE,
  "h-[var(--shell-rail-project-h)] w-full gap-x-2 border-[oklch(var(--shell-divider))] pl-2.5 pr-2 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-rail-text-dim))]",
);

/**
 * The full-width field at the top of the rail: "Search…" and the shortcut.
 * The field is a button that opens the launcher, where the one search lives.
 * A click, Enter or Space opens it; focus alone does not, because the
 * launcher gives focus back to the field when it closes.
 */
export const RailSearch = ({ isMac, onSearch }: RailSearchProps) => (
  <button
    aria-haspopup="dialog"
    aria-keyshortcuts="Control+K Meta+K"
    className={FIELD}
    data-rail-row=""
    onClick={onSearch}
    onKeyDown={handleRailKey}
    type="button"
  >
    <Search aria-hidden="true" className={ICON} />
    <span className="min-w-0 flex-1 truncate">Search…</span>
    <kbd className="shrink-0 font-[family-name:var(--shell-font-sans)] text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]">
      {searchHintOf(isMac)}
    </kbd>
  </button>
);
