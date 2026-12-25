"use client";

import { cn } from "@vllnt/ui";

import type { InboxFilter } from "../model";
import { INBOX_FILTERS } from "../model";

export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[oklch(var(--shell-text-primary))]";

export const Header = ({ unread }: { readonly unread: number }) => (
  <header className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] px-[var(--shell-header-pad-x)]">
    <h1 className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
      Inbox
    </h1>
    <span
      aria-label={`${String(unread)} unread`}
      className={cn(META, "tabular-nums")}
    >
      {unread}
    </span>
    <span
      className={cn(
        META,
        "ml-auto hidden [@container(min-width:44rem)]:inline",
      )}
    >
      j k move · u unread · ↵ open
    </span>
  </header>
);

export const Tabs = ({
  counts,
  filter,
  onFilter,
}: {
  readonly counts: Readonly<Record<InboxFilter, number>>;
  readonly filter: InboxFilter;
  readonly onFilter: (filter: InboxFilter) => void;
}) => (
  <nav
    aria-label="Inbox filters"
    className="flex shrink-0 flex-wrap gap-1 border-b border-[oklch(var(--shell-divider))] px-3 py-1.5"
  >
    {INBOX_FILTERS.map((each) => (
      <button
        aria-pressed={filter === each.id}
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-x-1.5 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-meta)]",
          FOCUS,
          filter === each.id
            ? "bg-[oklch(var(--shell-rail-row-active))] text-[oklch(var(--shell-text-primary))]"
            : "text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]",
        )}
        key={each.id}
        onClick={() => {
          onFilter(each.id);
        }}
        type="button"
      >
        {each.label}
        <span className="tabular-nums text-[oklch(var(--shell-text-muted))]">
          {counts[each.id]}
        </span>
      </button>
    ))}
  </nav>
);
