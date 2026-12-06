"use client";

import { type ReactNode, useEffect, useState } from "react";

import { cn } from "@vllnt/ui";
import { Archive, ChevronLeft } from "lucide-react";

import {
  isTextField,
  onWindowKeyDown,
  usePreviewStore,
  useShellNow,
} from "../frame";
import { ageOf } from "../goals";
import { useNavigate } from "../navigation";
import {
  CAPS,
  type Principal,
  PrincipalAvatar,
  principalOf,
  rosterOf,
} from "../people";
import { listedSessionOf, SessionHoverCard } from "../session-card";

import {
  type Change,
  Crumbs,
  InboxDetail,
  useCanArchive,
  useChange,
} from "./detail";
import type { InboxFilter, InboxItem, InboxKind } from "./model";
import { inboxItemsOf } from "./queue";
import { RunningSessions } from "./running";
import {
  clampActive,
  INBOX_FILTERS,
  inboxBadgeOf,
  inboxCountsOf,
  inboxKeyOf,
  inboxViewOf,
  type TriageAction,
  triageItem,
} from "./triage";
import { targetOf } from "./where";

import type { SessionRow } from "..";

const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[oklch(var(--status-unread))]";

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
      "absolute right-2 top-1.5 inline-flex h-6 w-8 items-center justify-center rounded-[var(--radius-control)] bg-[oklch(var(--shell-row-hover))] text-[oklch(var(--shell-text-secondary))] hover:text-[oklch(var(--shell-text-primary))]",
      FOCUS,
      "opacity-0 group-focus-within/inbox-row:opacity-100 group-hover/inbox-row:opacity-100",
      // A touch screen has no hover: the button stays, beside the age, larger.
      "[@media(hover:none)]:top-1/2 [@media(hover:none)]:h-8 [@media(hover:none)]:w-8 [@media(hover:none)]:-translate-y-1/2 [@media(hover:none)]:opacity-100",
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

/** Who sent the item and what it says, over where it happened. */
const RowText = ({
  item,
  name,
}: {
  readonly item: InboxItem;
  readonly name: string;
}) => (
  <span className="flex min-w-0 flex-1 flex-col gap-y-0.5">
    <span
      className="truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]"
      title={`${name} ${item.summary}`}
    >
      <span
        className={
          item.unread
            ? "font-[var(--shell-fw-semibold)]"
            : "font-[var(--shell-fw-medium)]"
        }
      >
        {name}
      </span>{" "}
      <span className="text-[oklch(var(--shell-text-soft))]">
        {item.summary}
      </span>
    </span>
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
  <li className="group/inbox-row relative border-b border-[oklch(var(--shell-divider))]">
    <WithCard {...(session === undefined ? {} : { session })}>
      <button
        aria-current={active ? "true" : undefined}
        className={cn(
          "flex h-14 w-full items-center gap-x-2.5 px-3 text-left",
          FOCUS,
          onArchive !== undefined && "[@media(hover:none)]:pr-12",
          active
            ? "bg-[oklch(var(--shell-rail-row-active))]"
            : "hover:bg-[oklch(var(--shell-row-hover))]",
        )}
        data-inbox-row=""
        onClick={onPress}
        type="button"
      >
        <span className="flex w-2 shrink-0 justify-center">
          {item.unread ? (
            <span className="h-2 w-2 rounded-full bg-[oklch(var(--status-unread))]">
              <span className="sr-only">Unread</span>
            </span>
          ) : null}
        </span>
        {actor === undefined ? null : <PrincipalAvatar principal={actor} />}
        <RowText item={item} name={actor?.name ?? item.actorId} />
        <span className="flex shrink-0 flex-col items-end gap-y-0.5">
          <span className={cn(META, "tabular-nums")}>
            <Age at={item.at} />
          </span>
          <span className={cn(CAPS, "text-[0.625rem]")}>
            {KIND_LABEL[item.kind]}
          </span>
        </span>
      </button>
    </WithCard>
    {onArchive === undefined ? null : (
      <RowArchive name={actor?.name ?? item.actorId} onArchive={onArchive} />
    )}
  </li>
);

