"use client";

import { cn } from "@vllnt/ui";
import { Link2 } from "lucide-react";

import { FOCUS, ListRowBody, listRowClass, TOUCH_TARGET } from "../../../rows";
import type { AgentRow, SessionStatus } from "../..";
import { AsciiSpinner } from "../../ascii";
import { ShellLink as Link } from "../../navigation";
import { type Principal, PrincipalAvatar } from "../../people";
import { agentFaceOf } from "../../rail";
import { TONE_BORDER, TONE_TEXT } from "../../settings";
import type { GoalSession } from "../model";
import type { Goal, GoalActionKind, GoalColumnId, GoalState } from "../model";
import {
  ACTION_LABELS,
  actionsOf,
  ageOf,
  columnOf,
  dependencyHintOf,
  labelTextOf,
  runningOf,
  startBlockerOf,
} from "../model";

/** Why a host without `board.task.update` shows Accept, priority and Edit text disabled. */
export const NOT_OFFERED_HERE =
  "Not available in the desktop and mobile apps yet: change it in the browser or with the CLI.";

/** What every goal item reads beside its goal. */
export type GoalItemContext = {
  /** Whether the host sends `board.task.update` (Accept). */
  readonly canUpdate: boolean;
  readonly goals: readonly Goal[];
  readonly now: string;
  readonly onAction: (goalId: string, kind: GoalActionKind) => void;
  /** The Workspace's people, Agents and Teams: every assignee is one of them. */
  readonly principals: readonly Principal[];
  readonly sessions: Readonly<Record<string, GoalSession>>;
};

export const TITLE =
  "truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))]";
export const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
export const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";

/** An Agent's initial on a grey square (18 px; colour stays for status), or a dashed square when the goal has no assignee. */
export const AgentFace = ({
  agent,
  size = "sm",
}: {
  readonly agent?: AgentRow;
  readonly size?: "md" | "sm";
}) => {
  const box =
    size === "sm"
      ? "h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] rounded-[var(--shell-rail-project-icon-radius)] text-[length:var(--shell-fs-caps-rail)]"
      : "h-7 w-7 rounded-[0.4375rem] text-[length:var(--shell-fs-row)]";
  if (agent === undefined)
    return (
      <span
        aria-label="No Agent assigned"
        className={cn(
          box,
          "inline-block shrink-0 border border-dashed border-[oklch(var(--shell-text-muted))]",
        )}
        role="img"
      />
    );
  const face = agentFaceOf(agent);
  return (
    <span
      aria-label={agent.name}
      className={cn(
        box,
        "inline-flex shrink-0 items-center justify-center bg-[oklch(var(--shell-bubble-bg))] font-[var(--shell-fw-semibold)] leading-none text-[oklch(var(--shell-text-primary))]",
      )}
      role="img"
      title={agent.name}
    >
      {face.initial}
    </span>
  );
};

const NO_OWNER_BOX =
  "inline-block h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 rounded-[var(--shell-rail-project-icon-radius)] border border-dashed border-[oklch(var(--shell-text-muted))]";

/** A goal's owner (person, Agent or Team) as its principal avatar, or a dashed square when nobody owns it. */
export const OwnerFace = ({ owner }: { readonly owner?: Principal }) =>
  owner === undefined ? (
    <span aria-label="Unassigned" className={NO_OWNER_BOX} role="img" />
  ) : (
    <PrincipalAvatar principal={owner} />
  );

/** A principal by id from the Workspace's list. */
export const principalIn = (
  principals: readonly Principal[],
  id: string | undefined,
) => principals.find((principal) => principal.id === id);

const DOT =
  "inline-block h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0 rounded-full";

/** A ring mark: open work, dashed while no one has taken it on. */
const RING = cn(DOT, "border-[1.5px] border-[oklch(var(--status-ring))]");
const DASHED_RING = cn(RING, "border-dashed");

/** Each lane's mark: the shape a task in it shows. */
const MARK: Readonly<Record<GoalColumnId, string>> = {
  backlog: DASHED_RING,
  cancelled:
    "inline-block h-[1.5px] w-[var(--shell-thread-dot)] shrink-0 bg-[oklch(var(--shell-text-muted))]",
  done: cn(DOT, "bg-[oklch(var(--status-done))]"),
  "in-progress": cn(
    RING,
    "bg-[linear-gradient(90deg,oklch(var(--status-ring))_50%,transparent_50%)]",
  ),
  "in-review": RING,
  triage: DASHED_RING,
};

/** The task's state as a shape: dashed ring (triage, backlog), half ring (in progress; the running motion while its Session runs), full ring (in review), dot (done), triangle (failed), dash (cancelled). */
export const GoalMark = ({
  running = false,
  state,
}: {
  readonly running?: boolean;
  readonly state: GoalState;
}) => {
  if (running)
    return (
      <span className="inline-flex w-[var(--shell-thread-dot)] shrink-0 items-center justify-center text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        <AsciiSpinner label="Running" motion="run" />
      </span>
    );
  if (state === "failed")
    return (
      <svg
        aria-hidden="true"
        className="h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0 text-[oklch(var(--status-failed))]"
        fill="currentColor"
        viewBox="0 0 8 8"
      >
        <path d="M4 1.1 7 6.9H1z" />
      </svg>
    );
  return <span aria-hidden="true" className={MARK[columnOf(state)]} />;
};

