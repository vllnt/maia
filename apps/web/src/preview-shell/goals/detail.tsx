"use client";

import {
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";

import { TOUCH_TARGET } from "../../rows";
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
  acceptOf,
  ageOf,
  columnLabelOf,
  columnOf,
  declineOf,
  dependentsOf,
  runningOf,
} from "./board";
import { type GoalSession, goalTextOf } from "./changes";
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
import { type GoalKey, isTextField } from "./keys";
import { type GoalLinks, previewGoalLinksOf } from "./links";
import type { Goal, GoalActionKind, GoalPriority } from "./model";
import { useGoalBoard } from "./store";
import {
  focusFirstAction,
  goalPressOf,
  PrioritySelect,
  useGoalKeys,
} from "./toolbar";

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
          <GoalMark state={other.state} />
          <span className={cn(TITLE, "font-normal")}>{other.title}</span>
          <span className={cn(META, "ml-auto shrink-0")}>
            {columnLabelOf(columnOf(other.state))}
          </span>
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
    className={cn(ROW_LINK, "h-7 min-w-0 px-1.5", TOUCH_TARGET)}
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
  onPriority,
  ...people
}: PeopleProps & {
  readonly goal: Goal;
  readonly links: GoalLinks;
  readonly onPriority: (priority: GoalPriority) => void;
}) => (
  <dl className="flex flex-col">
    <AssigneeFact {...people} goal={goal} links={links} />
    <Fact
      label="Priority"
      value={
        <PrioritySelect
          label="Priority"
          onChange={onPriority}
          value={goal.priority}
        />
      }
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

/** How the claiming Session holds the task: a `session` claim holds until the Session ends. */
const HOLDS = {
  lease: "Holds the task",
  session: "Holds the task until it ends",
} as const;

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
                    ? `${HOLDS[goal.claimBinding ?? "lease"]} · ${session.statusLine}`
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

/** Who did what, newest first: the actor's avatar and name, the change and its age. */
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

const STATE_NOTES: Partial<Record<Goal["state"], string>> = {
  blocked: " · on hold",
  failed: " · failed",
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
        <GoalMark running={runningOf(goal, sessions)} state={goal.state} />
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

/** The text in the editor, and the revision it opened on (compare-and-set). */
type Editing = { readonly revision?: string; readonly text: string };

const BUTTON = cn(
  "h-8 rounded-[0.4375rem] px-3 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]",
  TOUCH_TARGET,
);

type EditorProps = {
  readonly editing: Editing;
  readonly goal: Goal;
  readonly onDone: () => void;
  readonly onEdit: (editing: Editing) => void;
  readonly onSave: () => void;
};

/** The editor's warning once the task moved past the revision it opened on, with Reload. */
const StaleHint = ({
  editing,
  goal,
  onEdit,
}: Pick<EditorProps, "editing" | "goal" | "onEdit">) =>
  editing.revision === goal.revision ? null : (
    <p
      className={cn(META, "text-[oklch(var(--status-needs-you))]")}
      role="status"
    >
      This task changed since you started editing, so Save would be refused.{" "}
      <button
        className="underline underline-offset-2"
        onClick={() => {
          onEdit({ revision: goal.revision, text: goalTextOf(goal) });
        }}
        type="button"
      >
        Reload it
      </button>
    </p>
  );

const EditorButtons = ({ onDone }: Pick<EditorProps, "onDone">) => (
  <div className="flex flex-wrap items-center gap-2">
    <button
      className={cn(
        BUTTON,
        "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))]",
      )}
      type="submit"
    >
      Save
    </button>
    <button
      className={cn(BUTTON, "text-[oklch(var(--shell-text-secondary))]")}
      onClick={onDone}
      type="button"
    >
      Cancel
    </button>
    <span className={cn(META, "text-[oklch(var(--shell-text-muted))]")}>
      Mod+Enter saves, Esc cancels
    </span>
  </div>
);

/**
 * `E`: the task's whole text, its first line the title. Save sends it at
 * the revision the editor opened on; when the task changed since, the
 * editor says so and Reload takes the newer text (the Node would refuse).
 */
const TextEditor = ({ editing, goal, onDone, onEdit, onSave }: EditorProps) => {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <form
      aria-label="Edit the task"
      className="flex flex-col gap-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <textarea
        aria-label="Task text"
        className={cn(
          BODY,
          "min-h-40 w-full resize-y rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3 outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]",
        )}
        onChange={(event) => {
          onEdit({ ...editing, text: event.target.value });
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onDone();
          else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSave();
          }
        }}
        ref={field}
        value={editing.text}
      />
      <StaleHint editing={editing} goal={goal} onEdit={onEdit} />
      <EditorButtons onDone={onDone} />
    </form>
  );
};

/**
 * The drawer's keys, over the task it shows: E edits, A opens the
 * assignee picker, S focuses the actions, Y and X accept or decline, P
 * then 1 to 4 set the priority. A press counts inside `root`'s drawer (or
 * anywhere on the full page), never in a field.
 */
