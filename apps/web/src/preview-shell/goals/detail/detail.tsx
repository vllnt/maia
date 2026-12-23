"use client";

import { type RefObject, useId, useRef, useState } from "react";

import { cn } from "@vllnt/ui";
import { ArrowLeft } from "lucide-react";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { ShellLink as Link } from "../../navigation";
import { rosterOf } from "../../people";
import {
  GoalActions,
  goalLineOf,
  GoalMark,
  META,
  NOT_OFFERED_HERE,
} from "../items";
import { previewGoalLinksOf } from "../items";
import { type GoalOutcome, useGoalBoard } from "../items";
import { focusFirstAction, goalPressOf, Refusal, useGoalKeys } from "../items";
import type { Goal, GoalActionKind, GoalPriority } from "../model";
import type { GoalChange, GoalSession } from "../model";
import {
  acceptOf,
  ageOf,
  columnLabelOf,
  columnOf,
  declineOf,
  runningOf,
} from "../model";
import { type GoalKey, takesKeys } from "../model";

import { Activity, Dependencies, Facts, SessionList } from "./facts";
import { GoalText, useEditor } from "./goal-text";

export type GoalDetailProps = {
  readonly goalId: string;
  /** The Workspace whose `/preview` routes the detail links to, and whose People, Agents and Teams it names. */
  readonly workspaceId: string;
};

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