const SESSION_TONE: Readonly<Record<SessionStatus, string>> = {
  done: "text-[oklch(var(--status-done))]",
  failed: "text-[oklch(var(--status-failed))]",
  idle: "text-[oklch(var(--shell-text-secondary))]",
  "needs-you": "text-[oklch(var(--status-needs-you))]",
  running: "text-[oklch(var(--shell-text-secondary))]",
  unread: "text-[oklch(var(--status-unread))]",
};

/** The claiming Session's status line, or the goal's result or reason once settled. */
export const goalLineOf = (
  goal: Goal,
  sessions: Readonly<Record<string, GoalSession>>,
) => {
  const session =
    goal.sessionId === undefined ? undefined : sessions[goal.sessionId];
  if (goal.state === "claimed" && session !== undefined)
    return { text: session.statusLine, tone: SESSION_TONE[session.status] };
  if (goal.state === "failed" && goal.reason !== undefined)
    return { text: goal.reason, tone: SESSION_TONE.failed };
  if (goal.state === "completed" && goal.result !== undefined)
    return { text: goal.result, tone: SESSION_TONE.idle };
  const blocker = startBlockerOf(goal);
  return blocker === undefined
    ? undefined
    : { text: blocker, tone: "text-[oklch(var(--shell-text-muted))]" };
};

export const LabelChips = ({ goal }: { readonly goal: Goal }) =>
  goal.labels.length === 0 ? null : (
    <ul aria-label="Labels" className="flex min-w-0 flex-wrap gap-1">
      {goal.labels.map((label) => (
        <li
          className="rounded-[0.3125rem] bg-[oklch(var(--shell-bubble-bg))] px-1.5 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]"
          key={labelTextOf(label)}
        >
          {labelTextOf(label)}
        </li>
      ))}
    </ul>
  );

const PRIORITY_STYLE = {
  high: TONE_TEXT["needs-you"],
  low: "text-[oklch(var(--shell-text-muted))]",
  urgent: cn("border", TONE_TEXT.broken, TONE_BORDER.broken),
} as const;

/** The task's priority as a small tag; normal, the default, shows none. */
export const PriorityTag = ({ goal }: { readonly goal: Goal }) =>
  goal.priority === "normal" ? null : (
    <span
      className={cn(
        META,
        "shrink-0 rounded-[0.3125rem] px-1.5 font-[var(--shell-fw-medium)] capitalize",
        PRIORITY_STYLE[goal.priority],
      )}
      title={`Priority: ${goal.priority}`}
    >
      {goal.priority}
    </span>
  );

const ACTION_STYLE: Readonly<Record<GoalActionKind, string>> = {
  accept:
    "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
  cancel: "text-[oklch(var(--shell-text-secondary))]",
  complete: "text-[oklch(var(--shell-text-primary))]",
  reopen: "text-[oklch(var(--shell-text-secondary))]",
  start:
    "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
};

/** The goal's allowed actions as small buttons; Start reads as one step (a Session, then the claim). */
const ACTION_TITLE: Partial<Record<GoalActionKind, string>> = {
  start: "Claim the task and start a Session on it",
};

/** The goal's allowed actions as small buttons; Start reads as one step (a Session, then the claim). Accept stays in place, disabled, where the host cannot send it. */
export const GoalActions = ({
  canUpdate,
  goal,
  onAction,
  size = "sm",
}: {
  readonly canUpdate: boolean;
  readonly goal: Goal;
  readonly onAction: (goalId: string, kind: GoalActionKind) => void;
  readonly size?: "md" | "sm";
}) => (
  <div className="flex shrink-0 items-center gap-1">
    {actionsOf(goal).map((kind) => {
      const held = kind === "accept" && !canUpdate;
      return (
        <button
          aria-disabled={held ? true : undefined}
          aria-label={`${ACTION_LABELS[kind]} “${goal.title}”`}
          className={cn(
            "rounded-[0.4375rem] px-2 font-[var(--shell-fw-medium)] hover:bg-[oklch(var(--shell-row-hover))]",
            size === "sm"
              ? "h-6 text-[length:var(--shell-fs-meta)]"
              : "h-8 text-[length:var(--shell-fs-row)]",
            TOUCH_TARGET,
            FOCUS,
            ACTION_STYLE[kind],
            held && "cursor-not-allowed opacity-50",
          )}
          data-goal-action={kind}
          key={kind}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!held) onAction(goal.id, kind);
          }}
          title={held ? NOT_OFFERED_HERE : ACTION_TITLE[kind]}
          type="button"
        >
          {ACTION_LABELS[kind]}
        </button>
      );
    })}
  </div>
);

type ItemProps = {
  readonly context: GoalItemContext;
  readonly goal: Goal;
  readonly href: string;
};

