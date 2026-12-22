"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";
import { ArrowLeft, MessageSquare } from "lucide-react";

import { FOCUS, ListRowBody, listRowClass, TOUCH_TARGET } from "../../../rows";
import { ShellLink as Link } from "../../navigation";
import {
  type Principal,
  PrincipalAvatar,
  principalOf,
  PrincipalPicker,
  type Roster,
  rosterOf,
} from "../../people";
import { TONE_TEXT } from "../../settings";
import {
  CAPS,
  GoalActions,
  goalLineOf,
  GoalMark,
  LabelChips,
  META,
  NOT_OFFERED_HERE,
  OwnerFace,
  principalIn,
} from "../items";
import { type GoalLinks, previewGoalLinksOf } from "../items";
import { type GoalOutcome, useGoalBoard } from "../items";
import {
  focusFirstAction,
  goalPressOf,
  PrioritySelect,
  Refusal,
  useGoalKeys,
} from "../items";
import type { Goal, GoalActionKind, GoalPriority } from "../model";
import {
  acceptOf,
  ageOf,
  columnLabelOf,
  columnOf,
  declineOf,
  dependentsOf,
  runningOf,
} from "../model";
import { type GoalChange, type GoalSession, goalTextOf } from "../model";
import { type GoalKey, takesKeys } from "../model";

export type GoalDetailProps = {
  readonly goalId: string;
  /** The Workspace whose `/preview` routes the detail links to, and whose People, Agents and Teams it names. */
  readonly workspaceId: string;
};

const BODY =
  "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)] text-[oklch(var(--shell-text-primary))]";
/** A small control in a fact's line: the assignee, Chat. */
const PILL = cn(
  "flex h-7 min-w-0 items-center gap-x-2 rounded-[0.4375rem] px-1.5 hover:bg-[oklch(var(--shell-row-hover))]",
  TOUCH_TARGET,
  FOCUS,
);
const HELD = "cursor-not-allowed opacity-50";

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

const Facts = ({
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
  canUpdate,
  goal,
  now,
  onAction,
  sessions,
}: {
  readonly canUpdate: boolean;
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
      <GoalActions
        canUpdate={canUpdate}
        goal={goal}
        onAction={onAction}
        size="md"
      />
    </header>
  );
};

/**
 * The text in the editor, the revision it opened on (compare-and-set),
 * whether a Save waits on the Node, and its refusal.
 */
type Editing = {
  readonly problem?: string;
  readonly revision?: string;
  readonly saving?: boolean;
  readonly text: string;
};

const BUTTON = cn(
  "h-8 rounded-[0.4375rem] px-3 text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)]",
  TOUCH_TARGET,
  FOCUS,
);

/** Why Edit text waits: the detail's read at this revision has not come. */
const TEXT_LOADING = "Loading the task's text…";

type EditorProps = {
  readonly editing: Editing;
  readonly goal: Goal;
  readonly onDone: () => void;
  readonly onEdit: (editing: Editing) => void;
  readonly onSave: () => void;
};

/** The editor's warning once the task moved past the revision it opened on, with Reload once the page holds the newer text. */
const StaleHint = ({
  editing,
  goal,
  onEdit,
  onEscape,
}: Pick<EditorProps, "editing" | "goal" | "onEdit"> & {
  readonly onEscape: (event: KeyboardEvent) => void;
}) => {
  if (editing.revision === goal.revision) return null;
  // Reload waits for the newer text, and for a Save that waits on the Node.
  const loaded = goal.textLoaded !== false && editing.saving !== true;
  return (
    <p className={cn(META, TONE_TEXT["needs-you"])} role="status">
      This task changed since you started editing, so Save would be refused.{" "}
      <button
        aria-disabled={loaded ? undefined : true}
        className={cn(
          "rounded-[0.3125rem] underline underline-offset-2",
          TOUCH_TARGET,
          FOCUS,
          !loaded && HELD,
        )}
        onClick={() => {
          if (loaded)
            onEdit({ revision: goal.revision, text: goalTextOf(goal) });
        }}
        onKeyDown={onEscape}
        title={loaded ? undefined : TEXT_LOADING}
        type="button"
      >
        Reload it
      </button>
    </p>
  );
};

/**
 * Save and Cancel, then a line that says what the keys do; while a Save
 * waits, the line says why the text holds still, and Cancel reads Close:
 * it leaves the editor and the save runs on.
 */
const EditorButtons = ({
  noteId,
  onDone,
  onEscape,
  saving,
}: Pick<EditorProps, "onDone"> & {
  readonly noteId: string;
  readonly onEscape: (event: KeyboardEvent) => void;
  readonly saving: boolean;
}) => (
  <div className="flex flex-wrap items-center gap-2">
    <button
      aria-disabled={saving ? true : undefined}
      className={cn(
        BUTTON,
        "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))]",
        saving && HELD,
      )}
      onKeyDown={onEscape}
      type="submit"
    >
      {saving ? "Saving…" : "Save"}
    </button>
    <button
      className={cn(BUTTON, "text-[oklch(var(--shell-text-secondary))]")}
      onClick={onDone}
      onKeyDown={onEscape}
      type="button"
    >
      {saving ? "Close" : "Cancel"}
    </button>
    <span
      className={cn(META, "text-[oklch(var(--shell-text-muted))]")}
      id={noteId}
      role="status"
    >
      {saving
        ? "Saving… editing unlocks when the Node answers. Close leaves the save running."
        : "Mod+Enter saves, Esc cancels"}
    </span>
  </div>
);

