"use client";

import { type MouseEvent, type ReactNode, useState } from "react";

import { cn } from "@vllnt/ui";

import { ListRowBody, listRowClass } from "../../../../rows";
import { hoverTextOf } from "../../../../words";
import type { SessionRow as SessionRowData } from "../../..";
import { type Answer, NameField } from "../../../conversation";
import { ExecutorIcon } from "../../../executor-icon";
import { SessionPullRequestBadge } from "../../../review";
import {
  contextPointOf,
  isLongPress,
  type Point,
  SessionHoverCard,
} from "../../../session-card";
import { SessionMarks } from "../../../session-marks";
import { type RowAction, RowMenu } from "../../running-jobs";
import { useRunningJobs } from "../../running-jobs";
import { dotOf, isPlainClick, statusTextOf } from "../../running-jobs";
import { ErrorPill, StatusDot } from "../../running-jobs";

export type SessionRowItemProps = {
  /** One short line: the title and the age, with no status line or question. */
  readonly compact: boolean;
  /** The Session's own address; present, the row is a real link (new tab, copy link) that still opens in place on a plain click. */
  readonly href?: string;
  /** The person answered a needs-you Session in place. */
  readonly onAnswer: (id: string, answer: Answer) => void;
  readonly onFocus: (id: string) => void;
  readonly onSelect: (id: string) => void;
  readonly selected: boolean;
  readonly session: SessionRowData;
  /** Whether Tab reaches this row (one row of the panel is the tab stop). */
  readonly tabStop: boolean;
};

/**
 * A touch screen keeps the 44 px "…" button after the age, so the row
 * leaves it room: the button and its slot's inset from the row's end.
 */
const TOUCH_ROOM = "[@media(hover:none)]:pr-[3.25rem]";
/** The row keeps its hover fill while the pointer is on its actions, which sit beside it. */
const ROW_HOVER = "group-hover/row:bg-[oklch(var(--shell-row-hover))]";

/**
 * The line under the title: the question a needs-you Session asks, else its
 * status in words with the machine, a failed Session leading with the red
 * Error pill, and a working Session's running background jobs. The row
 * cuts the line; hover shows the whole line, then
 * the Node's own words for a failure.
 */
const subtitleOf = (
  session: SessionRowData,
  question?: string,
  runningJobs?: number,
) => {
  if (question !== undefined)
    return { subtitle: question, subtitleText: question };
  const text = statusTextOf(session, runningJobs);
  return {
    subtitle: (
      <>
        {session.status === "failed" ? (
          <span className="mr-1.5 inline-flex align-middle">
            <ErrorPill />
          </span>
        ) : null}
        {text}
      </>
    ),
    subtitleText: hoverTextOf(text, session.detail),
  };
};

type RowLinkProps = Pick<
  SessionRowItemProps,
  | "compact"
  | "href"
  | "onFocus"
  | "onSelect"
  | "selected"
  | "session"
  | "tabStop"
> & {
  /** The "…" menu is open: the age gives its place to the button. */
  readonly menuOpen: boolean;
  /** Right-click (at the pointer) or the menu key (at the row) on the row opens the row menu. */
  readonly onMenu: (point?: Point) => void;
  /** The question a needs-you Session asks, shown under the title in place of its status. */
  readonly question?: string;
};

/** The row element: a link to the Session when it has an address, else a button; both open it in place. */
const RowTarget = ({
  children,
  className,
  href,
  onFocus,
  onMenu,
  onSelect,
  selected,
  session,
  tabStop,
}: Pick<
  RowLinkProps,
  | "href"
  | "onFocus"
  | "onMenu"
  | "onSelect"
  | "selected"
  | "session"
  | "tabStop"
> & { readonly children: ReactNode; readonly className: string }) => {
  const shared = {
    "aria-current": selected ? ("true" as const) : undefined,
    "aria-keyshortcuts": "Shift+F10",
    className,
    "data-session-row": "",
    onContextMenu: (event: MouseEvent) => {
      // A long press on a touch screen shows the Session's card; the "…" button keeps the menu.
      if (isLongPress(event.nativeEvent)) return;
      event.preventDefault();
      onMenu(contextPointOf(event));
    },
    onFocus: () => {
      onFocus(session.id);
    },
    tabIndex: tabStop ? 0 : -1,
  };
  if (href === undefined)
    return (
      <button
        {...shared}
        onClick={() => {
          onSelect(session.id);
        }}
        type="button"
      >
        {children}
      </button>
    );
  return (
    <a
      {...shared}
      href={href}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onSelect(session.id);
      }}
    >
      {children}
    </a>
  );
};

