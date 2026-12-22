"use client";

import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";

import { ListRowBody, listRowClass } from "../../../rows";
import { hoverTextOf } from "../../../words";
import { nodeOnlyOf, type SessionRow as SessionRowData } from "../..";
import {
  useArchiveSession,
  useInboxActions,
  useSessionEdits,
} from "../../attention";
import { type Answer, NameField } from "../../conversation";
import { ExecutorIcon } from "../../executor-icon";
import { useFrameData, useShellNow } from "../../frame";
import { requestLineOf, useOpenRequest } from "../../requests";
import { SessionPullRequestBadge } from "../../review";
import {
  contextPointOf,
  isLongPress,
  type Point,
  SessionHoverCard,
} from "../../session-card";
import { SessionMarks } from "../../session-marks";
import {
  snoozeChoicesOf,
  useCustomSnooze,
  useSessionSnooze,
} from "../../snooze";
import { InlineAnswer } from "../running-jobs";
import { type RowAction, RowMenu } from "../running-jobs";
import { useRunningJobs } from "../running-jobs";
import {
  dotOf,
  isPlainClick,
  questionOf,
  rowActionOf,
  statusTextOf,
} from "../running-jobs";
import { ErrorPill, StatusDot } from "../running-jobs";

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

/** An archived row's one action: Restore (`session.unarchive`). */
const restoreOf = (
  session: SessionRowData,
  edits: ReturnType<typeof useSessionEdits>,
): readonly RowAction[] =>
  edits === undefined
    ? []
    : [
        {
          id: "restore",
          key: "U",
          label: "Restore",
          run: () => {
            edits.restore(session);
          },
        },
      ];

/**
 * The row's Snooze: 1 hour, Tonight, Tomorrow or a custom time in its
 * submenu, Tomorrow on its key; Unsnooze while the person snoozed it.
 */
const useSnoozeAction = (
  session: SessionRowData,
  onCustom: () => void,
): readonly RowAction[] => {
  const snooze = useSessionSnooze();
  const now = useShellNow();
  if (snooze === undefined) return [];
  if (session.snoozedUntil !== undefined)
    return [
      {
        id: "snooze",
        key: "H",
        label: "Unsnooze",
        on: true,
        run: () => {
          snooze.wake(session);
        },
      },
    ];
  const choices = snoozeChoicesOf(now).map(({ label, until }) => ({
    label,
    run: () => {
      snooze.snooze(session, until);
    },
  }));
  return [
    {
      choices: [...choices, { label: "Custom time…", run: onCustom }],
      id: "snooze",
      key: "H",
      label: "Snooze",
      run: choices.at(-1)?.run ?? onCustom,
    },
  ];
};

/**
 * What a person can do to the row, in menu order: Rename, Pin or Unpin,
 * Done where the Node holds an Inbox item for the Session, Snooze or
 * Unsnooze, and Archive (with Undo). An archived Session offers Restore.
 */
const useRowActions = (
  session: SessionRowData,
  onRename: () => void,
  onCustomSnooze: () => void,
): readonly RowAction[] => {
  const archive = useArchiveSession();
  const edits = useSessionEdits();
  const inbox = useInboxActions();
  const snooze = useSnoozeAction(session, onCustomSnooze);
  const data = useFrameData();
  if (session.archived === true) return restoreOf(session, edits);
  const item =
    data === undefined
      ? undefined
      : nodeOnlyOf(data).find(({ sessionId }) => sessionId === session.id);
  const held =
    item === undefined
      ? undefined
      : { id: item.id, revision: item.revision, title: session.title };
  const pinned = session.pinned === true;
  return [
    ...(edits === undefined
      ? []
      : [
          { id: "rename", key: "R", label: "Rename", run: onRename } as const,
          {
            id: "pin",
            key: "P",
            label: pinned ? "Unpin" : "Pin",
            ...(pinned ? { on: true as const } : {}),
            run: () => {
              edits.pin(session, !pinned);
            },
          } as const,
        ]),
    ...(inbox === undefined || held === undefined
      ? []
      : [
          {
            id: "done",
            key: "D",
            label: "Done",
            run: () => {
              inbox.settle(held);
            },
          } as const,
        ]),
    ...snooze,
    ...(archive === undefined
      ? []
      : [
          {
            id: "archive",
            key: "E",
            label: "Archive",
            run: () => {
              archive(session);
            },
          } as const,
        ]),
  ];
};

/** Whether a key press starts on the row itself, not on its menu, its card or its name field. */
const onRow = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.target instanceof HTMLElement &&
  event.target.dataset.sessionRow !== undefined;

