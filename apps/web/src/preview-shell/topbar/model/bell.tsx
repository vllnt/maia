"use client";

import { type ComponentType, useState } from "react";

import { cn, Popover, PopoverContent, PopoverTrigger } from "@vllnt/ui";
import {
  ArrowRight,
  AtSign,
  Bell,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Eye,
  FileText,
  KeyRound,
  Lightbulb,
  ShieldCheck,
  Target,
  UserCheck,
} from "lucide-react";

import { BellOffer } from "../../attention";
import { useCompact } from "../../frame";
import { ShellLink as Link, useBackCloses } from "../../navigation";

import type { NotificationItem, NotificationKind } from "./model";
import {
  badgeOf,
  bellLabelOf,
  KIND_LABEL,
  latestOf,
  unreadCountOf,
  withReadMarks,
} from "./notifications";
import {
  FOCUS,
  FONT,
  ICON,
  ICON_BUTTON,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
} from "./styles";

const WAITING = "text-[oklch(var(--status-needs-you))]";

/** An item that needs an answer carries the waiting colour; the rest stay neutral. */
const KIND_ICON: Readonly<
  Record<
    NotificationKind,
    {
      readonly Icon: ComponentType<{ className?: string }>;
      readonly tone: string;
    }
  >
> = {
  approval: { Icon: ShieldCheck, tone: WAITING },
  assignment: { Icon: UserCheck, tone: TEXT_SECONDARY },
  drift: { Icon: Target, tone: WAITING },
  failure: { Icon: CircleAlert, tone: "text-[oklch(var(--status-failed))]" },
  finished: { Icon: CircleCheck, tone: TEXT_SECONDARY },
  mention: { Icon: AtSign, tone: TEXT_SECONDARY },
  proposal: { Icon: Lightbulb, tone: WAITING },
  question: { Icon: CircleHelp, tone: WAITING },
  read: { Icon: FileText, tone: WAITING },
  review: { Icon: Eye, tone: WAITING },
  secret: { Icon: KeyRound, tone: WAITING },
};

const ROW =
  "flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-[oklch(var(--shell-row-hover))]";

/** The Inbox counter on the bell, in the info pair the rail's Inbox count uses. */
const Badge = ({ count }: { readonly count: string }) => (
  <span
    aria-hidden="true"
    className="pointer-events-none absolute right-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-info px-1 text-[10px] font-[var(--shell-fw-semibold)] leading-none tabular-nums text-info-foreground"
    data-count="bell"
  >
    {count}
  </span>
);

const NotificationRow = ({
  item,
  onOpen,
}: {
  readonly item: NotificationItem;
  readonly onOpen: (id: string) => void;
}) => {
  const { Icon, tone } = KIND_ICON[item.kind];
  return (
    <Link
      className={cn(ROW, FOCUS)}
      href={item.href}
      onClick={() => {
        onOpen(item.id);
      }}
    >
      <span
        aria-hidden="true"
        className={cn(
          "mt-1.5 h-2 w-2 shrink-0 rounded-full",
          item.read ? "bg-transparent" : "bg-[oklch(var(--status-unread))]",
        )}
      />
      <Icon className={cn(ICON, "mt-0.5", tone)} />
      <span className="min-w-0 flex-1">
        <span className="sr-only">
          {KIND_LABEL[item.kind]}
          {item.read ? "" : ", unread"}:{" "}
        </span>
        <span
          className={cn(
            "block truncate text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]",
            item.read
              ? "text-[oklch(var(--shell-text-soft))]"
              : cn("font-[var(--shell-fw-medium)]", TEXT_PRIMARY),
          )}
        >
          {item.title}
        </span>
        {item.detail === undefined ? null : (
          <span
            className={cn(
              "block truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)]",
              TEXT_SECONDARY,
            )}
          >
            {item.detail}
          </span>
        )}
      </span>
      <span
        className={cn(
          "shrink-0 pt-0.5 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] tabular-nums",
          TEXT_SECONDARY,
        )}
      >
        {item.when}
      </span>
    </Link>
  );
};

