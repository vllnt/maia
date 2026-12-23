"use client";

import { cn } from "@vllnt/ui";
import { MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import { FOCUS, ListRowBody, listRowClass, TOUCH_TARGET } from "../../../rows";
import { ShellLink as Link } from "../../navigation";
import {
  type Principal,
  PrincipalAvatar,
  principalOf,
  PrincipalPicker,
  type Roster,
} from "../../people";
import type { GoalLinks } from "../items";
import {
  CAPS,
  GoalMark,
  LabelChips,
  META,
  OwnerFace,
  principalIn,
} from "../items";
import { PrioritySelect } from "../items";
import type { Goal, GoalPriority } from "../model";
import type { GoalSession } from "../model";
import { ageOf, columnLabelOf, columnOf, dependentsOf } from "../model";

/** A small control in a fact's line: the assignee, Chat. */
const PILL = cn(
  "flex h-7 min-w-0 items-center gap-x-2 rounded-[0.4375rem] px-1.5 hover:bg-[oklch(var(--shell-row-hover))]",
  TOUCH_TARGET,
  FOCUS,
);

export const HELD = "cursor-not-allowed opacity-50";

const Section = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => (
  <section className="flex flex-col gap-y-2">
    <h3 className={CAPS}>{title}</h3>
    {children}
  </section>
);

const Fact = ({
  label,
  value,
}: {
  readonly label: string;
  readonly value: ReactNode;
}) => (
  <div className="flex min-h-7 items-center gap-x-3">
    <dt className={cn(META, "w-24 shrink-0")}>{label}</dt>
    <dd className="flex min-w-0 items-center gap-x-2 text-[length:var(--shell-fs-row)] text-[oklch(var(--shell-text-primary))]">
      {value}
    </dd>
  </div>
);

const GoalLinkList = ({
  goals,
  links,
}: {
  readonly goals: readonly Goal[];
  readonly links: GoalLinks;
}) => (
  <ul className="flex flex-col">
    {goals.map((other) => (
      <li key={other.id}>
        <Link
          className={listRowClass()}
          href={links.goal(other.id)}
          scroll={false}
        >
          <ListRowBody
            status={<GoalMark state={other.state} />}
            time={columnLabelOf(columnOf(other.state))}
            title={other.title}
            titleText={other.title}
          />
        </Link>
      </li>
    ))}
  </ul>
);

type PeopleProps = {
  readonly onAssign: (assigneeId?: string) => void;
  readonly principals: readonly Principal[];
};

/** The picker's trigger (`A` opens it): the assignee's avatar and name, or "Unassigned" (the pool). */
const AssigneeButton = ({
  owner,
  ...trigger
}: {
  readonly owner?: Principal;
}) => (
  <button
    {...trigger}
    aria-label={`Assignee: ${owner?.name ?? "none"}. Change`}
    className={PILL}
    data-goal-assign=""
    type="button"
  >
    {owner === undefined ? (
      <span className={META}>Unassigned</span>
    ) : (
      <>
        <PrincipalAvatar principal={owner} />
        <span className="truncate">{owner.name}</span>
      </>
    )}
  </button>
);

/** The assignee (a person, an Agent, or none: the pool), through the shared picker; an Agent also offers its chat. */
const AssigneeFact = ({
  goal,
  links,
  onAssign,
  principals,
}: PeopleProps & {
  readonly goal: Goal;
  readonly links: GoalLinks;
}) => {
  const owner = principalIn(principals, goal.assigneeId);
  const agent = owner?.kind === "agent" ? owner : undefined;
  return (
    <Fact
      label="Assignee"
      value={
        <>
          <PrincipalPicker
            label="Assignee"
            multiple={false}
            onChange={(next) => {
              onAssign(next.at(-1));
            }}
            principals={principals}
            selected={goal.assigneeId === undefined ? [] : [goal.assigneeId]}
          >
            <AssigneeButton {...(owner === undefined ? {} : { owner })} />
          </PrincipalPicker>
          {agent === undefined ? null : (
            <Link
              aria-label={`Chat with ${agent.name}`}
              className={cn(PILL, "text-[oklch(var(--shell-text-secondary))]")}
              href={links.agent(agent.id)}
            >
              <MessageSquare
                aria-hidden="true"
                className="h-3.5 w-3.5"
                strokeWidth={1.5}
              />
              <span className="text-[length:var(--shell-fs-meta)]">Chat</span>
            </Link>
          )}
        </>
      }
    />
  );
};

/** The priority, or where the host cannot send a change, the priority in a disabled control that says why. */
const PriorityFact = ({
  goal,
  heldBy,
  onPriority,
}: {
  readonly goal: Goal;
  /** The id of the line that says why the host cannot change it. */
  readonly heldBy?: string;
  readonly onPriority: (priority: GoalPriority) => void;
}) => (
  <Fact
    label="Priority"
    value={
      heldBy === undefined ? (
        <PrioritySelect
          label="Priority"
          onChange={onPriority}
          value={goal.priority}
        />
      ) : (
        <button
          aria-describedby={heldBy}
          aria-disabled="true"
          aria-label={`Priority: ${goal.priority}`}
          className={cn(PILL, HELD, "capitalize")}
          type="button"
        >
          {goal.priority}
        </button>
      )
    }
  />
);

export const Facts = ({
  goal,
  heldBy,
  links,
  onPriority,
  ...people
}: PeopleProps & {
  readonly goal: Goal;
  readonly heldBy?: string;
  readonly links: GoalLinks;
  readonly onPriority: (priority: GoalPriority) => void;
}) => (
  <dl className="flex flex-col">
    <AssigneeFact {...people} goal={goal} links={links} />
    <PriorityFact goal={goal} heldBy={heldBy} onPriority={onPriority} />
    <Fact
      label="Labels"
      value={
        goal.labels.length === 0 ? (
          <span className={META}>None</span>
        ) : (
          <LabelChips goal={goal} />
        )
      }
    />
    <Fact
      label="Path"
      value={
        <code className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
          {goal.path}
        </code>
      }
    />
  </dl>
);

export const Dependencies = ({
  goal,
  goals,
  links,
}: {
  readonly goal: Goal;
  readonly goals: readonly Goal[];
  readonly links: GoalLinks;
}) => {
  const needs = goal.needs.flatMap((id) =>
    goals.filter((other) => other.id === id),
  );
  const dependents = dependentsOf(goal, goals);
  if (needs.length === 0 && dependents.length === 0) return null;
  return (
    <Section title="Dependencies">
      {needs.length === 0 ? null : (
        <>
          <p className={META}>Waits on</p>
          <GoalLinkList goals={needs} links={links} />
        </>
      )}
      {dependents.length === 0 ? null : (
        <>
          <p className={META}>Unblocks</p>
          <GoalLinkList goals={dependents} links={links} />
        </>
      )}
    </Section>
  );
};

/** How the claiming Session holds the task: a `session` claim holds until the Session ends. */
const HOLDS = {
  lease: "Holds the task",
  session: "Holds the task until it ends",
} as const;

export const SessionList = ({
  goal,
  links,
  sessions,
}: {
  readonly goal: Goal;
  readonly links: GoalLinks;
  readonly sessions: Readonly<Record<string, GoalSession>>;
}) => {
  const rows = goal.sessionIds.flatMap((id) => {
    const session = sessions[id];
    return session === undefined ? [] : [session];
  });
  return (
    <Section title={`Sessions ${String(rows.length)}`}>
      {rows.length === 0 ? (
        <p className={META}>
          No Session has worked on it yet. Start creates one for the assignee.
        </p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((session) => {
            const href = links.session(session);
            const line =
              session.id === goal.sessionId
                ? `${HOLDS[goal.claimBinding ?? "lease"]} · ${session.statusLine}`
                : session.statusLine;
            const content = (
              <ListRowBody
                subtitle={line}
                subtitleText={line}
                title={session.title}
                titleText={session.title}
              />
            );
            return (
              <li key={session.id}>
                {href === undefined ? (
                  <span className={listRowClass({ twoLines: true })}>
                    {content}
                  </span>
                ) : (
                  <Link
                    className={listRowClass({ twoLines: true })}
                    href={href}
                  >
                    {content}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
};

/** A principal's name in the timeline: "You" for the viewer, the id itself for a principal the roster lacks. */
const nameIn = (roster: Roster, id: string) =>
  id === roster.viewerId ? "You" : (principalOf(roster, id)?.name ?? id);

/** Who did what, newest first: the actor's avatar and name, the change and its age. */
export const Activity = ({
  goal,
  now,
  roster,
}: {
  readonly goal: Goal;
  readonly now: string;
  readonly roster: Roster;
}) => (
  <Section title="Activity">
    <ol className="flex flex-col gap-y-3">
      {[...goal.activity].reverse().map((entry) => {
        const actor = principalOf(roster, entry.actorId);
        return (
          <li className="flex items-start gap-x-2" key={entry.id}>
            <span className="pt-0.5">
              <OwnerFace owner={actor} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]">
              <span className="truncate text-[oklch(var(--shell-text-primary))]">
                {nameIn(roster, entry.actorId)}
              </span>
              <span className="whitespace-pre-wrap break-words text-[oklch(var(--shell-text-secondary))]">
                {entry.text}
              </span>
            </span>
            <span className={cn(META, "shrink-0 tabular-nums")}>
              {ageOf(entry.at, now)}
            </span>
          </li>
        );
      })}
    </ol>
  </Section>
);
