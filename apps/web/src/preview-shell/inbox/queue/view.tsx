"use client";

import { cn } from "@vllnt/ui";
import { Archive, ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";

import { ListRowBody, listRowClass } from "../../../rows";
import type { SessionRow } from "../..";
import { usePreviewStore, useShellNow } from "../../frame";
import { ageOf } from "../../goals";
import { useNavigate } from "../../navigation";
import {
  type Principal,
  PrincipalAvatar,
  principalOf,
  rosterOf,
} from "../../people";
import { SessionHoverCard } from "../../session-card";
import type { InboxFilter, InboxItem, InboxKind } from "../model";
import { INBOX_FILTERS, inboxBadgeOf, inboxCountsOf } from "../model";

import {
  type Change,
  Crumbs,
  InboxDetail,
  useCanArchive,
  useChange,
} from "./detail";
import { FOCUS, Header, META, Tabs } from "./header";
import { RunningSessions } from "./running";
import {
  type Inbox,
  sessionPropertyOf,
  useInbox,
  useTriageKeys,
} from "./state";
import { targetOf } from "./where";

/** An item's age, from the Node's last read. */
const Age = ({ at }: { readonly at: string }) => (
  <>{ageOf(at, useShellNow())}</>
);

const KIND_LABEL: Readonly<Record<InboxKind, string>> = {
  approval: "Approval",
  assignment: "Assigned",
  drift: "Goal",
  failure: "Failed",
  finished: "Finished",
  mention: "Mention",
  proposal: "Proposal",
  question: "Question",
  read: "To read",
  review: "Review",
  secret: "Secret",
};

const EMPTY: Readonly<Record<InboxFilter, string>> = {
  all: "Nothing needs you.",
  approvals: "No approvals wait for you.",
  assigned: "Nothing is assigned to you.",
  mentions: "No one mentioned you.",
};

/**
 * Archive on a row: one press archives the item's Session, with Undo. It
 * shows on hover and focus over the age.
 */
const RowArchive = ({
  name,
  onArchive,
}: {
  readonly name: string;
  readonly onArchive: () => void;
}) => (
  <button
    aria-keyshortcuts="E"
    aria-label={`Archive ${name}`}
    className={cn(
      "absolute right-2 top-1/2 inline-flex h-6 w-8 -translate-y-1/2 items-center justify-center rounded-[var(--radius-control)] bg-[oklch(var(--shell-row-hover))] text-[oklch(var(--shell-text-secondary))] hover:text-[oklch(var(--shell-text-primary))]",
      FOCUS,
      "opacity-0 group-focus-within/inbox-row:opacity-100 group-hover/inbox-row:opacity-100",
      // A touch screen has no hover: the button stays, beside the age, at a 44 px touch size.
      "[@media(hover:none)]:h-11 [@media(hover:none)]:w-11 [@media(hover:none)]:opacity-100",
    )}
    onClick={onArchive}
    // The list stays one Tab stop per row: E on the active row archives too.
    tabIndex={-1}
    title="Archive the Session (E)"
    type="button"
  >
    <Archive aria-hidden="true" className="h-3.5 w-3.5" />
  </button>
);

/** Who sent the item and what it says, the sender bold while unread. */
const TitleOf = ({
  item,
  name,
}: {
  readonly item: InboxItem;
  readonly name: string;
}) => (
  <>
    <span
      className={
        item.unread
          ? "font-[var(--shell-fw-semibold)]"
          : "font-[var(--shell-fw-medium)]"
      }
    >
      {name}
    </span>{" "}
    <span className="font-normal text-[oklch(var(--shell-text-soft))]">
      {item.summary}
    </span>
  </>
);

/** The item's kind, then where it happened. */
const SubtitleOf = ({ item }: { readonly item: InboxItem }) => (
  <span className="flex min-w-0 items-center gap-x-1.5">
    <span className="shrink-0">{KIND_LABEL[item.kind]}</span>
    <span aria-hidden="true">·</span>
    <Crumbs item={item} withWorkspace={false} />
  </span>
);

/** The row's button inside its Session's card, when the page lists that Session. */
const WithCard = ({
  children,
  session,
}: {
  readonly children: ReactNode;
  readonly session?: SessionRow;
}) =>
  session === undefined ? (
    children
  ) : (
    <SessionHoverCard session={session}>{children}</SessionHoverCard>
  );

const Row = ({
  active,
  actor,
  item,
  onArchive,
  onPress,
  session,
}: {
  readonly active: boolean;
  readonly actor?: Principal;
  readonly item: InboxItem;
  /** Archives the item's Session; absent where the item names none. */
  readonly onArchive?: () => void;
  readonly onPress: () => void;
  /** The Session the item names, when the page lists it: its card shows over the row. */
  readonly session?: SessionRow;
}) => (
  <li className="group/inbox-row relative">
    <WithCard {...(session === undefined ? {} : { session })}>
      <button
        aria-current={active ? "true" : undefined}
        className={cn(
          listRowClass({ selected: active, twoLines: true }),
          onArchive !== undefined && "[@media(hover:none)]:pr-14",
        )}
        data-inbox-row=""
        onClick={onPress}
        type="button"
      >
        <ListRowBody
          icon={
            actor === undefined ? undefined : (
              <PrincipalAvatar principal={actor} />
            )
          }
          status={
            item.unread ? (
              <span className="h-2 w-2 rounded-full bg-[oklch(var(--status-unread))]">
                <span className="sr-only">Unread</span>
              </span>
            ) : null
          }
          subtitle={<SubtitleOf item={item} />}
          time={<Age at={item.at} />}
          title={<TitleOf item={item} name={actor?.name ?? item.actorId} />}
          titleText={`${actor?.name ?? item.actorId} ${item.summary}`}
        />
      </button>
    </WithCard>
    {onArchive === undefined ? null : (
      <RowArchive name={actor?.name ?? item.actorId} onArchive={onArchive} />
    )}
  </li>
);

const List = ({
  change,
  inbox,
  roster,
}: {
  readonly change: Change;
  readonly inbox: Inbox;
  readonly roster: ReturnType<typeof rosterOf>;
}) => {
  const canArchive = useCanArchive();
  const { data } = usePreviewStore();
  return (
    <ul
      aria-label={`${INBOX_FILTERS.find(({ id }) => id === inbox.filter)?.label ?? "All"} items`}
    >
      {inbox.view.length === 0 ? (
        <li className={cn(META, "px-4 py-6")}>{EMPTY[inbox.filter]}</li>
      ) : null}
      {inbox.view.map((item, position) => (
        <Row
          active={position === inbox.index}
          actor={principalOf(roster, item.actorId)}
          item={item}
          key={item.id}
          {...sessionPropertyOf(data, item)}
          {...(canArchive(item)
            ? {
                onArchive: () => {
                  change(item, "archive");
                },
              }
            : {})}
          onPress={() => {
            inbox.setActive(position);
            inbox.act(item.id, "open");
            inbox.setPhoneDetail(true);
          }}
        />
      ))}
    </ul>
  );
};

const Pane = ({
  inbox,
  roster,
}: {
  readonly inbox: Inbox;
  readonly roster: ReturnType<typeof rosterOf>;
}) => {
  const { current, phoneDetail } = inbox;
  return (
    <div
      className={cn(
        "min-h-0 flex-1 overflow-y-auto",
        phoneDetail ? "block" : "hidden [@container(min-width:44rem)]:block",
      )}
    >
      {phoneDetail ? (
        <button
          className={cn(
            META,
            "flex h-10 items-center gap-x-1 px-3 [@container(min-width:44rem)]:hidden",
            FOCUS,
          )}
          onClick={() => {
            inbox.setPhoneDetail(false);
          }}
          type="button"
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          Inbox
        </button>
      ) : null}
      {current === undefined ? (
        <p
          className={cn(
            META,
            "hidden px-5 py-6 [@container(min-width:44rem)]:block",
          )}
        >
          Select an item to see it here.
        </p>
      ) : (
        <InboxDetail
          actor={principalOf(roster, current.actorId)}
          item={current}
        />
      )}
    </div>
  );
};

/**
 * The Inbox page (owner decision 31): one queue with All, Mentions,
 * Approvals and Assigned to me. Under All, the Sessions at work follow in
 * a Working section of their own, outside the queue and its counts. A split view on a wide window; a
 * full-screen list on a phone, where a row opens its detail full screen.
 */
export const InboxView = ({
  initialFilter = "all",
  workspaceId,
}: {
  readonly initialFilter?: InboxFilter;
  readonly workspaceId: string;
}) => {
  const navigate = useNavigate();
  const roster = rosterOf(workspaceId);
  const inbox = useInbox(workspaceId, initialFilter);
  const open = (item: InboxItem) => {
    inbox.act(item.id, "open");
    navigate(targetOf(item.place));
  };
  const change = useChange();
  useTriageKeys(inbox, open, change);
  const { choose: handleFilter, filter, items, phoneDetail } = inbox;
  return (
    <section
      aria-label="Inbox"
      className="flex h-full min-h-0 flex-col bg-[oklch(var(--shell-canvas))] font-[family-name:var(--shell-font-sans)] [container-type:inline-size]"
    >
      <Header unread={inboxBadgeOf(items)} />
      <Tabs
        counts={inboxCountsOf(items)}
        filter={filter}
        onFilter={handleFilter}
      />
      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "min-h-0 w-full overflow-y-auto [@container(min-width:44rem)]:w-[24rem] [@container(min-width:44rem)]:shrink-0 [@container(min-width:44rem)]:border-r [@container(min-width:44rem)]:border-[oklch(var(--shell-divider))]",
            phoneDetail ? "hidden [@container(min-width:44rem)]:block" : "",
          )}
        >
          <List change={change} inbox={inbox} roster={roster} />
          {filter === "all" ? (
            <RunningSessions workspaceId={workspaceId} />
          ) : null}
        </div>
        <Pane inbox={inbox} roster={roster} />
      </div>
    </section>
  );
};
