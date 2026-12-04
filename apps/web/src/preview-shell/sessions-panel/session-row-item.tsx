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

import { hoverTextOf } from "../../words";
import {
  useArchiveSession,
  useInboxActions,
  useSessionEdits,
} from "../attention";
import type { Answer } from "../conversation";
import { ExecutorIcon } from "../executor-icon";
import { useFrameData, useShellNow } from "../frame";
import { snoozeUntilOf } from "../inbox";
import { requestLineOf, useOpenRequest } from "../requests";
import { SessionPullRequestBadge } from "../review";

import { InlineAnswer } from "./inline-answer";
import { type RowAction, RowMenu } from "./row-menu";
import {
  dotOf,
  isPlainClick,
  questionOf,
  rowActionOf,
  statusTextOf,
} from "./session-row";
import { ErrorPill, StatusDot } from "./session-row-marks";

import { nodeOnlyOf, type SessionRow as SessionRowData } from "..";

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

const WRAP =
  "rounded-[var(--shell-rail-row-radius)] hover:bg-[oklch(var(--shell-row-hover))]";
const ROW =
  "flex w-full gap-x-[var(--shell-thread-col-gap)] rounded-[var(--shell-rail-row-radius)] pl-[var(--shell-thread-row-pad-x)] pr-[calc(var(--shell-thread-row-pad-x)+1px)] text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [@media(hover:none)]:pr-9";
const COMFORTABLE = "min-h-[var(--shell-thread-row-h)] py-2";
const COMPACT = "min-h-9 py-1";
const SELECTED =
  "bg-[oklch(var(--shell-bubble-bg))] ring-1 ring-inset ring-[oklch(var(--shell-composer-border))]";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/**
 * What a person can do to the row, in menu order: Rename, Pin or Unpin,
 * Done and Snooze where the Node holds an Inbox item for the Session, and
 * Archive (with Undo). An archived Session keeps Open alone.
 */
const useRowActions = (
  session: SessionRowData,
  onRename: () => void,
): readonly RowAction[] => {
  const archive = useArchiveSession();
  const edits = useSessionEdits();
  const inbox = useInboxActions();
  const now = useShellNow();
  const data = useFrameData();
  if (session.archived === true) return [];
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
          {
            id: "snooze",
            key: "H",
            label: "Snooze until tomorrow",
            run: () => {
              inbox.snooze(held, snoozeUntilOf(now));
            },
          } as const,
        ]),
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

