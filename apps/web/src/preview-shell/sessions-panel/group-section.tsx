import { cn } from "@vllnt/ui";

import { SessionRowItem, type SessionRowItemProps } from "./session-row-item";
import type { PanelGroup, SessionHrefOf } from "./view";

export type GroupSectionProps = Pick<
  SessionRowItemProps,
  "compact" | "onAnswer" | "onFocus" | "onSelect"
> & {
  readonly group: PanelGroup;
  /** The address of a Session, so its row is a real link; absent keeps the rows buttons. */
  readonly hrefOf?: SessionHrefOf;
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

/** One section: its caps heading with the count, then its rows. */
export const GroupSection = ({
  compact,
  group,
  hrefOf,
  onAnswer,
  onFocus,
  onSelect,
  selectedId,
  tabStopId,
}: GroupSectionProps) => (
  <section
    aria-label={group.label}
    className="pt-[var(--shell-thread-group-gap)]"
  >
    <h3
      className={cn(
        GROUP_PAD,
        CAPS,
        "flex h-[var(--shell-thread-group-head-h)] items-center gap-x-2",
        group.mono === true
          ? "font-mono normal-case tracking-normal"
          : undefined,
        labelTone(group.urgent),
      )}
    >
      {group.label}
      <span className={cn("tabular-nums", countTone(group.urgent))}>
        {group.sessions.length}
      </span>
    </h3>
    <ul className={GROUP_PAD}>
      {group.sessions.map((session) => {
        const href = hrefOf?.(session.id);
        return (
          <li key={session.id}>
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
          </li>
        );
      })}
    </ul>
  </section>
);
