import { useId } from "react";

import { cn } from "@vllnt/ui";
import { ChevronRight } from "lucide-react";

import { WindowedList } from "../../windowed-list";

import { SessionRowItem, type SessionRowItemProps } from "./session-row-item";
import type { PanelGroup, SessionHrefOf } from "./view";

export type GroupSectionProps = Pick<
  SessionRowItemProps,
  "compact" | "onAnswer" | "onFocus" | "onSelect"
> & {
  /** The person folded the rows away: the heading alone shows, with its count. */
  readonly collapsed: boolean;
  readonly group: PanelGroup;
  /** The address of a Session, so its row is a real link; absent keeps the rows buttons. */
  readonly hrefOf?: SessionHrefOf;
  /** A press on the heading folds the rows or opens them again. */
  readonly onToggle: () => void;
  readonly selectedId?: string;
  readonly tabStopId?: string;
};

export const GROUP_PAD = "px-[var(--shell-thread-pad-x)]";

const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)]";

/** The heading colour: the needs-you colour for what waits on the person, quiet for the rest. */
const labelTone = (urgent: boolean) =>
  urgent
    ? "text-[oklch(var(--status-needs-you))]"
    : "text-[oklch(var(--shell-text-secondary))]";

/** The needs-you count is dimmer in dark, as the reference draws it; in light the full colour keeps its contrast. */
const countTone = (urgent: boolean) =>
  urgent
    ? "text-[oklch(var(--status-needs-you))] dark:text-[oklch(var(--status-needs-you)/0.6)]"
    : "text-[oklch(var(--shell-text-muted))]";

/**
 * A group's caps heading, a button that folds or opens its rows: a chevron
 * that points down while open, the label and the count, which stays in
 * view while the person keeps the rows folded.
 */
const GroupHeading = ({
  collapsed,
  group,
  listId,
  onToggle,
}: Pick<GroupSectionProps, "collapsed" | "group" | "onToggle"> & {
  readonly listId: string;
}) => (
  <h3 className={cn(GROUP_PAD, "flex h-[var(--shell-thread-group-head-h)]")}>
    <button
      aria-controls={collapsed ? undefined : listId}
      aria-expanded={!collapsed}
      className={cn(
        CAPS,
        "-mx-1 flex min-w-0 items-center gap-x-1.5 rounded-[var(--radius-control)] px-1 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-ring",
        group.mono === true
          ? "font-mono normal-case tracking-normal"
          : undefined,
        labelTone(group.urgent),
      )}
      onClick={onToggle}
      type="button"
    >
      <ChevronRight
        aria-hidden="true"
        className={cn(
          "h-3 w-3 shrink-0 transition-transform",
          collapsed ? undefined : "rotate-90",
        )}
        strokeWidth={2}
      />
      <span className="truncate">{group.label}</span>
      <span className={cn("tabular-nums", countTone(group.urgent))}>
        {group.sessions.length}
      </span>
    </button>
  </h3>
);

/** A row's height before it renders: `--shell-thread-row-h`, 54 px; the list measures each one. */
const ROW_ESTIMATE = 54;

/**
 * One section: its heading with the count, then its rows unless folded. The
 * rows near the viewport render (`WindowedList`), and the row Tab reaches
 * stays rendered wherever the panel scrolls.
 */
export const GroupSection = ({
  collapsed,
  compact,
  group,
  hrefOf,
  onAnswer,
  onFocus,
  onSelect,
  onToggle,
  selectedId,
  tabStopId,
}: GroupSectionProps) => {
  const listId = useId();
  return (
    <section
      aria-label={group.label}
      className="pt-[var(--shell-thread-group-gap)]"
    >
      <GroupHeading
        collapsed={collapsed}
        group={group}
        listId={listId}
        onToggle={onToggle}
      />
      {collapsed ? null : (
        <WindowedList
          as="ul"
          className={GROUP_PAD}
          estimate={ROW_ESTIMATE}
          id={listId}
          items={group.sessions}
          {...(tabStopId === undefined ? {} : { keep: tabStopId })}
          keyOf={({ id }) => id}
          renderItem={(session) => {
            const href = hrefOf?.(session.id);
            return (
              <SessionRowItem
                compact={compact}
                {...(href === undefined ? {} : { href })}
                onAnswer={onAnswer}
                onFocus={onFocus}
                onSelect={onSelect}
                selected={session.id === selectedId}
                session={session}
                tabStop={session.id === tabStopId}
              />
            );
          }}
        />
      )}
    </section>
  );
};
