"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useReducer,
} from "react";

import { DEFAULT_WORKSPACE_ID } from "../..";
import type { WriteOutcome } from "../../frame";
import { rosterOf } from "../../people";
import type { GoalPriority } from "../model";
import {
  changeBoard,
  type GoalBoardState,
  type GoalChange,
  newGoalOf,
} from "../model";

import type { GoalItemContext } from "./items";

/**
 * How the board took a change: done, refused in words, or `filed`, a new
 * task the Node filed whose assignment failed. `again`, when present, sends
 * that assignment once more under its first command id, since the Node
 * never answered it; absent, a retry assigns the task again at its current
 * revision.
 */
export type GoalOutcome =
  | WriteOutcome
  | {
      readonly again?: (onOutcome: (outcome: GoalOutcome) => void) => void;
      readonly goalId: string;
      readonly status: "filed";
      readonly text: string;
    };

/**
 * A new task the Node filed whose assignment failed: its title, the
 * assignee the page asked for, the same assignment again when the Node
 * never answered it (`again`) and the Retry that owns the entry while it
 * waits (`attempt`).
 */
export type Filed = Extract<GoalOutcome, { readonly status: "filed" }> & {
  readonly assigneeId?: string;
  readonly attempt?: number;
  readonly title: string;
};

/** Each filed task waiting on its assignment, by task id. */
export type FiledTasks = Readonly<Record<string, Filed>>;

/** One Retry of a filed task's assignment. */
type FiledRetry = { readonly attempt: number; readonly goalId: string };

/** The tasks with `filed` added, or in place of its earlier entry. */
export const filedWith = (tasks: FiledTasks, filed: Filed): FiledTasks => ({
  ...tasks,
  [filed.goalId]: filed,
});

/**
 * The tasks with a Retry of `goalId` started under `attempt`, or the same
 * tasks when the task has no entry or a Retry of it still waits.
 */
export const retriedWith = (
  tasks: FiledTasks,
  { attempt, goalId }: FiledRetry,
): FiledTasks => {
  const filed = tasks[goalId];
  if (filed === undefined || filed.attempt !== undefined) return tasks;
  return { ...tasks, [goalId]: { ...filed, attempt } };
};

/**
 * The tasks once the Node answers a Retry, which settles its task's entry
 * while it still owns it. Done drops the entry; a refusal keeps it with
 * its reason; an unanswered assignment keeps that same command to send
 * again.
 */
export const settledWith = (
  tasks: FiledTasks,
  { attempt, goalId }: FiledRetry,
  outcome: GoalOutcome,
): FiledTasks => {
  const filed = tasks[goalId];
  if (filed?.attempt !== attempt) return tasks;
  if (outcome.status === "done")
    return Object.fromEntries(
      Object.entries(tasks).filter(([id]) => id !== goalId),
    );
  const { assigneeId, title } = filed;
  const kept = {
    ...(assigneeId === undefined ? {} : { assigneeId }),
    goalId,
    status: "filed" as const,
    title,
  };
  return {
    ...tasks,
    [goalId]:
      outcome.status === "failed"
        ? { ...kept, text: outcome.text }
        : { ...kept, ...outcome },
  };
};

/** Runs a change; `onOutcome` hears how the board took it (`GoalOutcome`). */
type ChangeGoals = (
  change: GoalChange,
  onOutcome?: (outcome: GoalOutcome) => void,
) => void;

type GoalBoard = {
  /** Whether this host may update a task's text, priority or triage (`board.task.update`); absent is yes. */
  readonly canUpdate?: boolean;
  readonly change: ChangeGoals;
  readonly state: GoalBoardState;
};

/** No goals, at the epoch: the board before the Node answers. */
export const EMPTY_GOALS: GoalBoardState = {
  goals: [],
  now: new Date(0).toISOString(),
  sessions: {},
};

const GoalBoardContext = createContext<GoalBoard | undefined>(undefined);

/**
 * Holds the preview's goal board for every page under it, so a goal started
 * on the list reads as started in its drawer and on the Project's Home. Mount
 * it once in the Workspace layout.
 */
export const GoalBoardProvider = ({
  children,
  initial,
}: {
  readonly children: ReactNode;
  /** The board to start from; an empty one when absent. */
  readonly initial?: GoalBoardState;
}) => {
  const [state, dispatch] = useReducer(
    changeBoard,
    initial,
    (given) => given ?? EMPTY_GOALS,
  );
  const board = useMemo<GoalBoard>(
    () => ({
      change: (next, onOutcome) => {
        dispatch(next);
        onOutcome?.({ status: "done" });
      },
      state,
    }),
    [state],
  );
  return (
    <GoalBoardContext.Provider value={board}>
      {children}
    </GoalBoardContext.Provider>
  );
};

/**
 * Where a Workspace's goals come from besides the sample: the adapter
 * (`src/shell-data`) gives one to a page a Node signed in. The goal views
 * stay presentational: they never learn how the adapter reads the board.
 */
