import { cn } from "@vllnt/ui";

import type { Member } from "../access";
import { EmptyState } from "../states";

import { EventList } from "./event-list";
import type { AuditEvent } from "./model";

import { ActionButton, Block, countText, META_TEXT, SECONDARY } from "..";

/** The log itself: the table or its empty state, then a button for older events. */
export const EventsBlock = ({
  emptyAction,
  members,
  now,
  onEmptyAction,
  onLoadOlder,
  onOpen,
  remaining,
  rows,
  total,
}: {
  readonly emptyAction?: "clear" | "widen";
  readonly members: readonly Member[];
  readonly now: number;
  readonly onEmptyAction: () => void;
  readonly onLoadOlder: () => void;
  readonly onOpen: (event: AuditEvent) => void;
  readonly remaining: number;
  readonly rows: readonly AuditEvent[];
  readonly total: number;
}) => (
  <Block count={total} title="Events">
    {rows.length === 0 ? (
      <EmptyState
        action={
          emptyAction === undefined ? undefined : (
            <ActionButton onClick={onEmptyAction}>
              {emptyAction === "widen"
                ? "Widen the range"
                : "Clear the filters"}
            </ActionButton>
          )
        }
        title="No events in this range"
      >
        Nothing matches these filters yet.
      </EmptyState>
    ) : (
      <EventList events={rows} members={members} now={now} onOpen={onOpen} />
    )}
    {remaining === 0 ? null : (
      <div className="border-t border-[oklch(var(--shell-divider))] px-4 py-2.5">
        <ActionButton onClick={onLoadOlder}>Load older</ActionButton>
        <span className={cn("ml-3", META_TEXT, SECONDARY)}>
          {countText(remaining, "event", "events")} more
        </span>
      </div>
    )}
  </Block>
);