/** A card's dependency hint ("Waits on …"), when it has one. */
const CardHint = ({ hint }: { readonly hint?: string }) =>
  hint === undefined ? null : (
    <span
      className={cn(
        META,
        "flex items-center gap-x-1 text-[oklch(var(--shell-text-muted))]",
      )}
    >
      <Link2 aria-hidden="true" className="h-3 w-3 shrink-0" />
      <span className="truncate" title={hint}>
        {hint}
      </span>
    </span>
  );

/** A board card: title, labels, the dependency hint, the Session's status, the assignee and the age; the lane draws the list item around it. */
export const GoalCard = ({ context, goal, href }: ItemProps) => {
  const owner = principalIn(context.principals, goal.assigneeId);
  const line = goalLineOf(goal, context.sessions);
  const hint = dependencyHintOf(goal, context.goals);
  return (
    <div className="group/row relative">
      <Link
        className={cn(
          "flex flex-col gap-y-2 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-canvas))] p-3 hover:bg-[oklch(var(--shell-row-hover))]",
          FOCUS,
        )}
        data-goal-id={goal.id}
        href={href}
        scroll={false}
      >
        <span className="flex items-start gap-x-2">
          <span className="mt-[0.3125rem]">
            <GoalMark
              running={runningOf(goal, context.sessions)}
              state={goal.state}
            />
          </span>
          <span
            className={cn(
              TITLE,
              "line-clamp-2 min-w-0 flex-1 whitespace-normal",
            )}
          >
            {goal.title}
          </span>
          <PriorityTag goal={goal} />
        </span>
        <LabelChips goal={goal} />
        <CardHint hint={hint} />
        {line === undefined ? null : (
          <span className={cn(META, "line-clamp-2", line.tone)}>
            {line.text}
          </span>
        )}
        <span className="flex items-center gap-x-2">
          <OwnerFace owner={owner} />
          <span
            className={cn(META, "min-w-0 flex-1 truncate")}
            title={owner?.name ?? "Unassigned"}
          >
            {owner?.name ?? "Unassigned"}
          </span>
          <span className={cn(META, "tabular-nums")}>
            {ageOf(goal.createdAt, context.now)}
          </span>
        </span>
      </Link>
      <HoverActions at="right-2 top-2" context={context} goal={goal} />
    </div>
  );
};

/**
 * An item's actions over its corner (`at`), shown while a pointer rests on
 * the item (`group/row`) or it holds the focus, as the Sessions list's menu.
 * A touch screen has no hover: the task's page holds them there.
 */
const HoverActions = ({
  at,
  context: { canUpdate, onAction: handleAction },
  goal,
}: Pick<ItemProps, "context" | "goal"> & { readonly at: string }) => (
  <span
    className={cn(
      "absolute flex rounded-[var(--shell-rail-row-radius)] bg-[oklch(var(--shell-row-hover))] opacity-0 focus-within:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:hidden",
      at,
    )}
  >
    <GoalActions canUpdate={canUpdate} goal={goal} onAction={handleAction} />
  </span>
);

/** The age a row's actions cover, where a pointer can show them. */
const AGE_UNDER_ACTIONS =
  "w-10 group-focus-within/row:invisible group-hover/row:invisible [@media(hover:none)]:visible";

/** A task as the shell's two-line list row: mark, owner, title over its status line, priority, labels and age. */
export const GoalRowLink = ({
  actions = false,
  className,
  context,
  goal,
  href,
}: ItemProps & {
  /** Hover actions cover the age. */
  readonly actions?: boolean;
  /** Classes besides the row's own, such as sharing a line with buttons. */
  readonly className?: string;
}) => {
  const owner = principalIn(context.principals, goal.assigneeId);
  const line = goalLineOf(goal, context.sessions);
  const subtitle =
    line?.text ??
    dependencyHintOf(goal, context.goals) ??
    owner?.name ??
    "Unassigned";
  return (
    <Link
      className={cn(listRowClass({ twoLines: true }), className)}
      data-goal-id={goal.id}
      href={href}
      scroll={false}
    >
      <ListRowBody
        icon={<OwnerFace owner={owner} />}
        marks={
          <>
            <PriorityTag goal={goal} />
            <span className="hidden min-w-0 max-w-[40%] lg:block">
              <LabelChips goal={goal} />
            </span>
          </>
        }
        status={
          <GoalMark
            running={runningOf(goal, context.sessions)}
            state={goal.state}
          />
        }
        subtitle={<span className={line?.tone}>{subtitle}</span>}
        subtitleText={subtitle}
        time={ageOf(goal.createdAt, context.now)}
        timeClassName={actions ? AGE_UNDER_ACTIONS : "w-10"}
        title={goal.title}
        titleText={goal.title}
      />
    </Link>
  );
};

/** A list row with its actions over its age on hover or focus; the list (`WindowedList`) draws the list item around it. */
export const GoalRow = (props: ItemProps) => (
  <div className="group/row relative">
    <GoalRowLink {...props} actions />
    <HoverActions
      at="right-[calc(var(--shell-thread-row-pad-x)-0.25rem)] top-1/2 -translate-y-1/2"
      context={props.context}
      goal={props.goal}
    />
  </div>
);
