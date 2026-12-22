import { useId } from "react";

import { ListGroupHeading } from "../../../rows";
import { WindowedList } from "../../../windowed-list";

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

/** A row's height before it renders: `--shell-thread-row-h` (54 px), or `--shell-row-h` (36 px) compact; the list measures each one. */
const estimateOf = (compact: boolean) => (compact ? 36 : 54);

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
      <div className={GROUP_PAD}>
        <ListGroupHeading
          count={group.sessions.length}
          label={group.label}
          name={group.mono === true}
          toggle={{ collapsed, controls: listId, onToggle }}
          urgent={group.urgent}
        />
      </div>
      {collapsed ? null : (
        <WindowedList
          as="ul"
          className={GROUP_PAD}
          estimate={estimateOf(compact)}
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
