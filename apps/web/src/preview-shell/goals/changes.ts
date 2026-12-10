/**
 * What a goal action changes in the preview's local board, as pure
 * functions. A Node does the same through `board.task.*`; Start is one
 * prototype step here (create a Session for the assignee, then claim).
 */

import { actionsOf } from "./board";
import type { Goal, GoalActionKind, GoalRole, GoalState } from "./model";

import type { ExecutorKind, SessionStatus } from "..";

/** A Session as a goal shows it: enough for its status line and its link. */
export type GoalSession = {
  readonly executor: ExecutorKind;
  readonly id: string;
  /** Absent: an Agent's own Session outside any Project. */
  readonly projectId?: string;
  readonly status: SessionStatus;
  readonly statusLine: string;
  readonly title: string;
};

export type GoalBoardState = {
  readonly goals: readonly Goal[];
  /** ISO time the preview reads as now. */
  readonly now: string;
  readonly sessions: Readonly<Record<string, GoalSession>>;
};

export type GoalChange =
  | {
      /** The principal id of who acts. */
      readonly actor: string;
      readonly goalId: string;
      readonly kind: GoalActionKind;
    }
  | {
      readonly actor: string;
      readonly goalId: string;
      readonly ids: readonly string[];
      readonly kind: "set-people";
      readonly role: GoalRole;
    }
  | { readonly goal: Goal; readonly kind: "add" };

type Stamp = {
  readonly actor: string;
  readonly now: string;
  readonly text: string;
};

/** The goal with one more activity line, changed now. */
const stamp = (goal: Goal, { actor, now, text }: Stamp): Goal => ({
  ...goal,
  activity: [
    ...goal.activity,
    {
      actorId: actor,
      at: now,
      id: `${goal.id}-a${String(goal.activity.length + 1)}`,
      text,
    },
  ],
  updatedAt: now,
});

/** A goal turns ready when every goal it needs completed; otherwise it waits. */
const openStateOf = (goal: Goal, goals: readonly Goal[]): GoalState =>
  goal.needs.every(
    (id) => goals.find((other) => other.id === id)?.state === "completed",
  )
    ? "ready"
    : "waiting";

/** After a goal completes, each goal waiting on it turns ready once every goal it needs completed. */
const releaseDependents = (goals: readonly Goal[]): readonly Goal[] =>
  goals.map((goal) =>
    goal.state === "waiting" && openStateOf(goal, goals) === "ready"
      ? { ...goal, state: "ready" }
      : goal,
  );

/** The id of the Session Start creates for a goal. */
export const startedSessionIdOf = (goal: Goal) =>
  `${goal.id}-s${String(goal.sessionIds.length + 1)}`;

/** The Session Start creates: a running Session on the goal's title. */
const startedSessionOf = (goal: Goal): GoalSession => ({
  executor: "alpha",
  id: startedSessionIdOf(goal),
  projectId: goal.projectId,
  status: "running",
  statusLine: "Starting on the task",
  title: goal.title,
});

const start = (
  state: GoalBoardState,
  goal: Goal,
  actor: string,
): GoalBoardState => {
  const session = startedSessionOf(goal);
  const sessionId = session.id;
  const started: Goal = {
    ...stamp(goal, {
      actor,
      now: state.now,
      text: "Started a Session and claimed the task",
    }),
    progress: 0,
    sessionId,
    sessionIds: [...goal.sessionIds, sessionId],
    state: "claimed",
  };
  return {
    ...state,
    goals: state.goals.map((other) => (other.id === goal.id ? started : other)),
    sessions: { ...state.sessions, [sessionId]: session },
  };
};

type Settle = {
  readonly actor: string;
  readonly goals: readonly Goal[];
  readonly kind: Exclude<GoalActionKind, "start">;
  readonly now: string;
};

