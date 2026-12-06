"use client";

import { cn } from "@vllnt/ui";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { WindowedList } from "../../windowed-list";
import { useCompact } from "../people";

import { type HomeGroup, type HomeRow, showsProjectChips } from "./list";
import { HomeRowItem } from "./row";

export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const BUTTON =
  "rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2 py-0.5 text-[length:var(--shell-fs-meta)] hover:bg-[oklch(var(--shell-row-hover))]";
const CAPS =
  "sticky top-0 z-[1] flex h-6 items-center gap-x-2 bg-[oklch(var(--shell-canvas))] px-2 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] uppercase tracking-[var(--shell-caps-tracking)]";

/** A heading's colour: the needs-you yellow, the failed red, else quiet. */
const toneOf = (id: HomeGroup["id"]) => {
  if (id === "needs-you") return "text-[oklch(var(--status-needs-you))]";
  if (id === "failed") return "text-[oklch(var(--status-failed-text))]";
  return "text-[oklch(var(--shell-text-secondary))]";
};

/** The heading line: the title, the Session count, and the count that waits on the person (`waitingOf`, the rail's count). */
export const Heading = ({
  more = false,
  needsYou,
  onNew,
  total,
}: {
  /** The Node holds more Sessions than the page read: the count reads "‹n›+". */
  readonly more?: boolean;
  readonly needsYou: number;
  readonly onNew: () => void;
  readonly total: number;
}) => (
  <div className="flex min-w-0 items-center gap-x-3">
    <h1 className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
      Sessions
    </h1>
    <span className={cn(META, "tabular-nums")}>
      {more ? `${String(total)}+` : total}
    </span>
    {needsYou === 0 ? null : (
      <span className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-needs-you))]">
        {needsYou} need you
      </span>
    )}
    <button
      className={cn(BUTTON, "ml-auto")}
      onClick={onNew}
      title="N or Mod+Enter"
      type="button"
    >
      New Session
    </button>
  </div>
);

/** A line in place of the list. */
export const Note = ({ children }: { readonly children: ReactNode }) => (
  <p className={cn(META, "px-2 py-6")} role="status">
    {children}
  </p>
);

/** The selection's actions: Archive every selected Session (with Undo), or clear. */
export const SelectionBar = ({
  count,
  onArchive,
  onClear,
}: {
  readonly count: number;
  readonly onArchive?: () => void;
  readonly onClear: () => void;
}) => (
  <div className={cn(META, "flex items-center gap-x-2")} role="status">
    <span>{count} selected</span>
    {onArchive === undefined ? null : (
      <button className={BUTTON} onClick={onArchive} type="button">
        Archive
      </button>
    )}
    <button className={BUTTON} onClick={onClear} title="Escape" type="button">
      Clear
    </button>
  </div>
);

export type GroupListProps = {
  readonly activeId?: string;
  readonly groups: readonly HomeGroup[];
  /** Each Session's address by id; the list skips a row the map lacks. */
  readonly hrefs: ReadonlyMap<string, string>;
  readonly links: Map<string, HTMLAnchorElement>;
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly onFocus: (id: string) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onOpen: (id: string) => void;
  readonly onRetry: (row: HomeRow) => void;
  readonly selected: ReadonlySet<string>;
};

type GroupProps = Omit<GroupListProps, "groups" | "listRef" | "onKeyDown"> & {
  /** A row's height before it renders, in px. */
  readonly estimate: number;
  readonly group: HomeGroup;
  readonly showChips: boolean;
  readonly tabStopId?: string;
};

/**
 * A row's height before it renders: one 28 px line; on a phone, 50 px for
 * a row whose status line wraps under its title, 30 px for one without.
 * The list measures each one; a close guess keeps the rows above the
 * viewport from moving as they measure.
 */
const ROW_ESTIMATE = 30;
const PHONE_ROW_ESTIMATE = 50;

const keyOfRow = ({ session }: HomeRow) => session.id;

/**
 * One group: a caps heading with its count over its rows. The rows near
 * the viewport render (`WindowedList`), and the row Tab reaches stays
 * rendered wherever the page scrolls.
 */
const Group = ({
  estimate,
  group,
  hrefs,
  links,
  onFocus,
  onOpen,
  onRetry,
  selected,
  showChips,
  tabStopId,
}: GroupProps) => (
  <section aria-label={group.label}>
    <h2 className={cn(CAPS, toneOf(group.id))}>
      {group.label}
      <span className="tabular-nums">{group.rows.length}</span>
    </h2>
    <WindowedList
      as="ul"
      estimate={estimate}
      items={group.rows.filter(({ session }) => hrefs.has(session.id))}
      {...(tabStopId === undefined ? {} : { keep: tabStopId })}
      keyOf={keyOfRow}
      renderItem={(row) => {
        const { id, status } = row.session;
        return (
          <HomeRowItem
            active={tabStopId === id}
            href={hrefs.get(id) ?? ""}
            linkRef={(element) => {
              if (element === null) links.delete(id);
              else links.set(id, element);
            }}
            onFocus={() => {
              onFocus(id);
            }}
            onOpen={() => {
              onOpen(id);
            }}
            {...(status === "failed"
              ? {
                  onRetry: () => {
                    onRetry(row);
                  },
                }
              : {})}
            row={row}
            selected={selected.has(id)}
            showChip={showChips}
          />
        );
      }}
    />
  </section>
);

/**
 * The groups as one list of links, as the Sessions panel is: Tab reaches one
 * row (the one the keys stand on, else the first), and the list's own keys
 * move, open and select. Rows hold a link and Retry, so they are list items,
 * not options; the selected rows' links say so with `aria-current`.
 */
export const GroupList = ({
  activeId,
  groups,
  listRef,
  onKeyDown,
  ...rest
}: GroupListProps) => {
  const tabStopId = activeId ?? groups[0]?.rows[0]?.session.id;
  const showChips = showsProjectChips(groups.flatMap(({ rows }) => rows));
  const estimate = useCompact() ? PHONE_ROW_ESTIMATE : ROW_ESTIMATE;
  return (
    <section aria-label="Sessions">
      {/* The wrapper takes the list's keys: every row's key bubbles up to its one handler. */}
      <div
        className="outline-none"
        data-home-list=""
        onKeyDown={onKeyDown}
        ref={listRef}
        role="presentation"
        tabIndex={-1}
      >
        {groups.map((group) => (
          <Group
            estimate={estimate}
            group={group}
            key={group.id}
            showChips={showChips}
            {...rest}
            {...(tabStopId === undefined ? {} : { tabStopId })}
          />
        ))}
      </div>
    </section>
  );
};