/** The status in words under the title, then the machine; a failed Session leads with the red Error pill. */
const StatusLine = ({ session }: { readonly session: SessionRowData }) => {
  const text = statusTextOf(session);
  return (
    <span className="flex min-w-0 items-center gap-x-1.5">
      {session.status === "failed" ? <ErrorPill /> : null}
      {/* The line can be the latest reply, cut to the row: the title keeps the whole line, then the Node's own words for a failure. */}
      <span
        className={cn("truncate", META)}
        title={hoverTextOf(text, session.detail)}
      >
        {text}
      </span>
    </span>
  );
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
  /** Right-click or the menu key on the row opens the row menu. */
  readonly onMenu: () => void;
  /** The question shows under the title, so the marks line up with the title, not the middle. */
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
      event.preventDefault();
      onMenu();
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

/** The row itself: dot, executor logo, title over one line, and the age. */
const RowLink = ({
  compact,
  menuOpen,
  question,
  session,
  ...target
}: RowLinkProps) => {
  const grown = question !== undefined;
  const align = grown ? "self-start" : "self-center";
  return (
    <RowTarget
      {...target}
      className={cn(
        ROW,
        compact ? COMPACT : COMFORTABLE,
        grown ? "items-start" : "items-center",
      )}
      session={session}
    >
      <span className={cn(align, grown && "mt-[5px]")}>
        <StatusDot dot={dotOf(session.status)} />
      </span>
      <span className={cn("flex", align, grown && "mt-0.5")}>
        <ExecutorIcon
          className="h-[var(--shell-thread-icon)] w-[var(--shell-thread-icon)]"
          decorative
          executorId={session.executorId ?? ""}
          size={14}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-x-1.5">
          <span
            className="truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]"
            title={session.title}
          >
            {session.title}
          </span>
          <SessionPullRequestBadge sessionId={session.id} />
        </span>
        {compact ? null : question === undefined ? (
          <StatusLine session={session} />
        ) : (
          <span className={cn("line-clamp-2 whitespace-pre-line", META)}>
            {question}
          </span>
        )}
      </span>
      <span
        className={cn(
          "ml-[calc(var(--shell-thread-age-gap)-var(--shell-thread-col-gap))] shrink-0 whitespace-nowrap tabular-nums",
          META,
          align,
          grown && "mt-px",
          // The "…" button takes the age's place on hover, focus and while its menu is open.
          menuOpen
            ? "invisible [@media(hover:none)]:visible"
            : "group-focus-within/row:invisible group-hover/row:invisible [@media(hover:none)]:visible",
        )}
      >
        {session.when}
      </span>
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
  grown,
  menuOpen,
  selected,
}: {
  readonly children: ReactNode;
  /** The row shows a question under its title, so the buttons sit at the top. */
  readonly grown: boolean;
  readonly menuOpen: boolean;
  readonly selected: boolean;
}) => (
  <span
    className={cn(
      "absolute right-[calc(var(--shell-thread-row-pad-x)-0.25rem)] rounded-[var(--shell-rail-row-radius)] pl-1",
      selected
        ? "bg-[oklch(var(--shell-bubble-bg))]"
        : "bg-[oklch(var(--shell-row-hover))]",
      grown ? "top-1" : "top-1/2 -translate-y-1/2",
      "[@media(hover:none)]:bg-transparent [@media(hover:none)]:opacity-100",
      menuOpen
        ? "opacity-100"
        : "opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100",
    )}
  >
    {children}
  </span>
);

const FIELD =
  "min-w-0 flex-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-1 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] outline-none focus-visible:border-[oklch(var(--shell-text-secondary))]";

/** The longest title the Node takes (`session.rename`). */
const MAX_TITLE = 80;

/**
 * The name field the row turns into for Rename: Enter or leaving the field
 * keeps the title, Escape keeps the old one. It hands back the new title,
 * or nothing when the title did not change.
 */
const RenameField = ({
  compact,
  onDone,
  session,
}: {
  readonly compact: boolean;
  readonly onDone: (title?: string) => void;
  readonly session: SessionRowData;
}) => {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const finish = (value?: string) => {
    if (done.current) return;
    done.current = true;
    const title = value?.trim();
    onDone(
      title === undefined || title === "" || title === session.title
        ? undefined
        : title,
    );
  };
  return (
    <div className={cn(ROW, compact ? COMPACT : COMFORTABLE, "items-center")}>
      <StatusDot dot={dotOf(session.status)} />
      <ExecutorIcon
        className="h-[var(--shell-thread-icon)] w-[var(--shell-thread-icon)]"
        decorative
        executorId={session.executorId ?? ""}
        size={14}
      />
      <input
        aria-label={`Rename ${session.title}`}
        className={FIELD}
        defaultValue={session.title}
        maxLength={MAX_TITLE}
        onBlur={(event) => {
          finish(event.currentTarget.value);
        }}
        onFocus={(event) => {
          event.currentTarget.select();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            finish(event.currentTarget.value);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            finish();
          }
        }}
        ref={field}
      />
    </div>
  );
};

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

/** The row and its actions, the "…" menu's open state with them. */
const RowBody = ({
  actions,
  href,
  question,
  ...row
}: Omit<RowLinkProps, "menuOpen" | "onMenu"> & {
  readonly actions: readonly RowAction[];
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <>
      <RowLink
        {...row}
        menuOpen={menuOpen}
        onMenu={() => {
          setMenuOpen(true);
        }}
        {...(href === undefined ? {} : { href })}
        {...(question === undefined ? {} : { question })}
      />
      <MenuSlot
        grown={question !== undefined}
        menuOpen={menuOpen}
        selected={row.selected}
      >
        <RowMenu
          actions={actions}
          onOpen={() => {
            row.onSelect(row.session.id);
          }}
          onOpenChange={setMenuOpen}
          open={menuOpen}
          title={row.session.title}
          {...(href === undefined ? {} : { href })}
        />
      </MenuSlot>
    </>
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
  const actions = useRowActions(session, rename.start);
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
      className={cn(WRAP, selected && SELECTED)}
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
    </div>
  );
};