export type GoalSource = {
  /** A Workspace's goals: the local board `local`, with the Node's goals in it where the Node has them. */
  readonly boardOf: (
    workspaceId: string,
    local: GoalBoardState,
  ) => GoalBoardState;
  /** Whether the host offers `board.task.update`: a shell's bridge may not (`useHost().shell`); absent is yes. */
  readonly canUpdate?: boolean;
  /** Runs a change on the Node, which takes it or refuses it with its reason: never a change kept in the browser alone. `onOutcome` hears which. */
  readonly change: (
    workspaceId: string,
    change: GoalChange,
    onOutcome?: (outcome: GoalOutcome) => void,
  ) => void;
  /** A Workspace's Projects for the scope filter: the Node's where it has them, else `given`. */
  readonly projectsOf: (
    workspaceId: string,
    given: readonly GoalProject[],
  ) => readonly GoalProject[];
};

/** A Project as the scope filter names it. */
export type GoalProject = { readonly id: string; readonly name: string };

const GoalSourceContext = createContext<GoalSource | undefined>(undefined);

/** Gives the goal views a data source; without `source` the sample serves every goal. */
export const GoalSourceProvider = ({
  children,
  source,
}: {
  readonly children: ReactNode;
  readonly source?: GoalSource;
}) => (
  <GoalSourceContext.Provider value={source}>
    {children}
  </GoalSourceContext.Provider>
);

/** The Projects a Workspace's goals filter by: the Node's when the source has them, else `given`. */
export const useGoalProjects = (
  workspaceId: string,
  given: readonly GoalProject[],
) => useContext(GoalSourceContext)?.projectsOf(workspaceId, given) ?? given;

/**
 * The local board with the Node's goals in it: the sample's organisation
 * goals (no protocol home yet) stay, every Project goal is the Node's.
 */
export const mergeGoalBoards = (
  local: GoalBoardState,
  live: GoalBoardState,
): GoalBoardState => ({
  ...(live.agents === undefined ? {} : { agents: live.agents }),
  goals: [
    ...local.goals.filter(({ projectId }) => projectId === undefined),
    ...live.goals,
  ],
  now: live.now,
  sessions: { ...local.sessions, ...live.sessions },
});

/** A board that takes no change: the goals before a source answers, which a change never writes to. */
const READ_ONLY: GoalBoard = {
  change: (_change, onOutcome) => {
    onOutcome?.({ status: "failed", text: "No board holds these tasks yet." });
  },
  state: EMPTY_GOALS,
};

/**
 * The goal board of the nearest provider (`GoalBoardProvider`, a fixture's
 * board). With a source, `workspaceId`'s goals come from it and every change
 * goes to it alone: the Node takes it or refuses it, and the browser never
 * keeps a goal of its own. With neither, the board is empty and takes no change.
 */
export const useGoalBoard = (
  workspaceId: string = DEFAULT_WORKSPACE_ID,
): GoalBoard => {
  const local = useContext(GoalBoardContext) ?? READ_ONLY;
  const source = useContext(GoalSourceContext);
  if (source === undefined) return local;
  return {
    canUpdate: source.canUpdate,
    change: (next, onOutcome) => {
      source.change(workspaceId, next, onOutcome);
    },
    state: source.boardOf(workspaceId, local.state),
  };
};

/** The board plus what every goal item reads, with actions taken as the Workspace's viewer. */
export const useGoalItems = (workspaceId: string) => {
  const { canUpdate = true, change, state } = useGoalBoard(workspaceId);
  const roster = rosterOf(workspaceId, state.agents);
  const context: GoalItemContext = {
    canUpdate,
    goals: state.goals,
    now: state.now,
    onAction: (goalId, kind) => {
      change({ actor: roster.viewerId, goalId, kind });
    },
    principals: roster.principals,
    sessions: state.sessions,
  };
  return { change, context, roster, state };
};

/**
 * What the create line gives: the text, its priority, whether it goes to
 * Triage, and the draft's own submission, the same object on each retry
 * of it (`GoalChange` "add").
 */
export type GoalDraft = {
  readonly priority: GoalPriority;
  readonly submission: object;
  readonly text: string;
  readonly triage: boolean;
};

/** Adds a task from the create line, to a Project or the organisation, with its next free id. */
export const addGoalTo =
  (
    { change, state }: GoalBoard,
    where: {
      readonly actorId: string;
      readonly assigneeId?: string;
      readonly projectId?: string;
    },
  ) =>
  (
    { submission, ...draft }: GoalDraft,
    onOutcome?: (outcome: GoalOutcome) => void,
  ) => {
    const goal = newGoalOf({
      ...where,
      ...draft,
      id: `${where.projectId ?? "goal"}-${String(state.goals.length + 1)}`,
      now: state.now,
    });
    if (goal === undefined) {
      onOutcome?.({ status: "failed", text: "Write what the task is first." });
      return;
    }
    change({ goal, kind: "add", submission }, onOutcome);
  };
