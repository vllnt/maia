/**
 * What a task change does to the preview's local board, as pure functions.
 * A Node does the same through `board.task.*`; Start is one prototype step
 * here (create a Session for the assignee, then claim).
 */

import type { AgentRow, ExecutorKind, SessionStatus } from "../..";

import { actionsOf } from "./board";
import type { Goal, GoalActionKind, GoalPriority, GoalState } from "./model";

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
  /** The Workspace's Agents, who can hold a task; the sample has none. */
  readonly agents?: readonly AgentRow[];
  readonly goals: readonly Goal[];
  /** ISO time the preview reads as now. */
  readonly now: string;
  readonly sessions: Readonly<Record<string, GoalSession>>;
};

/** A person's change to a task's text or priority, at the revision they read (`board.task.update`). */
export type GoalUpdate = {
  readonly actor: string;
  readonly goalId: string;
  readonly kind: "update";
  readonly priority?: GoalPriority;
  /** The revision the editor opened on; a newer one on the Node refuses the change. */
  readonly revision?: string;
  readonly text?: string;
};

export type GoalChange =
  | GoalUpdate
  | {
      /** The principal id of who acts. */
      readonly actor: string;
      readonly goalId: string;
      readonly kind: GoalActionKind;
    }
  | {
      readonly actor: string;
      /** An Agent or a person; absent returns the task to the pool. */
      readonly assigneeId?: string;
      /**
       * The create line's Retry of a task it filed: a failure names the
       * task, and one the Node never answered carries the same assignment
       * again, under its command id and inputs.
       */
      readonly filed?: true;
      readonly goalId: string;
      readonly kind: "assign";
    }
  | {
      readonly goal: Goal;
      readonly kind: "add";
      /**
       * The create line's draft: the same object on each retry of it, a new
       * one for each new draft, so the create keeps one command id per
       * draft; absent, the create mints one.
       */
      readonly submission?: object;
    };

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
    case "accept":
      return {
        ...stamp(goal, { actor, now, text: "Accepted the task" }),
        state: openStateOf(goal, goals),
      };
    case "cancel":
      return {
        ...stamp(goal, { actor, now, text: "Cancelled the task" }),
        sessionId: undefined,
        state: "cancelled",
      };
    case "complete":
      return {
        ...stamp(goal, { actor, now, text: "Completed the task" }),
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

/** The goal after a person's update: its new text, priority or both. */
const updated = (goal: Goal, change: GoalUpdate, now: string): Goal => {
  const text = change.text === undefined ? {} : splitGoalText(change.text);
  return {
    ...stamp(goal, { actor: change.actor, now, text: "Updated the task" }),
    ...text,
    ...(change.priority === undefined ? {} : { priority: change.priority }),
  };
};

const changeOne = (
  state: GoalBoardState,
  goalId: string,
  change: (goal: Goal) => Goal,
): GoalBoardState => ({
  ...state,
  goals: state.goals.map((goal) => (goal.id === goalId ? change(goal) : goal)),
});

/** The goal handed to a new keeper, or to none. */
const assigned = (
  goal: Goal,
  change: Extract<GoalChange, { kind: "assign" }>,
  now: string,
): Goal => ({
  ...stamp(goal, { actor: change.actor, now, text: "Changed the assignee" }),
  assigneeId: change.assigneeId,
});

/** Applies a change; an action the goal does not allow leaves the board unchanged. */
export const changeBoard = (
  state: GoalBoardState,
  change: GoalChange,
): GoalBoardState => {
  if (change.kind === "add")
    return { ...state, goals: [...state.goals, change.goal] };
  if (change.kind === "assign" || change.kind === "update")
    return changeOne(state, change.goalId, (goal) =>
      change.kind === "assign"
        ? assigned(goal, change, state.now)
        : updated(goal, change, state.now),
    );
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

/** The first line as the title (cut to the protocol bound), the rest as the description, and the whole text. */
export const splitGoalText = (text: string) => {
  const whole = text.trim();
  const [first = "", ...rest] = whole.split("\n");
  return {
    description: rest.join("\n").trim(),
    text: whole,
    title: first.trim().slice(0, MAX_GOAL_TITLE_LENGTH),
  };
};

/** The full text of a task as the Node takes it: the text read whole, else its title, then its description. */
export const goalTextOf = (goal: {
  readonly description: string;
  readonly text?: string;
  readonly title: string;
}) =>
  goal.text ??
  (goal.description === ""
    ? goal.title
    : `${goal.title}\n\n${goal.description}`);

type NewGoal = {
  /** Who adds it: the first activity line's actor. */
  readonly actorId: string;
  readonly assigneeId?: string;
  readonly id: string;
  readonly now: string;
  readonly priority?: GoalPriority;
  readonly projectId?: string;
  readonly text: string;
  /** File it in Triage for a person to accept; else straight to the backlog. */
  readonly triage?: boolean;
};

/** The board path of a Project's goals, or the organisation's. */
export const goalPathOf = (projectId?: string) =>
  projectId === undefined ? "goals" : `projects/${projectId}/goals`;

/**
 * A goal from the create line: its first line is the title (cut to the
 * protocol bound), the rest its description. Undefined for blank text.
 */
export const newGoalOf = (input: NewGoal): Goal | undefined => {
  const { description, text, title } = splitGoalText(input.text);
  if (title === "") return undefined;
  const { actorId, assigneeId, id, now, priority, projectId, triage } = input;
  return {
    activity: [{ actorId, at: now, id: `${id}-a1`, text: "Created the task" }],
    assigneeId,
    createdAt: now,
    description,
    id,
    labels: [],
    needs: [],
    path: goalPathOf(projectId),
    priority: priority ?? "normal",
    projectId,
    sessionIds: [],
    state: triage === true ? "triage" : "ready",
    text,
    title,
    updatedAt: now,
  };
};
