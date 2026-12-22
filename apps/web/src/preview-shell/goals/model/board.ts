/**
 * Pure reads of a goal board: columns, filters, the Project's sections, the
 * hints a card shows and the actions a goal allows.
 */

import type { SessionStatus } from "../..";

import type {
  Goal,
  GoalActionKind,
  GoalColumn,
  GoalColumnId,
  GoalFilter,
  GoalLabel,
  GoalLayout,
  GoalPriority,
  GoalState,
} from "./model";
import { GOAL_PRIORITIES, WORKSPACE_SCOPE } from "./model";

/** The six lanes, in the order the list and the board show them. */
export const BOARD_COLUMNS: readonly GoalColumnId[] = [
  "triage",
  "backlog",
  "in-progress",
  "in-review",
  "done",
  "cancelled",
];

/** Backlog = ready, waiting and held (blocked); Done = completed and failed. */
export const columnOf = (state: GoalState): GoalColumnId => {
  switch (state) {
    case "triage":
      return "triage";
    case "blocked":
    case "ready":
    case "waiting":
      return "backlog";
    case "claimed":
      return "in-progress";
    case "in_review":
      return "in-review";
    case "completed":
    case "failed":
      return "done";
    case "cancelled":
      return "cancelled";
  }
};

const COLUMN_LABELS: Readonly<Record<GoalColumnId, string>> = {
  backlog: "Backlog",
  cancelled: "Cancelled",
  done: "Done",
  "in-progress": "In progress",
  "in-review": "In review",
  triage: "Triage",
};

export const columnLabelOf = (id: GoalColumnId) => COLUMN_LABELS[id];

/** The states the Triage view queues: each waits on a person's decision. */
const TRIAGE_STATES: ReadonlySet<GoalState> = new Set([
  "blocked",
  "failed",
  "triage",
]);

/** Whether a task waits on a person's decision (triage, held or failed). */
export const inTriageOf = (goal: Goal) => TRIAGE_STATES.has(goal.state);

/** `area: billing`, or the key alone. */
export const labelTextOf = (label: GoalLabel) =>
  label.value === undefined || label.value === ""
    ? label.key
    : `${label.key}: ${label.value}`;

const hasLabel = (goal: Goal, wanted: string) =>
  goal.labels.some(
    (label) => labelTextOf(label) === wanted || label.key === wanted,
  );

/** The goals the filter keeps; a goal must match every field given. */
/** The Sessions a goal's status reads from, by Session id. */
type SessionStatuses = Readonly<
  Record<string, { readonly status: SessionStatus }>
>;

/** A goal waits on a person: on hold, or its claiming Session asks a question. */
export const needsYouOf = (goal: Goal, sessions: SessionStatuses) =>
  goal.state === "blocked" ||
  (goal.state === "claimed" &&
    goal.sessionId !== undefined &&
    sessions[goal.sessionId]?.status === "needs-you");

/** Whether the goal's Session runs now: its mark then shows the running motion. */
export const runningOf = (goal: Goal, sessions: SessionStatuses) =>
  goal.state === "claimed" &&
  goal.sessionId !== undefined &&
  sessions[goal.sessionId]?.status === "running";

/** The ids "Assigned to me" keeps: the viewer and every Team the viewer belongs to. */
export const assignedToMeOf = (
  principals: readonly {
    readonly id: string;
    readonly memberIds?: readonly string[];
  }[],
  viewerId: string,
): readonly string[] => [
  viewerId,
  ...principals
    .filter(({ memberIds }) => memberIds?.includes(viewerId) === true)
    .map(({ id }) => id),
];

/**
 * The filter a goals page opens with: the scope the address names, else any
 * scope, so the Node's goals (each in a Project) show from the start.
 */
export const goalFilterOf = (initialProject?: string): GoalFilter =>
  initialProject === undefined ? {} : { project: initialProject };

export const filterGoals = (
  goals: readonly Goal[],
  filter: GoalFilter,
  sessions: SessionStatuses = {},
): readonly Goal[] =>
  goals.filter(
    (goal) =>
      (filter.needsYou !== true || needsYouOf(goal, sessions)) &&
      (filter.assigneeId === undefined ||
        goal.assigneeId === filter.assigneeId) &&
      (filter.assigneeIds === undefined ||
        filter.assigneeIds.includes(goal.assigneeId ?? "")) &&
      (filter.column === undefined || columnOf(goal.state) === filter.column) &&
      (filter.label === undefined || hasLabel(goal, filter.label)) &&
      (filter.priority === undefined || goal.priority === filter.priority) &&
      (filter.query === undefined ||
        goal.title.toLowerCase().includes(filter.query.trim().toLowerCase())) &&
      (filter.project === undefined ||
        (goal.projectId ?? WORKSPACE_SCOPE) === filter.project),
  );

/** Every label the goals carry, once each, sorted. */
export const labelOptionsOf = (goals: readonly Goal[]): readonly string[] =>
  [...new Set(goals.flatMap((goal) => goal.labels.map(labelTextOf)))].sort();

const rankOf = (priority: GoalPriority) => GOAL_PRIORITIES.indexOf(priority);

/** Urgent first, down to low; within a priority, the latest change first. */
export const byPriority = (goals: readonly Goal[]): readonly Goal[] =>
  goals.toSorted(
    (a, b) =>
      rankOf(a.priority) - rankOf(b.priority) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );

