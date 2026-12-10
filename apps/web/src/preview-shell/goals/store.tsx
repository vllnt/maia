"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useReducer,
} from "react";

import { rosterOf } from "../people";

import {
  changeBoard,
  type GoalBoardState,
  type GoalChange,
  newGoalOf,
} from "./changes";
import type { GoalItemContext } from "./items";
import type { GoalPriority } from "./model";

import { DEFAULT_WORKSPACE_ID } from "..";

type GoalBoard = {
  readonly change: (change: GoalChange) => void;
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
  const [state, change] = useReducer(
    changeBoard,
    initial,
    (given) => given ?? EMPTY_GOALS,
  );
  const board = useMemo(() => ({ change, state }), [state]);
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
  /** Runs a change on the Node, which takes it or refuses it with its reason: never a change kept in the browser alone. */
  readonly change: (workspaceId: string, change: GoalChange) => void;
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
  change: () => {
    // No source holds these goals, so the change has nowhere to go.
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
    change: (next) => {
      source.change(workspaceId, next);
    },
    state: source.boardOf(workspaceId, local.state),
  };
};

/** The board plus what every goal item reads, with actions taken as the Workspace's viewer. */
export const useGoalItems = (workspaceId: string) => {
  const { change, state } = useGoalBoard(workspaceId);
  const roster = rosterOf(workspaceId, state.agents);
  const context: GoalItemContext = {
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

/** What the create line gives: the text, its priority, and whether it goes to Triage. */
export type GoalDraft = {
  readonly priority: GoalPriority;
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
  (draft: GoalDraft) => {
    const goal = newGoalOf({
      ...where,
      ...draft,
      id: `${where.projectId ?? "goal"}-${String(state.goals.length + 1)}`,
      now: state.now,
    });
    if (goal !== undefined) change({ goal, kind: "add" });
  };
