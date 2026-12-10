import type {
  BoardActor,
  BoardMessage,
  BoardTask,
  BoardTaskSummary,
} from "@maiaos/sdk";

import type { PreviewData } from "../../preview-shell";
import {
  type Goal,
  type GoalActivity,
  type GoalBoardState,
  goalSessionsOf,
} from "../../preview-shell/goals";
import type { SessionEntry } from "../../session-state";

/**
 * The Session label that names the board task a Session works on: Start
 * sets it, so a goal finds its Sessions in the lists the page already reads.
 * The protocol names `goal` among the uses of a Session label.
 */
export const GOAL_LABEL = "goal";

/** The board path the shell files new goals under. */
export const GOALS_PATH = "goals";

/**
 * One Project's board as the page read it: the tasks of the board of the
 * Project's Workspace (the protocol keeps one board per Workspace, and every
 * Workspace belongs to one Project).
 */
export type ProjectBoard = {
  readonly projectId: string;
  readonly tasks: readonly BoardTaskSummary[];
  readonly workspaceId: string;
};

/** One goal's task as `board.task.show` gave it: its whole text, outcome and thread. */
export type GoalThread = {
  readonly messages: readonly BoardMessage[];
  readonly task: BoardTask;
};

/** Who did something on the board, as a principal id: the Session an Agent runs in, else the principal. */
export const actorIdOf = (actor?: BoardActor): string => {
  if (actor === undefined) return "";
  return actor.kind === "session"
    ? (actor.sessionId ?? actor.via.id)
    : actor.id;
};

type BoardLabel = BoardTaskSummary["labels"][number];

const labelOf = ({ key, value }: BoardLabel) =>
  value === "" ? { key } : { key, value };

const created = (task: BoardTaskSummary): GoalActivity => ({
  actorId: actorIdOf(task.author),
  at: task.createdAt,
  id: `${task.id}-created`,
  text: "Created the task",
});

/** The Sessions labelled for a task, oldest first. */
const labelledFor = (taskId: string, entries: readonly SessionEntry[]) =>
  entries
    .filter(({ session }) => session.labels?.[GOAL_LABEL] === taskId)
    .toSorted((left, right) =>
      left.session.createdAt.localeCompare(right.session.createdAt),
    )
    .map(({ session }) => session.id);

/** The Session that holds the claim: the claimant's own, else the newest Session Start labelled for it. */
const claimSessionOf = (
  task: BoardTaskSummary,
  labelled: readonly string[],
): string | undefined => {
  if (task.claim === undefined) return undefined;
  const { claimant } = task.claim;
  return claimant.kind === "session" && claimant.sessionId !== undefined
    ? claimant.sessionId
    : labelled.at(-1);
};

/** The Sessions that worked on a task, oldest first, and the one that holds its claim. */
const sessionsOf = (
  task: BoardTaskSummary,
  entries: readonly SessionEntry[],
) => {
  const labelled = labelledFor(task.id, entries);
  const sessionId = claimSessionOf(task, labelled);
  return {
    sessionId,
    sessionIds:
      sessionId === undefined || labelled.includes(sessionId)
        ? labelled
        : [...labelled, sessionId],
  };
};

/**
 * One board task as a goal; an urgent task shows as high, the goal's top
 * priority. Progress, due date, reviewers, watchers and person or Team
 * assignees have no protocol field here: they stay at their empty defaults. The summary has no text, so the description
 * waits for the detail's read (`withThread`).
 */
export const goalOf = (
  task: BoardTaskSummary,
  projectId: string,
  entries: readonly SessionEntry[] = [],
): Goal => {
  const { sessionId, sessionIds } = sessionsOf(task, entries);
  return {
    activity: [created(task)],
    ...(task.assignee === undefined ? {} : { assigneeId: task.assignee }),
    createdAt: task.createdAt,
    description: "",
    id: task.id,
    labels: task.labels.map(labelOf),
    needs: task.needs ?? [],
    path: task.path,
    priority: task.priority === "urgent" ? "high" : task.priority,
    projectId,
    reviewerIds: [],
    ...(sessionId === undefined ? {} : { sessionId }),
    sessionIds,
    state: task.state,
    title: task.title,
    updatedAt: task.updatedAt,
    watcherIds: [],
  };
};

/** The text after the first line, which the title already shows. */
const descriptionOf = (text: string) =>
  text.trim().split("\n").slice(1).join("\n").trim();

/**
 * A goal with what its detail read: the description from the task's text,
 * the result or reason, and each reply of its thread as an activity line
 * after the creation.
 */
export const withThread = (
  goal: Goal,
  { messages, task }: GoalThread,
): Goal => {
  const replies = messages
    .filter(({ id }) => id !== task.id)
    .map((message): GoalActivity => ({
      actorId: actorIdOf(message.author),
      at: message.createdAt,
      id: message.id,
      text: message.text,
    }));
  return {
    ...goal,
    activity: [...goal.activity, ...replies],
    description: descriptionOf(task.text),
    ...(task.reason === undefined ? {} : { reason: task.reason }),
    ...(task.result === undefined ? {} : { result: task.result }),
  };
};

type BoardParts = {
  /** The shell's data with the Node's Projects in it: the goals link to its Session rows. */
  readonly data: PreviewData;
  readonly entries: readonly SessionEntry[];
  readonly readAt: number;
  readonly thread?: GoalThread;
};

/** The goals of every Project board the page read, as the goal views take them. */
export const goalBoardOf = (
  boards: readonly ProjectBoard[],
  { data, entries, readAt, thread }: BoardParts,
): GoalBoardState => ({
  goals: boards.flatMap(({ projectId, tasks }) =>
    tasks.map((task) => {
      const goal = goalOf(task, projectId, entries);
      return thread?.task.id === task.id ? withThread(goal, thread) : goal;
    }),
  ),
  now: new Date(readAt).toISOString(),
  sessions: goalSessionsOf(data),
});

/** The board a task is on and its revision, for a change to it; none for a goal the Node does not hold. */
export const taskOf = (boards: readonly ProjectBoard[], taskId: string) =>
  boards
    .flatMap((board) =>
      board.tasks
        .filter(({ id }) => id === taskId)
        .map((task) => ({ board, task })),
    )
    .at(0);