/** A Session's title; an unread one says so to a screen reader. */
const RowTitle = ({ session }: { readonly session: SessionRowData }) =>
  session.unread === true ? (
    <>
      <span className="sr-only">Unread: </span>
      {session.title}
    </>
  ) : (
    session.title
  );

/** The row itself: dot, executor logo, title over one line, and the age. */
const RowLink = ({
  compact,
  menuOpen,
  question,
  session,
  ...target
}: RowLinkProps) => {
  // A working row of two lines alone reads its background jobs.
  const runningJobs = useRunningJobs(
    !compact && session.status === "running" ? session.id : undefined,
  );
  return (
    <RowTarget
      {...target}
      className={cn(
        listRowClass({ selected: target.selected, twoLines: !compact }),
        !target.selected && ROW_HOVER,
        TOUCH_ROOM,
      )}
      session={session}
    >
      <ListRowBody
        icon={
          <ExecutorIcon
            decorative
            executorId={session.executorId ?? ""}
            size={14}
          />
        }
        lead={<SessionMarks session={session} />}
        marks={<SessionPullRequestBadge sessionId={session.id} />}
        status={<StatusDot dot={dotOf(session.status)} />}
        strong={session.unread === true}
        time={session.when}
        // The "…" button takes the age's place on hover, focus and while its menu is open.
        timeClassName={
          menuOpen
            ? "invisible [@media(hover:none)]:visible"
            : "group-focus-within/row:invisible group-hover/row:invisible [@media(hover:none)]:visible"
        }
        title={<RowTitle session={session} />}
        titleText={session.title}
        {...(compact ? {} : subtitleOf(session, question, runningJobs))}
      />
    </RowTarget>
  );
};

/**
 * The actions' place: on hover, focus and while the menu is open they take
 * the age's place and the end of the title, over the row's own colour. A
 * touch screen has no hover: the "…" stays after the age.
 */
const MenuSlot = ({
  children,
  menuOpen,
  selected,
}: {
  readonly children: ReactNode;
  readonly menuOpen: boolean;
  readonly selected: boolean;
}) => (
  <span
    className={cn(
      "absolute right-[calc(var(--shell-thread-row-pad-x)-0.25rem)] top-1/2 -translate-y-1/2 rounded-[var(--shell-rail-row-radius)] pl-1",
      selected
        ? "bg-[oklch(var(--shell-rail-row-active))]"
        : "bg-[oklch(var(--shell-row-hover))]",
      "[@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100",
      menuOpen
        ? "opacity-100"
        : "opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100",
    )}
  >
    {children}
  </span>
);

/** The name field fills the title's line and takes its type. */
const FIELD = "w-full min-w-0";

/** The row as a name field for Rename, keeping its dot, executor mark and height. */
export const RenameField = ({
  compact,
  onDone,
  session,
}: {
  readonly compact: boolean;
  readonly onDone: (title?: string) => void;
  readonly session: SessionRowData;
}) => (
  <div className={listRowClass({ twoLines: !compact })}>
    <ListRowBody
      icon={
        <ExecutorIcon
          decorative
          executorId={session.executorId ?? ""}
          size={14}
        />
      }
      status={<StatusDot dot={dotOf(session.status)} />}
      title={
        <NameField className={FIELD} name={session.title} onDone={onDone} />
      }
    />
  </div>
);

/** The row menu's state: open, and the pointer's place when a right-click opened it. */
type MenuState = { readonly open: boolean; readonly point?: Point };

/** The row and its actions, the "…" menu's open state with them. */
export const RowBody = ({
  actions,
  href,
  question,
  ...row
}: Omit<RowLinkProps, "menuOpen" | "onMenu"> & {
  readonly actions: readonly RowAction[];
}) => {
  const [menu, setMenu] = useState<MenuState>({ open: false });
  return (
    <SessionHoverCard session={row.session}>
      <RowLink
        {...row}
        menuOpen={menu.open}
        onMenu={(point) => {
          setMenu(point === undefined ? { open: true } : { open: true, point });
        }}
        {...(href === undefined ? {} : { href })}
        {...(question === undefined ? {} : { question })}
      />
      <MenuSlot menuOpen={menu.open} selected={row.selected}>
        <RowMenu
          actions={actions}
          onOpen={() => {
            row.onSelect(row.session.id);
          }}
          // The "…" button opens it under itself; closing keeps the point, so the menu fades out in place.
          onOpenChange={(open) => {
            setMenu((was) => (open ? { open } : { ...was, open }));
          }}
          open={menu.open}
          title={row.session.title}
          {...(menu.point === undefined ? {} : { point: menu.point })}
          {...(href === undefined ? {} : { href })}
        />
      </MenuSlot>
    </SessionHoverCard>
  );
};