const Header = ({ unread }: { readonly unread: number }) => (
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

const Tabs = ({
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

/**
 * The items with the read marks the person set on this page: the frame's
 * waiting Sessions. Read and unread are the viewer's own marks; a Session
 * that stops waiting, or the person archives, leaves.
 */
const useItems = (workspaceId: string) => {
  const { data } = usePreviewStore();
  const [read, setRead] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const items = inboxItemsOf(data, workspaceId).map((item) => {
    const unread = read.get(item.id);
    return unread === undefined ? item : { ...item, unread };
  });
  const triage = (id: string, action: TriageAction) => {
    const [next] = triageItem(
      items.filter((item) => item.id === id),
      { action, id },
    );
    if (next === undefined) return;
    setRead((current) => new Map(current).set(id, next.unread));
  };
  return { items, triage };
};

/** The Inbox's state: the items, the tab, the active row and the phone's open detail. */
const useInbox = (workspaceId: string, initialFilter: InboxFilter) => {
  const { items, triage } = useItems(workspaceId);
  const [filter, setFilter] = useState<InboxFilter>(initialFilter);
  const [active, setActive] = useState(0);
  const [phoneDetail, setPhoneDetail] = useState(false);
  const view = inboxViewOf(items, filter);
  const index = clampActive(active, view.length);
  const choose = (next: InboxFilter) => {
    setFilter(next);
    setActive(0);
    setPhoneDetail(false);
  };
  return {
    act: triage,
    choose,
    current: view[index],
    filter,
    index,
    items,
    phoneDetail,
    setActive,
    setPhoneDetail,
    view,
  };
};

type Inbox = ReturnType<typeof useInbox>;

/** What one triage key does to the Inbox. */
const runKey = (
  inbox: Inbox,
  action: NonNullable<ReturnType<typeof inboxKeyOf>>,
  {
    change,
    open,
  }: { readonly change: Change; readonly open: (item: InboxItem) => void },
) => {
  const { current, index, view } = inbox;
  if (current === undefined) return;
  switch (action) {
    case "next":
    case "previous": {
      const step = action === "next" ? 1 : -1;
      inbox.setActive(clampActive(index + step, view.length));
      return;
    }
    case "open":
      open(current);
      return;

    case "toggle-unread":
      inbox.act(current.id, "toggle-unread");
      return;

    case "archive":
    case "done":
    case "snooze":
      change(current, action);
      return;
  }
};

/** Whether a key press starts on a button or link that is not an Inbox row: Enter stays that control's own. */
const onControl = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("a, button, [role=menuitem]") !== null &&
  target.closest("[data-inbox-row]") === null;

/** j/k move, u unread, Enter opens, d done, h snooze, e archive: outside text fields, without modifiers. */
const useTriageKeys = (
  inbox: Inbox,
  open: (item: InboxItem) => void,
  change: Change,
) => {
  useEffect(
    () =>
      onWindowKeyDown((event) => {
        const action = inboxKeyOf({
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          key: event.key,
          metaKey: event.metaKey,
          typing: isTextField(event.target),
        });
        if (action === undefined || inbox.current === undefined) return;
        if (action === "open" && onControl(event.target)) return;
        event.preventDefault();
        runKey(inbox, action, { change, open });
      }),
    [change, inbox, open],
  );
};

/** The Session an item names, as a prop, when the page lists it. */
const sessionPropertyOf = (
  data: Parameters<typeof listedSessionOf>[0],
  { place }: InboxItem,
): { readonly session?: SessionRow } => {
  const session =
    place.sessionId === undefined
      ? undefined
      : listedSessionOf(data, place.sessionId);
  return session === undefined ? {} : { session };
};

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