/**
 * `E`: the task's whole text, its first line the title. Save sends it at
 * the revision the editor opened on; when the task changed since, the
 * editor says so and Reload takes the newer text (the Node would refuse).
 * The text holds while a Save waits, so its answer never drops a key.
 */
const TextEditor = ({ editing, goal, onDone, onEdit, onSave }: EditorProps) => {
  const field = useRef<HTMLTextAreaElement>(null);
  const noteId = useId();
  const saving = editing.saving === true;
  useEffect(() => {
    field.current?.focus();
  }, []);
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") onDone();
  };
  return (
    <form
      aria-label="Edit the task"
      className="flex flex-col gap-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) onSave();
      }}
    >
      <textarea
        aria-describedby={saving ? noteId : undefined}
        aria-label="Task text"
        className={cn(
          BODY,
          "min-h-40 w-full resize-y rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] p-3",
          FOCUS,
        )}
        onChange={(event) => {
          if (!saving) onEdit({ ...editing, text: event.target.value });
        }}
        onKeyDown={(event) => {
          handleEscape(event);
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!saving) onSave();
          }
        }}
        readOnly={saving}
        ref={field}
        value={editing.text}
      />
      <StaleHint
        editing={editing}
        goal={goal}
        onEdit={(next) => {
          onEdit(next);
          field.current?.focus();
        }}
        onEscape={handleEscape}
      />
      <Refusal text={editing.problem} />
      <EditorButtons
        noteId={noteId}
        onDone={onDone}
        onEscape={handleEscape}
        saving={saving}
      />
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
    const key = goalPressOf(event, takesKeys(event.target));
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

/**
 * The task's description and its Edit button (`E`), disabled while the
 * text loads or where the host cannot send the edit (`heldBy` names the
 * line that says why).
 */