const settle = (goal: Goal, { actor, goals, kind, now }: Settle): Goal => {
  switch (kind) {
    case "cancel":
      return {
        ...stamp(goal, { actor, now, text: "Cancelled the task" }),
        sessionId: undefined,
        state: "cancelled",
      };
    case "complete":
      return {
        ...stamp(goal, { actor, now, text: "Completed the task" }),
        progress: 100,
        sessionId: undefined,
        state: "completed",
      };
    case "reopen":
      return {
        ...stamp(goal, { actor, now, text: "Reopened the task" }),
        reason: undefined,
        result: undefined,
        state: openStateOf(goal, goals),
      };
  }
};

const ROLE_TEXT: Readonly<Record<GoalRole, string>> = {
  assignee: "Changed the assignee",
  reviewers: "Changed the reviewers",
  watchers: "Changed the watchers",
};

/** The goal with one role's principals replaced: one assignee at most, reviewers and watchers as given. */
const withPeople = (
  goal: Goal,
  change: Extract<GoalChange, { readonly kind: "set-people" }>,
  now: string,
): Goal => {
  const stamped = stamp(goal, {
    actor: change.actor,
    now,
    text: ROLE_TEXT[change.role],
  });
  switch (change.role) {
    case "assignee":
      return { ...stamped, assigneeId: change.ids.at(-1) };
    case "reviewers":
      return { ...stamped, reviewerIds: change.ids };
    case "watchers":
      return { ...stamped, watcherIds: change.ids };
  }
};

const peopleChanged = (
  state: GoalBoardState,
  change: Extract<GoalChange, { readonly kind: "set-people" }>,
): GoalBoardState => ({
  ...state,
  goals: state.goals.map((goal) =>
    goal.id === change.goalId ? withPeople(goal, change, state.now) : goal,
  ),
});

/** Applies a change; an action the goal does not allow leaves the board unchanged. */
export const changeBoard = (
  state: GoalBoardState,
  change: GoalChange,
): GoalBoardState => {
  if (change.kind === "add")
    return { ...state, goals: [...state.goals, change.goal] };
  if (change.kind === "set-people") return peopleChanged(state, change);
  const goal = state.goals.find(({ id }) => id === change.goalId);
  if (goal === undefined || !actionsOf(goal).includes(change.kind))
    return state;
  if (change.kind === "start") return start(state, goal, change.actor);
  const settled = settle(goal, {
    actor: change.actor,
    goals: state.goals,
    kind: change.kind,
    now: state.now,
  });
  const goals = state.goals.map((other) =>
    other.id === goal.id ? settled : other,
  );
  return {
    ...state,
    goals: change.kind === "complete" ? releaseDependents(goals) : goals,
  };
};

/** The protocol's title bound: the first line, at most 120 characters. */
export const MAX_GOAL_TITLE_LENGTH = 120;

/** The first line as the title (cut to the protocol bound), the rest as the description. */
export const splitGoalText = (text: string) => {
  const [first = "", ...rest] = text.trim().split("\n");
  return {
    description: rest.join("\n").trim(),
    title: first.trim().slice(0, MAX_GOAL_TITLE_LENGTH),
  };
};

type NewGoal = {
  /** Who adds it: the first activity line's actor. */
  readonly actorId: string;
  readonly assigneeId?: string;
  readonly id: string;
  readonly now: string;
  readonly projectId?: string;
  readonly text: string;
};

/** The board path of a Project's goals, or the organisation's. */
export const goalPathOf = (projectId?: string) =>
  projectId === undefined ? "goals" : `projects/${projectId}/goals`;

/**
 * A goal from the quick-add line: its first line is the title (cut to the
 * protocol bound), the rest its description. Undefined for blank text.
 */
export const newGoalOf = (input: NewGoal): Goal | undefined => {
  const { description, title } = splitGoalText(input.text);
  if (title === "") return undefined;
  const { actorId, assigneeId, id, now, projectId } = input;
  return {
    activity: [{ actorId, at: now, id: `${id}-a1`, text: "Created the task" }],
    assigneeId,
    createdAt: now,
    description,
    id,
    labels: [],
    needs: [],
    path: goalPathOf(projectId),
    priority: "normal",
    projectId,
    reviewerIds: [],
    sessionIds: [],
    state: "ready",
    title,
    updatedAt: now,
    watcherIds: [],
  };
};