/** Space on the row itself (not on its menu or the card) peeks at what the Session waits on. */
const peeksOn = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.key === " " && onRow(event);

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
const RenameField = ({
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

/** Gives focus back to the row after the name field closes. */
const focusRow = (sessionId: string) => {
  document
    .querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(sessionId)}"] [data-session-row]`,
    )
    ?.focus();
};

/**
 * The row's Rename: the open field, and the new title until the Node's next
 * read carries it (or puts the old one back on a refusal). Leaving the
 * field gives focus back to the row.
 */
const useRename = (session: SessionRowData) => {
  const edits = useSessionEdits();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const refocus = useRef(false);
  if (pending !== undefined && pending === session.title) setPending(undefined);
  useEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    focusRow(session.id);
  }, [open, session.id]);
  return {
    done: (title?: string) => {
      setOpen(false);
      refocus.current = true;
      if (title === undefined || edits === undefined) return;
      setPending(title);
      edits.rename(session, title, () => {
        setPending(undefined);
      });
    },
    open,
    start: () => {
      setOpen(true);
    },
    title: pending ?? session.title,
  };
};

/**
 * The row's peek at what its Session waits on: the question the data
 * carries or the request the book read (its text and choices), and the card
 * that opens under the row on Answer or on Space.
 */
const usePeek = (session: SessionRowData, compact: boolean) => {
  const [open, setOpen] = useState(false);
  const [byKey, setByKey] = useState(false);
  const request = useOpenRequest(compact ? undefined : session.waitsFor);
  const question = compact
    ? undefined
    : (questionOf(session) ??
      (request === undefined ? undefined : requestLineOf(request)));
  const answerable =
    !compact && (question !== undefined || session.waitsFor !== undefined);
  return {
    answerable,
    byKey,
    close: () => {
      setOpen(false);
    },
    handleKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!answerable || !peeksOn(event)) return;
      event.preventDefault();
      setByKey(true);
      setOpen(!open);
    },
    handleToggle: () => {
      setByKey(false);
      setOpen(!open);
    },
    open,
    question,
  };
};

/** The row menu's state: open, and the pointer's place when a right-click opened it. */
type MenuState = { readonly open: boolean; readonly point?: Point };

/** The row and its actions, the "…" menu's open state with them. */
const RowBody = ({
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

/**
 * One Session of the panel: status dot, executor logo, the title over one
 * line, the status in words with the machine, and the age. The row (a link
 * when the frame gives the Session's address) opens the Session. A "…" button
 * on hover or focus, right-click and the menu key open the row menu. A
 * needs-you row that carries its question shows it, with an Answer action
 * beside the row that opens the shared answer card in place. A compact row
 * keeps the dot, the logo, the title and the age.
 */
export const SessionRowItem = ({
  compact,
  href,
  onAnswer,
  onFocus,
  onSelect,
  selected,
  session,
  tabStop,
}: SessionRowItemProps) => {
  const rename = useRename(session);
  const customSnooze = useCustomSnooze(session);
  const actions = useRowActions(session, rename.start, customSnooze.open);
  const peek = usePeek(session, compact);
  const shown = peek.open ? undefined : peek.question;
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    peek.handleKeyDown(event);
    if (event.defaultPrevented || !onRow(event)) return;
    const id = rowActionOf(event);
    const action = actions.find((each) => each.id === id);
    if (action === undefined) return;
    event.preventDefault();
    action.run();
  };
  const titled = { ...session, title: rename.title };
  const handleRenameDone = rename.done;
  return (
    <div
      data-session-id={session.id}
      onKeyDown={handleKeyDown}
      role="presentation"
    >
      <div className="group/row relative [container-type:inline-size]">
        {rename.open ? (
          <RenameField
            compact={compact}
            onDone={handleRenameDone}
            session={titled}
          />
        ) : (
          <RowBody
            actions={actions}
            compact={compact}
            onFocus={onFocus}
            onSelect={onSelect}
            selected={selected}
            session={titled}
            tabStop={tabStop}
            {...(href === undefined ? {} : { href })}
            {...(shown === undefined ? {} : { question: shown })}
          />
        )}
      </div>
      {peek.answerable ? (
        <InlineAnswer
          focusOnOpen={peek.byKey}
          onAnswer={(answer) => {
            onAnswer(session.id, answer);
            peek.close();
          }}
          onToggle={peek.handleToggle}
          open={peek.open}
          session={session}
          {...(peek.question === undefined ? {} : { question: peek.question })}
        />
      ) : null}
      {customSnooze.dialog}
    </div>
  );
};
