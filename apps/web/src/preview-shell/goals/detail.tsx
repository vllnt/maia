"use client";

import { cn } from "@vllnt/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";
import type { ReactNode } from "react";

import { asciiBar } from "../ascii";
import { ShellLink as Link } from "../navigation";
import {
  type Principal,
  PrincipalAvatar,
  principalOf,
  PrincipalPicker,
  type Roster,
  rosterOf,
} from "../people";

import {
  ageOf,
  columnLabelOf,
  columnOf,
  dependentsOf,
  runningOf,
} from "./board";
import type { GoalSession } from "./changes";
import {
  CAPS,
  GoalActions,
  goalLineOf,
  GoalMark,
  LabelChips,
  META,
  OwnerFace,
  principalIn,
  TITLE,
} from "./items";
import { type GoalLinks, previewGoalLinksOf } from "./links";
import type { Goal, GoalActionKind, GoalRole } from "./model";
import { useGoalBoard } from "./store";

export type GoalDetailProps = {
  readonly goalId: string;
  /** The Workspace whose `/preview` routes the detail links to, and whose People, Agents and Teams it names. */
  readonly workspaceId: string;
};

const BODY =
  "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]";
const ROW_LINK =
  "flex h-8 items-center gap-x-2 rounded-[0.4375rem] px-2 hover:bg-[oklch(var(--shell-row-hover))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";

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
        <Link className={ROW_LINK} href={links.goal(other.id)} scroll={false}>
          <GoalMark column={columnOf(other.state)} />
          <span className={cn(TITLE, "font-normal")}>{other.title}</span>
          <span className={cn(META, "ml-auto shrink-0")}>
            {columnLabelOf(columnOf(other.state))}
          </span>
        </Link>
      </li>
    ))}
  </ul>
);

const ROLE_LABELS: Readonly<Record<GoalRole, string>> = {
  assignee: "Assignee",
  reviewers: "Reviewers",
  watchers: "Watchers",
};

type PeopleProps = {
  readonly onPeople: (role: GoalRole, ids: readonly string[]) => void;
  readonly principals: readonly Principal[];
};

/** The picker's trigger: the chosen principals' avatars and names, or "Unassigned" / "None". */
const PeopleButton = ({
  chosen,
  label,
  ...trigger
}: {
  readonly chosen: readonly Principal[];
  readonly label: string;
}) => {
  const names = chosen.map(({ name }) => name).join(", ");
  return (
    <button
      {...trigger}
      aria-label={`${label}: ${names === "" ? "none" : names}. Change`}
      className={cn(ROW_LINK, "h-7 min-w-0 px-1.5")}
      type="button"
    >
      {chosen.length === 0 ? (
        <span className={META}>
          {label === "Assignee" ? "Unassigned" : "None"}
        </span>
      ) : (
        <>
          <span className="flex shrink-0 gap-x-0.5">
            {chosen.map((principal) => (
              <PrincipalAvatar key={principal.id} principal={principal} />
            ))}
          </span>
          <span className="truncate">{names}</span>
        </>
      )}
    </button>
  );
};