/**
 * The six lanes for the filtered tasks, each by priority. Every lane shows,
 * empty ones included, so cards keep their place; the list hides empty ones.
 */
export const columnsOf = (
  goals: readonly Goal[],
  filter: GoalFilter = {},
  sessions: SessionStatuses = {},
): readonly GoalColumn[] => {
  const kept = filterGoals(goals, filter, sessions);
  return BOARD_COLUMNS.map((id) => ({
    goals: byPriority(kept.filter((goal) => columnOf(goal.state) === id)),
    id,
    label: columnLabelOf(id),
  }));
};

/** The lanes `lanes` names, in its order; a lane it does not name does not show. */
export const columnsIn = (
  columns: readonly GoalColumn[],
  lanes: readonly GoalColumnId[],
): readonly GoalColumn[] =>
  lanes.flatMap((id) => columns.filter((column) => column.id === id));

/** The Triage view's queue: the filtered tasks that wait on a person, by priority. */
export const triageQueueOf = (
  goals: readonly Goal[],
  filter: GoalFilter = {},
  sessions: SessionStatuses = {},
): readonly Goal[] =>
  byPriority(filterGoals(goals, filter, sessions).filter(inTriageOf));

/**
 * The task ids J and K walk, in the order `layout` shows them: the Triage
 * queue, else lane by lane. The order holds the tasks a windowed lane has
 * not rendered, so the walk crosses the viewport's edges.
 */
export const taskOrderOf = (
  layout: GoalLayout,
  columns: readonly GoalColumn[],
  triage: readonly Goal[],
): readonly string[] =>
  (layout === "triage" ? triage : columns.flatMap(({ goals }) => goals)).map(
    ({ id }) => id,
  );

/** What a card says about the goals it waits on; undefined when it waits on none. */
export const dependencyHintOf = (
  goal: Goal,
  goals: readonly Goal[],
): string | undefined => {
  if (goal.needs.length === 0) return undefined;
  const open = goal.needs
    .map((id) => goals.find((other) => other.id === id))
    .filter((other) => other !== undefined && other.state !== "completed");
  if (open.length === 0) return "Ready: its needs are done";
  const [first] = open;
  return open.length === 1 && first !== undefined
    ? `Waits on “${first.title}”`
    : `Waits on ${String(open.length)} tasks`;
};

/** The goals that wait on this one. */
export const dependentsOf = (goal: Goal, goals: readonly Goal[]) =>
  goals.filter((other) => other.needs.includes(goal.id));

const MINUTE = 60_000;

/** A short age: `now`, `19m`, `3h`, `2d`, `5w`. */
export const ageOf = (iso: string, nowIso: string) => {
  const minutes = Math.max(
    0,
    Math.floor((Date.parse(nowIso) - Date.parse(iso)) / MINUTE),
  );
  if (minutes < 1) return "now";
  if (minutes < 60) return `${String(minutes)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h`;
  const days = Math.floor(hours / 24);
  return days < 14 ? `${String(days)}d` : `${String(Math.floor(days / 7))}w`;
};

/**
 * The actions a goal allows, as the board operations allow them: Start
 * turns a ready goal into a Session (the Node takes a person's claim of an
 * unassigned task, and refuses one of a task kept for an Agent, in its own
 * words), Accept takes a triage or held one to the backlog, Complete
 * settles a claimed one, Cancel ends an open one, Reopen brings back a
 * settled one.
 */
export const actionsOf = (goal: Goal): readonly GoalActionKind[] => {
  switch (goal.state) {
    case "ready":
      return ["start", "cancel"];
    case "triage":
    case "blocked":
      return ["accept", "cancel"];
    case "waiting":
    case "in_review":
      return ["cancel"];
    case "claimed":
      return ["complete", "cancel"];
    case "completed":
    case "failed":
    case "cancelled":
      return ["reopen"];
  }
};

/** What `Y` does in triage: accept a triage or held task, reopen a failed one. */
export const acceptOf = (goal: Goal): GoalActionKind | undefined =>
  actionsOf(goal).find((kind) => kind === "accept" || kind === "reopen");

/** What `X` does in triage: decline (cancel) an open task. */
export const declineOf = (goal: Goal): GoalActionKind | undefined =>
  actionsOf(goal).find((kind) => kind === "cancel");

export const ACTION_LABELS: Readonly<Record<GoalActionKind, string>> = {
  accept: "Accept",
  cancel: "Cancel",
  complete: "Complete",
  reopen: "Reopen",
  start: "Start",
};

/** Why Start is missing on a backlog goal, for the card's hint; undefined when it can start. */
export const startBlockerOf = (goal: Goal): string | undefined => {
  if (goal.state === "waiting") return "Waits on other tasks";
  if (goal.state === "blocked") return "On hold: accept it to start again";
  if (goal.state === "triage") return "Waits for triage: accept or decline";
  return undefined;
};

/** A Project's goal counts for its compact line. */
export const goalCountsOf = (
  goals: readonly Goal[],
  projectId: string,
  sessions: SessionStatuses = {},
) => {
  const own = goals.filter((goal) => goal.projectId === projectId);
  const inColumn = (id: GoalColumnId) =>
    own.filter((goal) => columnOf(goal.state) === id).length;
  return {
    backlog: inColumn("triage") + inColumn("backlog"),
    done: inColumn("done"),
    inProgress: inColumn("in-progress") + inColumn("in-review"),
    needsYou: own.filter((goal) => needsYouOf(goal, sessions)).length,
  };
};