/** The title row of the popover, with the button that marks every row read. */
const PopoverHeader = ({
  onMarkAllRead,
  unread,
}: {
  readonly onMarkAllRead: () => void;
  readonly unread: number;
}) => (
  <div className="flex h-10 items-center justify-between border-b border-[oklch(var(--shell-divider))] px-3">
    <h2
      className={cn(
        "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)]",
        TEXT_PRIMARY,
      )}
    >
      Inbox
    </h2>
    <button
      className={cn(
        FOCUS,
        "rounded-md px-1.5 py-0.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] hover:bg-[oklch(var(--shell-row-hover))] disabled:pointer-events-none disabled:opacity-50",
        TEXT_SECONDARY,
      )}
      disabled={unread === 0}
      onClick={onMarkAllRead}
      type="button"
    >
      Mark all read
    </button>
  </div>
);

/** The latest rows, newest first, or a line that says nothing waits. */
const LatestList = ({
  items,
  onOpen,
}: {
  readonly items: readonly NotificationItem[];
  readonly onOpen: (id: string) => void;
}) =>
  items.length === 0 ? (
    <p
      className={cn(
        "px-3 py-8 text-center text-[length:var(--shell-fs-row)]",
        TEXT_SECONDARY,
      )}
    >
      You are all caught up.
    </p>
  ) : (
    <ul className="max-h-[min(24rem,70dvh)] overflow-y-auto p-1">
      {items.map((item) => (
        <li key={item.id}>
          <NotificationRow item={item} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );

/** The link at the foot that leaves the preview for the Inbox page. */
const OpenInbox = ({
  href,
  onOpen,
}: {
  readonly href: string;
  readonly onOpen: () => void;
}) => (
  <div className="border-t border-[oklch(var(--shell-divider))] p-1">
    <Link
      className={cn(
        FOCUS,
        "flex h-8 items-center justify-between rounded-md px-2 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] hover:bg-[oklch(var(--shell-row-hover))]",
        TEXT_PRIMARY,
      )}
      href={href}
      onClick={onOpen}
    >
      Open Inbox
      <ArrowRight aria-hidden="true" className={ICON} />
    </Link>
  </div>
);

/**
 * The bell: the Inbox's unread count and a popover with its latest five items,
 * each with its age and a link, and "Open Inbox" for the rest. Opening a row
 * marks it read and closes the popover; "Mark all read" marks them all. The
 * read marks live here, over the latest list the bar gives, so the count
 * follows the Inbox as its items arrive and leave.
 */
export const NotificationsBell = ({
  inboxHref,
  notifications,
}: {
  readonly inboxHref: string;
  readonly notifications: readonly NotificationItem[];
}) => {
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set());
  const items = withReadMarks(notifications, read);
  const [open, setOpen] = useState(false);
  const unread = unreadCountOf(items);
  const badge = badgeOf(unread);
  const close = () => {
    setOpen(false);
  };
  // On a phone the popover covers the page: Back closes it, and a modal popover takes a tap outside to close it, never to press what lies under.
  const phone = useCompact();
  useBackCloses(phone && open, close);
  return (
    <Popover modal={phone} onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <button
          aria-label={bellLabelOf(unread)}
          className={cn(ICON_BUTTON, "relative")}
          type="button"
        >
          <Bell aria-hidden="true" className={ICON} />
          {badge === undefined ? null : <Badge count={badge} />}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Inbox"
        className={cn(FONT, "w-[min(22.5rem,calc(100vw-1rem))] p-0")}
        collisionPadding={8}
        sideOffset={6}
      >
        <PopoverHeader
          onMarkAllRead={() => {
            setRead(new Set(items.map(({ id }) => id)));
          }}
          unread={unread}
        />
        <BellOffer />
        <LatestList
          items={latestOf(items)}
          onOpen={(id) => {
            setRead((marked) => new Set(marked).add(id));
            close();
          }}
        />
        <OpenInbox href={inboxHref} onOpen={close} />
      </PopoverContent>
    </Popover>
  );
};
