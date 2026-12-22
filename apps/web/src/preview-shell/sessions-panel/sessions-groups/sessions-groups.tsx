"use client";

import { type KeyboardEvent, useState } from "react";

import { cn } from "@vllnt/ui";

import type { ExecutorKind, SessionGroup } from "../..";
import type { Answer } from "../../conversation";
import { laneOf, useRowPullRequests } from "../../review";
import { useCollapsedGroups } from "../running-jobs";
import { nextRowIndex, tabStopOf } from "../running-jobs";

import { GROUP_PAD, GroupSection } from "./group-section";
import {
  DEFAULT_VIEW,
  executorIdsOf,
  foldedOf,
  groupsOf,
  needsYouCountOf,
  type PanelExecutor,
  type PanelView,
  type SessionHrefOf,
  unfiltered,
} from "./view";
import { ViewMenu } from "./view-menu";

export type SessionsGroupsProps = {
  /** The executors the menu's filter offers, with their friendly names; none hides that filter. */
  readonly executors?: readonly PanelExecutor[];
  /** The active Project's Sessions, grouped by status (`groupSessions`). */
  readonly groups: readonly SessionGroup[];
  /** A person answered a needs-you Session in its row; the frame sends the answer to that Session. */
  readonly onAnswerSession?: (id: string, answer: Answer) => void;
  /** A person picked a Session (click, or Enter on the focused row); the frame opens it, for instance by navigating to its route. */
  readonly onSelectSession?: (id: string) => void;
  /** The open Session, read from the URL; the list marks its row and never keeps a selection of its own. */
  readonly selectedSessionId?: string;
  /** The route of a Session (`pathOf`): given, every row is a real link, so "Open in new tab" and a middle click work. */
  readonly sessionHrefOf?: SessionHrefOf;
};

const ROW_SELECTOR = "[data-session-row]";
const NO_EXECUTORS: readonly PanelExecutor[] = [];
const QUIET =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]";
const CHIP =
  "inline-flex h-8 items-center gap-x-1.5 rounded-[var(--radius-control)] border px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-meta)] outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-6";
const CHIP_OFF =
  "border-[oklch(var(--shell-divider))] text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]";
const CHIP_ON =
  "border-[oklch(var(--status-needs-you)/0.6)] bg-[oklch(var(--status-needs-you)/0.12)] text-[oklch(var(--shell-text-primary))]";

/** The nearest element around `element` that scrolls. */
const scrollerAround = (element: Element | null): Element | undefined => {
  const parent = element?.parentElement ?? null;
  if (parent === null) return undefined;
  return /auto|scroll/u.test(getComputedStyle(parent).overflowY)
    ? parent
    : scrollerAround(parent);
};

/**
 * Home and End: the panel renders the rows near its viewport, so it scrolls
 * to that end first and focuses the end row once the rows there render.
 */
const focusEnd = (list: HTMLElement, key: "End" | "Home") => {
  const scroller = scrollerAround(list);
  if (scroller !== undefined)
    scroller.scrollTop = key === "End" ? scroller.scrollHeight : 0;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const rows = [...list.querySelectorAll<HTMLElement>(ROW_SELECTOR)];
      (key === "End" ? rows.at(-1) : rows[0])?.focus();
    });
  });
};

/** Moves the focus between rows with the arrows, Home and End; every other key goes on to the row. */
const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(ROW_SELECTOR),
  ];
  const row =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>(ROW_SELECTOR)
      : null;
  const next =
    row === null
      ? undefined
      : nextRowIndex(rows.length, rows.indexOf(row), event.key);
  if (next === undefined) return;
  event.preventDefault();
  if (event.key === "End" || event.key === "Home")
    focusEnd(event.currentTarget, event.key);
  else rows[next]?.focus();
};