/** One role's principals, changed through the shared People, Agents and Teams picker; an Agent assignee also offers its chat. */
const PeopleFact = ({
  ids,
  links,
  onPeople,
  part,
  principals,
}: PeopleProps & {
  readonly ids: readonly string[];
  readonly links: GoalLinks;
  /** Which of the goal's roles the fact shows. */
  readonly part: GoalRole;
}) => {
  const chosen = ids.flatMap((id) => principalIn(principals, id) ?? []);
  const single = part === "assignee";
  const agent = single && chosen[0]?.kind === "agent" ? chosen[0] : undefined;
  return (
    <Fact
      label={ROLE_LABELS[part]}
      value={
        <>
          <PrincipalPicker
            label={ROLE_LABELS[part]}
            multiple={!single}
            onChange={(next) => {
              onPeople(part, next);
            }}
            principals={principals}
            selected={ids}
          >
            <PeopleButton chosen={chosen} label={ROLE_LABELS[part]} />
          </PrincipalPicker>
          {agent === undefined ? null : (
            <Link
              aria-label={`Chat with ${agent.name}`}
              className={cn(
                ROW_LINK,
                "h-6 text-[oklch(var(--shell-text-secondary))]",
              )}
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

const Facts = ({
  goal,
  links,
  ...people
}: PeopleProps & {
  readonly goal: Goal;
  readonly links: GoalLinks;
}) => (
  <dl className="flex flex-col">
    <PeopleFact
      {...people}
      ids={goal.assigneeId === undefined ? [] : [goal.assigneeId]}
      links={links}
      part="assignee"
    />
    <PeopleFact
      {...people}
      ids={goal.reviewerIds}
      links={links}
      part="reviewers"
    />
    <PeopleFact
      {...people}
      ids={goal.watcherIds}
      links={links}
      part="watchers"
    />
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
      label="Priority"
      value={<span className="capitalize">{goal.priority}</span>}
    />
    {goal.due === undefined ? null : (
      <Fact
        label="Due"
        value={<span className="tabular-nums">{goal.due}</span>}
      />
    )}
    {goal.progress === undefined ? null : (
      <Fact
        label="Progress"
        value={
          <span className="flex items-center gap-x-2 tabular-nums">
            <span aria-hidden="true" className="font-mono">
              {asciiBar(goal.progress / 100, 12)}
            </span>
            {`${String(goal.progress)}%`}
          </span>
        }
      />
    )}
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

const Dependencies = ({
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

const SessionList = ({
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
            const content = (
              <>
                <span className={cn(TITLE, "font-normal")}>
                  {session.title}
                </span>
                <span className={cn(META, "ml-auto shrink-0 truncate")}>
                  {session.id === goal.sessionId
                    ? `Holds the goal · ${session.statusLine}`
                    : session.statusLine}
                </span>
              </>
            );
            return (
              <li key={session.id}>
                {href === undefined ? (
                  <span className={ROW_LINK}>{content}</span>
                ) : (
                  <Link className={ROW_LINK} href={href}>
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

/** Who did what, newest first: the actor's avatar and name, "on behalf of" when an Agent acted for someone, the change and its age. */
const Activity = ({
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
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                <span className="text-[oklch(var(--shell-text-primary))]">
                  {nameIn(roster, entry.actorId)}
                </span>
                {entry.onBehalfOfId === undefined ? null : (
                  <span className={META}>
                    {`on behalf of ${nameIn(roster, entry.onBehalfOfId)}`}
                  </span>
                )}
              </span>
              <span className="text-[oklch(var(--shell-text-secondary))]">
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

const STATE_NOTES: Partial<Record<Goal["state"], string>> = {
  blocked: " · on hold",
  waiting: " · waiting on its needs",
};

const DetailHeader = ({
  goal,
  now,
  onAction,
  sessions,
}: {
  readonly goal: Goal;
  readonly now: string;
  readonly onAction: (goalId: string, kind: GoalActionKind) => void;
  readonly sessions: Readonly<Record<string, GoalSession>>;
}) => {
  const line = goalLineOf(goal, sessions);
  return (
    <header className="flex flex-col gap-y-3">
      <p className={cn(META, "flex items-center gap-x-2")}>
        <GoalMark
          column={columnOf(goal.state)}
          running={runningOf(goal, sessions)}
        />
        {`${columnLabelOf(columnOf(goal.state))}${STATE_NOTES[goal.state] ?? ""}`}
        <span aria-hidden="true">·</span>
        <span className="tabular-nums">{`created ${ageOf(goal.createdAt, now)} ago`}</span>
      </p>
      <h2
        className="text-[1.125rem] font-[var(--shell-fw-semibold)] leading-7 text-[oklch(var(--shell-text-primary))]"
        id={`goal-${goal.id}-title`}
      >
        {goal.title}
      </h2>
      {line === undefined ? null : (
        <p className={cn(META, line.tone)}>{line.text}</p>
      )}
      <GoalActions goal={goal} onAction={onAction} size="md" />
    </header>
  );
};

/** A goal's full detail: what it asks for, its assignee, its needs, its Sessions and its history. The page and the drawer both render it. */
export const GoalDetail = ({ goalId, workspaceId }: GoalDetailProps) => {
  const links = previewGoalLinksOf(workspaceId);
  const { change, state } = useGoalBoard(workspaceId);
  const roster = rosterOf(workspaceId);
  const goal = state.goals.find(({ id }) => id === goalId);
  if (goal === undefined)
    return <p className={cn(META, "p-6")}>This goal no longer exists.</p>;
  const handleAction = (id: string, kind: GoalActionKind) => {
    change({ actor: roster.viewerId, goalId: id, kind });
  };
  const handlePeople = (role: GoalRole, ids: readonly string[]) => {
    change({
      actor: roster.viewerId,
      goalId: goal.id,
      ids,
      kind: "set-people",
      role,
    });
  };
  return (
    <article
      aria-labelledby={`goal-${goal.id}-title`}
      className="flex flex-col gap-y-6"
    >
      <DetailHeader
        goal={goal}
        now={state.now}
        onAction={handleAction}
        sessions={state.sessions}
      />
      {goal.description === "" ? null : (
        <p className={cn(BODY, "whitespace-pre-wrap")}>{goal.description}</p>
      )}
      <Facts
        goal={goal}
        links={links}
        onPeople={handlePeople}
        principals={roster.principals}
      />
      <Dependencies goal={goal} goals={state.goals} links={links} />
      <SessionList goal={goal} links={links} sessions={state.sessions} />
      <Activity goal={goal} now={state.now} roster={roster} />
    </article>
  );
};

/** The goal in the frame's drawer (the intercepted `goals/[goalId]` route): the detail with the drawer's padding and scroll. */
export const GoalDetailPanel = (props: GoalDetailProps) => (
  <div className="h-full overflow-y-auto p-6">
    <GoalDetail {...props} />
  </div>
);

/** The goal as a full page (a reload or a shared link), with a way back to its list. */
export const GoalPage = (props: GoalDetailProps) => {
  const { state } = useGoalBoard(props.workspaceId);
  const projectId = state.goals.find(
    ({ id }) => id === props.goalId,
  )?.projectId;
  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-y-4 overflow-y-auto px-[var(--shell-chat-pad-x)] py-6">
      <Link
        className={cn(
          META,
          "flex w-fit items-center gap-x-1.5 hover:text-[oklch(var(--shell-text-primary))]",
        )}
        href={previewGoalLinksOf(props.workspaceId).goals(projectId)}
      >
        <ArrowLeft
          aria-hidden="true"
          className="h-3.5 w-3.5"
          strokeWidth={1.5}
        />
        {projectId === undefined ? "Goals" : "Project goals"}
      </Link>
      <GoalDetail {...props} />
    </div>
  );
};
