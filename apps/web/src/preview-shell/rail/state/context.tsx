"use client";

import { cn } from "@vllnt/ui";
import { ArrowLeft, type LucideIcon, Search } from "lucide-react";
import type { ReactNode } from "react";

import { ShellLink } from "../../navigation";

import { handleRailKey } from "./keys";
import {
  CAPS,
  ICON,
  ICON_SLOT,
  LABEL,
  ROW_ACTIVE,
  ROW_BASE,
  ROW_TALL,
  TEXT_DIM,
  TEXT_RAIL,
  TEXT_STRONG,
} from "./styles";

/*
 * The sidebar's contents outside the Workspace rail (Settings, an Agent's
 * settings): the same surface, rows and type as the rail, so swapping the
 * contents keeps the sidebar's width, handle and collapse.
 */

/** A filter field, in the place the rail's search field takes. */
export type SidebarFilter = {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
};

const FIELD = cn(
  "h-[var(--shell-rail-project-h)] w-full min-w-0 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] bg-transparent pl-[30px] pr-2 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] outline-none placeholder:text-[oklch(var(--shell-rail-text-dim))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]",
  TEXT_STRONG,
);

const FilterField = ({ label, onChange, value }: SidebarFilter) => (
  <label className="relative mt-1 block">
    <span className="sr-only">{label}</span>
    <Search
      aria-hidden="true"
      className={cn(
        ICON,
        "pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2",
        TEXT_DIM,
      )}
    />
    <input
      autoComplete="off"
      className={FIELD}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && value !== "") {
          event.preventDefault();
          onChange("");
        }
      }}
      placeholder="Filter…"
      spellCheck={false}
      type="search"
      value={value}
    />
  </label>
);

/** The way out of the context, at the top: "← Back to app", "← Back to ‹Agent›". */
const BackRow = ({
  href,
  label,
}: {
  readonly href: string;
  readonly label: string;
}) => (
  <ShellLink
    back
    className={cn(ROW_BASE, ROW_TALL, TEXT_RAIL)}
    data-rail-row=""
    href={href}
    onKeyDown={handleRailKey}
    title={label}
  >
    <span className={cn(ICON_SLOT, "justify-start")}>
      <ArrowLeft aria-hidden="true" className={ICON} strokeWidth={1.5} />
    </span>
    <span className={LABEL}>{label}</span>
  </ShellLink>
);

/**
 * The sidebar for a context: the way back, an optional filter and caps
 * title, then its rows (a navigation landmark), scrolling under them.
 */
export const SidebarPanel = ({
  back,
  children,
  filter,
  label,
  title,
}: {
  readonly back: { readonly href: string; readonly label: string };
  readonly children: ReactNode;
  readonly filter?: SidebarFilter;
  /** The name of the rows' navigation landmark. */
  readonly label: string;
  /** The caps header under the way back; absent shows none. */
  readonly title?: string;
}) => (
  <div className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-rail-bg))] px-[var(--shell-rail-pad-x)] font-[family-name:var(--shell-font-sans)]">
    <div className="shrink-0 pt-1.5">
      <BackRow href={back.href} label={back.label} />
      {filter === undefined ? null : <FilterField {...filter} />}
      {title === undefined ? null : (
        <p
          className={cn(
            "truncate px-[var(--shell-rail-row-pad-l)] pb-1 pt-3",
            CAPS,
          )}
          title={title}
        >
          {title}
        </p>
      )}
    </div>
    <nav
      aria-label={label}
      className="min-h-0 flex-1 overflow-y-auto pb-[var(--shell-rail-foot-gap)]"
    >
      {children}
    </nav>
  </div>
);

/** A caps group header over its rows. */
export const SidebarGroup = ({
  children,
  id,
  title,
}: {
  readonly children: ReactNode;
  readonly id: string;
  readonly title: string;
}) => (
  <div className="pt-3">
    <p
      className={cn("truncate px-[var(--shell-rail-row-pad-l)] pb-1", CAPS)}
      id={`sidebar-group-${id}`}
      title={title}
    >
      {title}
    </p>
    <ul aria-labelledby={`sidebar-group-${id}`} className="space-y-px">
      {children}
    </ul>
  </div>
);

/** One row of a context: a link, its icon and label, marked on its own page. */
export const SidebarLink = ({
  current,
  href,
  icon: Icon,
  label,
}: {
  readonly current: boolean;
  readonly href: string;
  readonly icon?: LucideIcon;
  readonly label: string;
}) => (
  <li>
    <ShellLink
      aria-current={current ? "page" : undefined}
      className={cn(
        ROW_BASE,
        ROW_TALL,
        current ? [ROW_ACTIVE, TEXT_STRONG] : TEXT_RAIL,
      )}
      data-rail-row=""
      href={href}
      onKeyDown={handleRailKey}
      title={label}
    >
      {Icon === undefined ? null : (
        <span className={cn(ICON_SLOT, "justify-start")}>
          <Icon aria-hidden="true" className={ICON} strokeWidth={1.5} />
        </span>
      )}
      <span className={LABEL}>{label}</span>
    </ShellLink>
  </li>
);

/** What a filter that matches nothing says, in place of the rows. */
export const SidebarEmpty = ({
  children,
}: {
  readonly children: ReactNode;
}) => (
  <p
    className={cn(
      "px-[var(--shell-rail-row-pad-l)] pt-3 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]",
      TEXT_DIM,
    )}
    role="status"
  >
    {children}
  </p>
);
