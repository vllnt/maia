import type {
  BoardActor,
  BoardMessage,
  BoardTask,
  BoardTaskShowResult,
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

/** One entry of a task's activity log, as `board.task.show` gives it. */
type BoardTaskActivity = BoardTaskShowResult["activity"][number];

/** One task as `board.task.show` gave it: its whole text, outcome, activity and thread. */
export type GoalThread = {
  readonly activity: readonly BoardTaskActivity[];
  readonly messages: readonly BoardMessage[];
  readonly task: BoardTask;
};

/** Who did something on the board, as a principal id: the Session an Agent runs in, else the principal; a code host's account by its login. */
export const actorIdOf = (actor?: BoardActor | BoardTaskActivity["actor"]) => {
  if (actor === undefined) return "";
  if (actor.kind === "external") return `@${actor.login}`;
  return actor.kind === "session"
    ? (actor.sessionId ?? actor.via.id)
    : actor.id;
};

const ACTIVITY_TEXT: Readonly<Record<BoardTaskActivity["kind"], string>> = {
  assigned: "Changed the assignee",
  cancelled: "Cancelled the task",
  claimed: "Claimed the task",
  completed: "Completed the task",
  created: "Created the task",
  delegated: "Delegated the task to a Session",
  failed: "Failed the task",
  "needs.replaced": "Changed what it waits on",
  promoted: "Promoted it to a task",
  readied: "Made it ready: its needs are done",
  released: "Gave the task back",
  renewed: "Renewed the claim",
  reopened: "Reopened the task",
  "session.ended": "Its Session ended",
  updated: "Updated the task",
};

/** One activity entry as a line: what happened, and which fields an update changed. */
const activityOf = (
  taskId: string,
  entry: BoardTaskActivity,
): GoalActivity => ({
  actorId: actorIdOf(entry.actor),
  at: entry.at,
  id: `${taskId}-r${entry.revision}-${entry.kind}`,
  text:
    entry.fields === undefined
      ? ACTIVITY_TEXT[entry.kind]
      : `${ACTIVITY_TEXT[entry.kind]}: ${entry.fields.join(", ")}`,
});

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
 * One board task as the views show it: its Agent or person assignee, its
 * priority, revision and claim. The summary has no text, so the description
 * waits for the detail's read (`withThread`).
 */
export const goalOf = (
  task: BoardTaskSummary,
  projectId: string,
  entries: readonly SessionEntry[] = [],
): Goal => {
  const { sessionId, sessionIds } = sessionsOf(task, entries);
  const assigneeId = task.assignee ?? task.personAssignee;
  return {
    activity: [created(task)],
    ...(assigneeId === undefined ? {} : { assigneeId }),
    ...(task.claim === undefined ? {} : { claimBinding: task.claim.binding }),
    createdAt: task.createdAt,
    description: "",
    id: task.id,
    labels: task.labels.map(labelOf),
    needs: task.needs ?? [],
    path: task.path,
    priority: task.priority,
    projectId,
    revision: task.revision,
    ...(sessionId === undefined ? {} : { sessionId }),
    sessionIds,
    state: task.state,
    textLoaded: false,
    title: task.title,
    updatedAt: task.updatedAt,
  };
};

/** The text after the first line, which the title already shows. */
const descriptionOf = (text: string) =>
  text.trim().split("\n").slice(1).join("\n").trim();

/**
 * A task with what its detail read: the description from the task's text,
 * the result or reason, and its activity (`board.task.show`) with each
 * reply of its thread, oldest first. A read of another revision leaves the
 * goal as the board shows it, text not loaded: an older text under a newer
 * revision would let an edit pass the compare-and-set and lose the newer one.
 */
export const withThread = (
  goal: Goal,
  { activity, messages, task }: GoalThread,
): Goal => {
  if (task.revision !== goal.revision) return goal;
  const replies = messages
    .filter(({ id }) => id !== task.id)
    .map((message): GoalActivity => ({
      actorId: actorIdOf(message.author),
      at: message.createdAt,
      id: message.id,
      text: message.text,
    }));
  const history = activity.map((entry) => activityOf(task.id, entry));
  return {
    ...goal,
    activity: [
      ...(history.length === 0 ? goal.activity : history),
      ...replies,
    ].toSorted((left, right) => left.at.localeCompare(right.at)),
    description: descriptionOf(task.text),
    ...(task.reason === undefined ? {} : { reason: task.reason }),
    ...(task.result === undefined ? {} : { result: task.result }),
    text: task.text,
    textLoaded: true,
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
  ...(data.agents === undefined ? {} : { agents: data.agents }),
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
