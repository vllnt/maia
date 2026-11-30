"use client";

import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useState,
} from "react";

import { cn } from "@vllnt/ui";

import { hoverTextOf } from "../../words";
import { useArchiveSession } from "../attention";
import type { Answer } from "../conversation";
import { ExecutorIcon } from "../executor-icon";
import { requestLineOf, useOpenRequest } from "../requests";
import { SessionPullRequestBadge } from "../review";

import { InlineAnswer } from "./inline-answer";
import { RowMenu } from "./row-menu";
import { dotOf, isPlainClick, questionOf, statusTextOf } from "./session-row";
import { ErrorPill, StatusDot } from "./session-row-marks";

import type { SessionRow as SessionRowData } from "..";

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
  "flex w-full gap-x-[var(--shell-thread-col-gap)] rounded-[var(--shell-rail-row-radius)] pl-[var(--shell-thread-row-pad-x)] pr-[calc(var(--shell-thread-row-pad-x)+1px)] text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const COMFORTABLE = "min-h-[var(--shell-thread-row-h)] py-2";
const COMPACT = "min-h-9 py-1";
const SELECTED =
  "bg-[oklch(var(--shell-bubble-bg))] ring-1 ring-inset ring-[oklch(var(--shell-composer-border))]";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** The row menu's move: the dialog needs the machine the Session runs on and its executor. */
/** The row menu's Archive, held behind the Undo toast; none where the source cannot archive. */
const archiveOf = (
  session: SessionRowData,
  archive: ReturnType<typeof useArchiveSession>,
) =>
  archive === undefined
    ? {}
    : {
        onArchive: () => {
          archive(session);
        },
      };

/** Space on the row itself (not on its menu or the card) peeks at what the Session waits on. */
const peeksOn = (event: KeyboardEvent<HTMLElement>): boolean =>
  event.key === " " &&
  event.target instanceof HTMLElement &&
  event.target.dataset.sessionRow !== undefined;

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
            ? "invisible"
            : "group-focus-within/row:invisible group-hover/row:invisible",
        )}
      >
        {session.when}
      </span>
    </RowTarget>
  );
};

/** The "…" button's place: it takes the age's place on hover, focus and while its menu is open. */
const MenuSlot = ({
  children,
  grown,
  menuOpen,
}: {
  readonly children: ReactNode;
  /** The row shows a question under its title, so the button sits at the top. */
  readonly grown: boolean;
  readonly menuOpen: boolean;
}) => (
  <span
    className={cn(
      "absolute right-[calc(var(--shell-thread-row-pad-x)-0.25rem)]",
      grown ? "top-1" : "top-1/2 -translate-y-1/2",
      menuOpen
        ? "opacity-100"
        : "opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100",
    )}
  >
    {children}
  </span>
);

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
  const [menuOpen, setMenuOpen] = useState(false);
  const archive = useArchiveSession();
  const peek = usePeek(session, compact);
  const shown = peek.open ? undefined : peek.question;
  return (
    <div
      className={cn(WRAP, selected && SELECTED)}
      onKeyDown={peek.handleKeyDown}
      role="presentation"
    >
      <div className="group/row relative">
        <RowLink
          compact={compact}
          menuOpen={menuOpen}
          onFocus={onFocus}
          onMenu={() => {
            setMenuOpen(true);
          }}
          onSelect={onSelect}
          selected={selected}
          session={session}
          tabStop={tabStop}
          {...(href === undefined ? {} : { href })}
          {...(shown === undefined ? {} : { question: shown })}
        />
        <MenuSlot grown={shown !== undefined} menuOpen={menuOpen}>
          <RowMenu
            onOpen={() => {
              onSelect(session.id);
            }}
            onOpenChange={setMenuOpen}
            open={menuOpen}
            title={session.title}
            {...(href === undefined ? {} : { href })}
            {...archiveOf(session, archive)}
          />
        </MenuSlot>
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