/** The line above the groups: the one-click Needs you chip on the left, the view menu on the right. */
const Toolbar = ({
  executors,
  idsOf,
  needsYou,
  onChange,
  view,
}: {
  readonly executors: readonly PanelExecutor[];
  readonly idsOf: ReadonlyMap<ExecutorKind, string>;
  readonly needsYou: number;
  readonly onChange: (view: PanelView) => void;
  readonly view: PanelView;
}) => (
  <div
    className={cn(
      GROUP_PAD,
      "flex min-h-9 items-center justify-between gap-x-2 pt-1",
    )}
  >
    {needsYou > 0 || view.needsYou ? (
      <button
        aria-pressed={view.needsYou}
        className={cn(CHIP, view.needsYou ? CHIP_ON : CHIP_OFF)}
        onClick={() => {
          onChange({ ...view, needsYou: !view.needsYou, snoozed: false });
        }}
        type="button"
      >
        <span>Needs you</span>
        <span className="tabular-nums text-[oklch(var(--status-needs-you))]">
          {needsYou}
        </span>
      </button>
    ) : (
      <span />
    )}
    <ViewMenu
      executors={executors}
      idsOf={idsOf}
      onChange={onChange}
      view={view}
    />
  </div>
);

/** What the list says when its filters leave no Session, with the press that clears them. */
const NoMatch = ({ onShowAll }: { readonly onShowAll: () => void }) => (
  <p className={cn(GROUP_PAD, "flex gap-x-1 pt-2", QUIET)}>
    <span>No Sessions match.</span>
    <button
      className="rounded-[var(--radius-control)] underline underline-offset-2 outline-none hover:text-[oklch(var(--shell-text-primary))] focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onShowAll}
      type="button"
    >
      Show all
    </button>
  </p>
);

/**
 * The review lane of each row from its pull requests, once the Node reads
 * them. A Session without its own worktree has no branch, so no pull request.
 */
const useLaneOf = (groups: readonly SessionGroup[]) => {
  const prs = useRowPullRequests(
    groups.flatMap(({ sessions }) =>
      sessions.flatMap(({ branch, id }) => (branch === undefined ? [] : [id])),
    ),
  );
  return prs === undefined
    ? undefined
    : (id: string) => laneOf(prs.get(id) ?? []);
};

/**
 * The Sessions groups without a header, so a tab can hold them: a small
 * toolbar (the Needs you chip and the Group / Filter / Compact menu), then the
 * selected Project's Sessions in NEEDS YOU, WORKING, IDLE and DONE (a group
 * with no Session does not show), or one section per Agent. A press on a
 * group's heading folds its rows, and this browser remembers it. It does not
 * scroll; the page around it does. A row opens its Session. Tab reaches the
 * list once, the arrows, Home and End walk the rows and Enter opens the
 * focused one.
 */
export const SessionsGroups = ({
  executors = NO_EXECUTORS,
  groups,
  onAnswerSession,
  onSelectSession,
  selectedSessionId,
  sessionHrefOf,
}: SessionsGroupsProps) => {
  const [view, setView] = useState<PanelView>(DEFAULT_VIEW);
  const [focused, setFocused] = useState<string>();
  const shown = groupsOf(groups, view, useLaneOf(groups));
  const { collapsed: folded, toggle } = useCollapsedGroups();
  const collapsed = foldedOf(folded, view);
  const tabStopId = tabStopOf(
    shown
      .filter(({ id }) => !collapsed.has(id))
      .flatMap(({ sessions }) => sessions.map(({ id }) => id)),
    focused,
    selectedSessionId,
  );

  return (
    <section aria-label="Sessions">
      <Toolbar
        executors={executors}
        idsOf={executorIdsOf(groups)}
        needsYou={needsYouCountOf(groups)}
        onChange={setView}
        view={view}
      />
      {/* The wrapper forwards keys: every row's key bubbles up to its one handler. */}
      <div onKeyDown={moveFocus} role="presentation">
        {groups.length === 0 ? (
          <p className={cn(GROUP_PAD, "pt-2", QUIET)}>
            No Sessions yet. Describe a task to start one.
          </p>
        ) : null}
        {groups.length > 0 && shown.length === 0 ? (
          <NoMatch
            onShowAll={() => {
              setView(unfiltered(view));
            }}
          />
        ) : null}
        {shown.map((group) => (
          <GroupSection
            collapsed={collapsed.has(group.id)}
            compact={view.compact}
            group={group}
            key={group.id}
            {...(sessionHrefOf === undefined ? {} : { hrefOf: sessionHrefOf })}
            onAnswer={(id, answer) => {
              onAnswerSession?.(id, answer);
            }}
            onFocus={setFocused}
            onSelect={(id) => {
              onSelectSession?.(id);
            }}
            onToggle={() => {
              toggle(group.id);
            }}
            selectedId={selectedSessionId}
            tabStopId={tabStopId}
          />
        ))}
      </div>
    </section>
  );
};