const Description = ({
  buttonRef,
  goal,
  heldBy,
  onEdit,
}: {
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly goal: Goal;
  readonly heldBy?: string;
  readonly onEdit: () => void;
}) => {
  const loaded = goal.textLoaded !== false;
  const held = heldBy !== undefined || !loaded;
  return (
    <div className="flex flex-col items-start gap-y-2">
      {loaded ? null : <p className={META}>{TEXT_LOADING}</p>}
      {goal.description === "" ? null : (
        <p className={cn(BODY, "whitespace-pre-wrap break-words")}>
          {goal.description}
        </p>
      )}
      <button
        aria-describedby={heldBy}
        aria-disabled={held ? true : undefined}
        className={cn(
          BUTTON,
          "-ml-3 inline-flex items-center gap-x-2 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))]",
          held && HELD,
        )}
        onClick={() => {
          if (!held) onEdit();
        }}
        ref={buttonRef}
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
};

/**
 * The open editor of the task on show (each task has its own detail), kept
 * while a Save waits. Each Save is one attempt of one open editor: its
 * answer closes that editor, or keeps the text with the reason, and an
 * answer to an attempt the editor no longer waits on (it closed, or opened
 * again since) leaves the open editor alone and hands a refusal to `onLate`.
 * Closing gives the focus back to Edit text, so the drawer's keys still
 * reach the task.
 */
const useEditor = (
  goal: Goal | undefined,
  save: (editing: Editing, onOutcome: (outcome: GoalOutcome) => void) => void,
  onLate: (text: string) => void,
) => {
  const [editing, setEditing] = useState<Editing>();
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const attempts = useRef(0);
  const awaited = useRef<number>(undefined);
  useEffect(() => {
    if (editing === undefined && wasEditing.current)
      editButton.current?.focus();
    wasEditing.current = editing !== undefined;
  }, [editing]);
  return {
    close: () => {
      awaited.current = undefined;
      setEditing(undefined);
    },
    editButton,
    editing,
    open: () => {
      if (goal !== undefined)
        setEditing(
          (current) =>
            current ?? { revision: goal.revision, text: goalTextOf(goal) },
        );
    },
    save: (sent: Editing) => {
      attempts.current += 1;
      const attempt = attempts.current;
      awaited.current = attempt;
      setEditing({ ...sent, problem: undefined, saving: true });
      save(sent, (outcome) => {
        if (awaited.current !== attempt) {
          if (outcome.status === "failed") onLate(outcome.text);
          return;
        }
        awaited.current = undefined;
        setEditing(
          outcome.status === "failed"
            ? { ...sent, problem: outcome.text, saving: false }
            : undefined,
        );
      });
    },
    update: setEditing,
  };
};

/** The task's text: its description, or the editor while one is open. */
const GoalText = ({
  editor: { close, editButton, editing, open, save, update },
  goal,
  heldBy,
}: {
  readonly editor: ReturnType<typeof useEditor>;
  readonly goal: Goal;
  readonly heldBy?: string;
}) =>
  editing === undefined ? (
    <Description
      buttonRef={editButton}
      goal={goal}
      heldBy={heldBy}
      onEdit={open}
    />
  ) : (
    <TextEditor
      editing={editing}
      goal={goal}
      onDone={close}
      onEdit={update}
      onSave={() => {
        save(editing);
      }}
    />
  );

/**
 * The detail's changes to one task: each goes to the board, and a refusal
 * shows over the text; where the host cannot send `board.task.update`, an
 * update or Accept stops here with the reason.
 */
const useDetailChanges = (workspaceId: string) => {
  const { canUpdate = true, change, state } = useGoalBoard(workspaceId);
  const roster = rosterOf(workspaceId, state.agents);
  const [problem, setProblem] = useState<string>();
  const report = (outcome: GoalOutcome) => {
    setProblem(outcome.status === "failed" ? outcome.text : undefined);
  };
  return {
    canUpdate,
    problem,
    refuse: setProblem,
    roster,
    run: (next: GoalChange, onOutcome = report) => {
      if (!canUpdate && (next.kind === "update" || next.kind === "accept"))
        onOutcome({ status: "failed", text: NOT_OFFERED_HERE });
      else change(next, onOutcome);
    },
    state,
  };
};

/** The detail's task, its changes, its editor and its keys over `root`. */
const useGoalDetail = (workspaceId: string, goalId: string) => {
  const changes = useDetailChanges(workspaceId);
  const { canUpdate, refuse, roster, run, state } = changes;
  const goal = state.goals.find(({ id }) => id === goalId);
  const actor = roster.viewerId;
  const editor = useEditor(
    goal,
    ({ revision, text }, onOutcome) => {
      run(
        {
          actor,
          goalId,
          kind: "update",
          text,
          ...(revision === undefined ? {} : { revision }),
        },
        onOutcome,
      );
    },
    (text) => {
      refuse(`Your earlier save was refused: ${text}`);
    },
  );
  const root = useRef<HTMLElement>(null);
  const handlePriority = (priority: GoalPriority) => {
    run({ actor, goalId, kind: "update", priority });
  };
  useDetailKeys(root, goal, {
    onAction: (kind) => {
      run({ actor, goalId, kind });
    },
    onEdit: () => {
      // While the text loads, the detail already says so: E waits.
      if (!canUpdate) refuse(NOT_OFFERED_HERE);
      else if (goal?.textLoaded !== false) editor.open();
    },
    onPriority: handlePriority,
  });
  return { ...changes, actor, editor, goal, handlePriority, root };
};

/** A goal's full detail: what it asks for, its assignee, its needs, its Sessions and its history. The page and the drawer both render it. */
export const GoalDetail = ({ goalId, workspaceId }: GoalDetailProps) => {
  const links = previewGoalLinksOf(workspaceId);
  const {
    actor,
    canUpdate,
    editor,
    goal,
    handlePriority,
    problem,
    root,
    roster,
    run,
    state,
  } = useGoalDetail(workspaceId, goalId);
  const heldHint = useId();
  if (goal === undefined)
    return <p className={cn(META, "p-6")}>This task no longer exists.</p>;
  const handleAction = (id: string, kind: GoalActionKind) => {
    run({ actor, goalId: id, kind });
  };
  const heldBy = canUpdate ? undefined : heldHint;
  return (
    <article
      aria-labelledby={`goal-${goal.id}-title`}
      className="flex flex-col gap-y-6"
      ref={root}
    >
      <DetailHeader
        canUpdate={canUpdate}
        goal={goal}
        now={state.now}
        onAction={handleAction}
        sessions={state.sessions}
      />
      {canUpdate ? null : (
        <p className={META} id={heldHint}>
          {NOT_OFFERED_HERE}
        </p>
      )}
      <Refusal text={problem} />
      <GoalText editor={editor} goal={goal} heldBy={heldBy} />
      <Facts
        goal={goal}
        heldBy={heldBy}
        links={links}
        onAssign={(assigneeId) => {
          run({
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

/**
 * The goal in the frame's drawer (the intercepted `goals/[goalId]` route):
 * the detail with the drawer's padding and scroll. Each task gets its own
 * detail (`key`), so a draft or refusal left on one never shows on another.
 */
export const GoalDetailPanel = (props: GoalDetailProps) => (
  <div className="h-full overflow-y-auto p-6">
    <GoalDetail key={props.goalId} {...props} />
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
          "flex w-fit items-center gap-x-1.5 rounded-[0.3125rem] hover:text-[oklch(var(--shell-text-primary))]",
          TOUCH_TARGET,
          FOCUS,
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
      <GoalDetail key={props.goalId} {...props} />
    </div>
  );
};
