"use client";

import { type RefObject, useEffect, useRef, useState } from "react";

import { cn } from "@vllnt/ui";

import { FOCUS, TOUCH_TARGET } from "../../../rows";
import { ShellLink as Link } from "../../navigation";
import { TONE_TEXT } from "../../settings";
import type { GoalLinks } from "../items";
import type { GoalKeyAct } from "../items";
import { type GoalItemContext, META, NOT_OFFERED_HERE } from "../items";
import {
  addGoalTo,
  type Filed,
  type FiledTasks,
  filedWith,
  type GoalDraft,
  type GoalOutcome,
  retriedWith,
  settledWith,
  useGoalItems,
} from "../items";
import type { GoalChange } from "../model";
import { acceptOf, declineOf } from "../model";
import { movedFocusOf } from "../model";
import { type Goal, type GoalFilter, WORKSPACE_SCOPE } from "../model";

/** `Y` or `X` on a task as a change, when its state allows one. */
const taskActionOf = (
  act: "accept" | "decline",
  goal: Goal,
  actor: string,
): GoalChange | undefined => {
  const kind = act === "accept" ? acceptOf(goal) : declineOf(goal);
  return kind === undefined ? undefined : { actor, goalId: goal.id, kind };
};

/**
 * The page's changes: each goes to the board as the viewer, and a refusal
 * shows under the create line until the next change; where the host cannot
 * send `board.task.update`, a priority or Accept stops here with the reason.
 */
export const useTaskChanges = (workspaceId: string) => {
  const items = useGoalItems(workspaceId);
  const { change, roster, state } = items;
  const [problem, setProblem] = useState<string>();
  const report = (outcome: GoalOutcome) => {
    setProblem(outcome.status === "failed" ? outcome.text : undefined);
  };
  const actor = roster.viewerId;
  const run = (next: GoalChange) => {
    if (
      !items.context.canUpdate &&
      (next.kind === "update" || next.kind === "accept")
    )
      setProblem(NOT_OFFERED_HERE);
    else change(next, report);
  };
  const context: GoalItemContext = {
    ...items.context,
    onAction: (goalId, kind) => {
      run({ actor, goalId, kind });
    },
  };
  const onTask = (goalId: string, act: GoalKeyAct) => {
    const goal = state.goals.find(({ id }) => id === goalId);
    if (goal === undefined) return;
    const next: GoalChange | undefined =
      typeof act === "object"
        ? { actor, goalId, kind: "update", priority: act.priority }
        : taskActionOf(act, goal, actor);
    if (next !== undefined) run(next);
  };
  return { change, context, onTask, problem, report, roster, state };
};

/**
 * Each filed task whose assignment failed, and its Retry: the same
 * assignment under its command id and inputs while the Node has not
 * answered it, else the assignment again at the task's current revision.
 * An answer settles its task's entry while its Retry still owns it.
 */
const useFiled = (
  change: (
    next: GoalChange,
    onOutcome?: (outcome: GoalOutcome) => void,
  ) => void,
  actor: string,
) => {
  const [filed, setFiled] = useState<FiledTasks>({});
  const attempts = useRef(0);
  const retry = (goalId: string) => {
    const entry = filed[goalId];
    if (entry === undefined || entry.attempt !== undefined) return;
    attempts.current += 1;
    const owner = { attempt: attempts.current, goalId };
    setFiled((tasks) => retriedWith(tasks, owner));
    const settle = (outcome: GoalOutcome) => {
      setFiled((tasks) => settledWith(tasks, owner, outcome));
    };
    if (entry.again === undefined)
      change(
        {
          actor,
          filed: true,
          goalId,
          kind: "assign",
          ...(entry.assigneeId === undefined
            ? {}
            : { assigneeId: entry.assigneeId }),
        },
        settle,
      );
    else entry.again(settle);
  };
  return {
    filed,
    retry,
    setFiled: (next: Filed) => {
      setFiled((tasks) => filedWith(tasks, next));
    },
  };
};

/**
 * Says the Node filed a new task but its assignment failed: the task's
 * link, whose detail changes the assignee, the reason, and Retry, which
 * waits while a Retry of it does.
 */
export const FiledNotice = ({
  filed,
  links,
  onRetry,
}: {
  readonly filed: Filed;
  readonly links: GoalLinks;
  readonly onRetry: (goalId: string) => void;
}) => (
  <div
    className={cn(
      META,
      TONE_TEXT.broken,
      "flex flex-wrap items-center gap-x-2",
    )}
    role="alert"
  >
    <span>
      Filed{" "}
      <Link
        className={cn("underline underline-offset-2", FOCUS)}
        href={links.goal(filed.goalId)}
        scroll={false}
      >
        {filed.title}
      </Link>
      , but its assignment failed: {filed.text}
    </span>
    <button
      className={cn(
        "rounded-[0.3125rem] underline underline-offset-2",
        TOUCH_TARGET,
        FOCUS,
      )}
      disabled={filed.attempt !== undefined}
      onClick={() => {
        onRetry(filed.goalId);
      }}
      type="button"
    >
      {filed.attempt === undefined
        ? "Retry the assignment"
        : "Retrying the assignment…"}
    </button>
  </div>
);

/**
 * J and K over the view's order: the task moved to stays in the DOM
 * (`selected`, which each lane keeps) and takes the focus once it renders,
 * wherever the lanes have scrolled.
 */
export const useTaskWalk = (
  listRef: RefObject<HTMLElement | null>,
  order: readonly string[],
) => {
  const [walk, setWalk] = useState<{
    readonly id: string;
    readonly step: number;
  }>();
  useEffect(() => {
    if (walk === undefined) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-goal-id="${CSS.escape(walk.id)}"]`)
      ?.focus();
  }, [listRef, walk]);
  return {
    onMove: (key: "next" | "previous", focused?: string) => {
      const id = movedFocusOf(order, focused, key);
      if (id !== undefined)
        setWalk((last) => ({ id, step: (last?.step ?? 0) + 1 }));
    },
    selected: walk?.id,
  };
};

/**
 * The create line's adds, to the scope and assignee the filters name. A
 * task the Node filed whose assignment failed shows with its Retry
 * (`useFiled`); `report` hears every outcome.
 */
export const useTaskAdd = (
  {
    change,
    report,
    roster,
    state,
  }: Pick<
    ReturnType<typeof useTaskChanges>,
    "change" | "report" | "roster" | "state"
  >,
  filter: GoalFilter,
) => {
  const { filed, retry, setFiled } = useFiled(change, roster.viewerId);
  const { assigneeId, project } = filter;
  const add = addGoalTo(
    { change, state },
    {
      actorId: roster.viewerId,
      assigneeId,
      projectId: project === WORKSPACE_SCOPE ? undefined : project,
    },
  );
  const handleAdd = (
    draft: GoalDraft,
    onOutcome: (outcome: GoalOutcome) => void,
  ) => {
    add(draft, (outcome) => {
      report(outcome);
      if (outcome.status === "filed")
        setFiled({
          ...outcome,
          ...(assigneeId === undefined ? {} : { assigneeId }),
          title: draft.text,
        });
      onOutcome(outcome);
    });
  };
  return { filed, handleAdd, handleRetry: retry };
};