const useDetailKeys = (
  root: RefObject<HTMLElement | null>,
  goal: Goal | undefined,
  act: {
    readonly onAction: (kind: GoalActionKind) => void;
    readonly onEdit: () => void;
    readonly onPriority: (priority: GoalPriority) => void;
  },
) => {
  useGoalKeys((event, { priority }) => {
    const article = root.current;
    const scope = article?.closest("[role='dialog']") ?? document.body;
    if (goal === undefined || article === null) return false;
    if (!(event.target instanceof Node) || !scope.contains(event.target))
      return false;
    if (priority !== undefined) {
      act.onPriority(priority);
      return true;
    }
    const key = goalPressOf(event, isTextField(event.target));
    const kind =
      key === "accept"
        ? acceptOf(goal)
        : key === "decline"
          ? declineOf(goal)
          : undefined;
    const drawerAct: Partial<Record<GoalKey, () => void>> = {
      assign: () =>
        article.querySelector<HTMLElement>("[data-goal-assign]")?.click(),
      edit: act.onEdit,
      state: () => {
        focusFirstAction(article);
      },
    };
    const run = key === undefined ? undefined : drawerAct[key];
    if (kind !== undefined) act.onAction(kind);
    else if (run === undefined) return key === "priority";
    else run();
    return true;
  });
};

/** The task's description and its Edit button (`E`). */
const Description = ({
  goal,
  onEdit,
}: {
  readonly goal: Goal;
  readonly onEdit: () => void;
}) => (
  <div className="flex flex-col items-start gap-y-2">
    {goal.description === "" ? null : (
      <p className={cn(BODY, "whitespace-pre-wrap break-words")}>
        {goal.description}
      </p>
    )}
    <button
      className={cn(
        BUTTON,
        "-ml-3 inline-flex items-center gap-x-2 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]",
      )}
      onClick={onEdit}
      type="button"
    >
      <span>Edit text</span>
      <kbd
        aria-hidden="true"
        className="font-sans text-[oklch(var(--shell-text-muted))]"
      >
        E
      </kbd>
    </button>
  </div>
);

/** The task's text: its description, or the editor while one is open. */
const GoalText = ({
  editing,
  goal,
  onEdit,
  onSave,
  onStart,
}: {
  readonly editing?: Editing;
  readonly goal: Goal;
  readonly onEdit: (editing?: Editing) => void;
  readonly onSave: (editing: Editing) => void;
  readonly onStart: () => void;
}) =>
  editing === undefined ? (
    <Description goal={goal} onEdit={onStart} />
  ) : (
    <TextEditor
      editing={editing}
      goal={goal}
      onDone={() => {
        onEdit();
      }}
      onEdit={onEdit}
      onSave={() => {
        onSave(editing);
        onEdit();
      }}
    />
  );

/** A goal's full detail: what it asks for, its assignee, its needs, its Sessions and its history. The page and the drawer both render it. */
export const GoalDetail = ({ goalId, workspaceId }: GoalDetailProps) => {
  const links = previewGoalLinksOf(workspaceId);
  const { change, state } = useGoalBoard(workspaceId);
  const roster = rosterOf(workspaceId, state.agents);
  const goal = state.goals.find(({ id }) => id === goalId);
  const [editing, setEditing] = useState<Editing>();
  const root = useRef<HTMLElement>(null);
  const actor = roster.viewerId;
  const edit = () => {
    if (goal !== undefined)
      setEditing({ revision: goal.revision, text: goalTextOf(goal) });
  };
  const handlePriority = (priority: GoalPriority) => {
    change({ actor, goalId, kind: "update", priority });
  };
  useDetailKeys(root, goal, {
    onAction: (kind) => {
      change({ actor, goalId, kind });
    },
    onEdit: edit,
    onPriority: handlePriority,
  });
  if (goal === undefined)
    return <p className={cn(META, "p-6")}>This task no longer exists.</p>;
  const handleAction = (id: string, kind: GoalActionKind) => {
    change({ actor, goalId: id, kind });
  };
  return (
    <article
      aria-labelledby={`goal-${goal.id}-title`}
      className="flex flex-col gap-y-6"
      ref={root}
    >
      <DetailHeader
        goal={goal}
        now={state.now}
        onAction={handleAction}
        sessions={state.sessions}
      />
      <GoalText
        editing={editing}
        goal={goal}
        onEdit={setEditing}
        onSave={(saved) => {
          change({ actor, goalId, kind: "update", ...saved });
        }}
        onStart={edit}
      />
      <Facts
        goal={goal}
        links={links}
        onAssign={(assigneeId) => {
          change({
            actor,
            goalId,
            kind: "assign",
            ...(assigneeId === undefined ? {} : { assigneeId }),
          });
        }}
        onPriority={handlePriority}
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
        {projectId === undefined ? "Tasks" : "Project tasks"}
      </Link>
      <GoalDetail {...props} />
    </div>
  );
};
