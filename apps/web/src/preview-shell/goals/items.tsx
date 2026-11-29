"use client";

import { cn } from "@vllnt/ui";
import { Link2 } from "lucide-react";

import { asciiBar, AsciiSpinner } from "../ascii";
import { ShellLink as Link } from "../navigation";
import { type Principal, PrincipalAvatar } from "../people";
import { agentFaceOf } from "../rail";

import {
  ACTION_LABELS,
  actionsOf,
  ageOf,
  columnOf,
  dependencyHintOf,
  labelTextOf,
  runningOf,
  startBlockerOf,
} from "./board";
import type { GoalSession } from "./changes";
import type { Goal, GoalActionKind, GoalColumnId } from "./model";

import type { AgentRow, SessionStatus } from "..";

/** What every goal item reads beside its goal. */
export type GoalItemContext = {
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
const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))] focus-visible:bg-[oklch(var(--shell-row-hover))]";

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

/** The goal's column as a shape: ring (backlog), half ring (in progress; the running motion while its Session runs), dot (done), triangle (failed), dash (cancelled). */
export const GoalMark = ({
  column,
  running = false,
}: {
  readonly column: GoalColumnId;
  readonly running?: boolean;
}) => {
  if (running)
    return (
      <span className="inline-flex w-[var(--shell-thread-dot)] shrink-0 items-center justify-center text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        <AsciiSpinner label="Running" motion="run" />
      </span>
    );
  switch (column) {
    case "backlog":
      return (
        <span
          aria-hidden="true"
          className={cn(
            DOT,
            "border-[1.5px] border-dashed border-[oklch(var(--status-ring))]",
          )}
        />
      );
    case "in-progress":
      return (
        <span
          aria-hidden="true"
          className={cn(
            DOT,
            "border-[1.5px] border-[oklch(var(--status-ring))] bg-[linear-gradient(90deg,oklch(var(--status-ring))_50%,transparent_50%)]",
          )}
        />
      );
    case "done":
      return (
        <span
          aria-hidden="true"
          className={cn(DOT, "bg-[oklch(var(--status-done))]")}
        />
      );
    case "failed":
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
    case "cancelled":
      return (
        <span
          aria-hidden="true"
          className="inline-block h-[1.5px] w-[var(--shell-thread-dot)] shrink-0 bg-[oklch(var(--shell-text-muted))]"
        />
      );
  }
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
    return { text: goal.reason, tone: "text-[oklch(var(--status-failed))]" };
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

const ACTION_STYLE: Readonly<Record<GoalActionKind, string>> = {
  cancel: "text-[oklch(var(--shell-text-secondary))]",
  complete: "text-[oklch(var(--shell-text-primary))]",
  reopen: "text-[oklch(var(--shell-text-secondary))]",
  start:
    "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
};

/** The goal's allowed actions as small buttons; Start reads as one step (a Session, then the claim). */
export const GoalActions = ({
  goal,
  onAction,
  size = "sm",
}: {
  readonly goal: Goal;
  readonly onAction: (goalId: string, kind: GoalActionKind) => void;
  readonly size?: "md" | "sm";
}) => (
  <div className="flex shrink-0 items-center gap-1">
    {actionsOf(goal).map((kind) => (
      <button
        aria-label={`${ACTION_LABELS[kind]} “${goal.title}”`}
        className={cn(
          "rounded-[0.4375rem] px-2 font-[var(--shell-fw-medium)] hover:bg-[oklch(var(--shell-row-hover))]",
          size === "sm"
            ? "h-6 text-[length:var(--shell-fs-meta)]"
            : "h-8 text-[length:var(--shell-fs-row)]",
          FOCUS,
          ACTION_STYLE[kind],
        )}
        key={kind}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onAction(goal.id, kind);
        }}
        title={
          kind === "start"
            ? "Claim the goal and start a Session on it"
            : undefined
        }
        type="button"
      >
        {ACTION_LABELS[kind]}
      </button>
    ))}
  </div>
);

const Progress = ({ value }: { readonly value: number }) => (
  <span
    aria-label={`${String(value)}% done`}
    className="shrink-0 font-mono text-[length:var(--shell-fs-meta)] leading-none text-[oklch(var(--shell-text-secondary))]"
    role="img"
  >
    {asciiBar(value / 100, 8)}
  </span>
);

type ItemProps = {
  readonly context: GoalItemContext;
  readonly goal: Goal;
  readonly href: string;
};

/** A board card: title, labels, the dependency hint, the Session's status, the assignee and the age. */
export const GoalCard = ({ context, goal, href }: ItemProps) => {
  const owner = principalIn(context.principals, goal.assigneeId);
  const line = goalLineOf(goal, context.sessions);
  const hint = dependencyHintOf(goal, context.goals);
  const handleAction = context.onAction;
  return (
    <li className="group relative">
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
              column={columnOf(goal.state)}
              running={runningOf(goal, context.sessions)}
            />
          </span>
          <span className={cn(TITLE, "line-clamp-2 whitespace-normal")}>
            {goal.title}
          </span>
        </span>
        <LabelChips goal={goal} />
        {hint === undefined ? null : (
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
        )}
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
          {goal.progress === undefined || goal.state !== "claimed" ? null : (
            <Progress value={goal.progress} />
          )}
          <span className={cn(META, "tabular-nums")}>
            {ageOf(goal.createdAt, context.now)}
          </span>
        </span>
      </Link>
      <div className="absolute right-2 top-2 hidden group-focus-within:block group-hover:block">
        <span className="flex rounded-[0.5rem] bg-[oklch(var(--shell-composer-bg))] shadow-sm">
          <GoalActions goal={goal} onAction={handleAction} />
        </span>
      </div>
    </li>
  );
};

/** A list row (54 px, as the Sessions panel's rows): mark, avatar, title over its status line, labels, age, actions. */
export const GoalRow = ({ context, goal, href }: ItemProps) => {
  const owner = principalIn(context.principals, goal.assigneeId);
  const line = goalLineOf(goal, context.sessions);
  const hint = dependencyHintOf(goal, context.goals);
  const handleAction = context.onAction;
  return (
    <li className="group relative">
      <Link
        className={cn(
          "flex h-[var(--shell-thread-row-h)] items-center gap-x-3 rounded-[var(--shell-rail-row-radius)] px-[var(--shell-thread-row-pad-x)] hover:bg-[oklch(var(--shell-row-hover))]",
          FOCUS,
        )}
        data-goal-id={goal.id}
        href={href}
        scroll={false}
      >
        <GoalMark
          column={columnOf(goal.state)}
          running={runningOf(goal, context.sessions)}
        />
        <OwnerFace owner={owner} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={TITLE} title={goal.title}>
            {goal.title}
          </span>
          <span
            className={cn(META, "truncate", line?.tone)}
            title={line?.text ?? hint ?? owner?.name ?? "Unassigned"}
          >
            {line?.text ?? hint ?? owner?.name ?? "Unassigned"}
          </span>
        </span>
        <span className="hidden min-w-0 max-w-[40%] lg:block">
          <LabelChips goal={goal} />
        </span>
        <span
          className={cn(
            META,
            "w-10 shrink-0 text-right tabular-nums group-focus-within:invisible group-hover:invisible",
          )}
        >
          {ageOf(goal.createdAt, context.now)}
        </span>
      </Link>
      <div className="absolute right-2 top-1/2 hidden -translate-y-1/2 group-focus-within:block group-hover:block">
        <span className="flex rounded-[0.5rem] bg-[oklch(var(--shell-composer-bg))]">
          <GoalActions goal={goal} onAction={handleAction} />
        </span>
      </div>
    </li>
  );
};
