/**
 * Pure reads of a goal board: columns, filters, the Project's sections, the
 * hints a card shows and the actions a goal allows.
 */

import type {
  Goal,
  GoalActionKind,
  GoalColumn,
  GoalColumnId,
  GoalFilter,
  GoalLabel,
  GoalState,
} from "./model";
import { WORKSPACE_SCOPE } from "./model";

import type { SessionStatus } from "..";

/** The board's columns; Cancelled shows when the filter asks for it, never by default. */
export const BOARD_COLUMNS: readonly GoalColumnId[] = [
  "backlog",
  "in-progress",
  "done",
  "failed",
];

/** Backlog = triage, waiting, ready and held (blocked); In progress = claimed and in review. */
export const columnOf = (state: GoalState): GoalColumnId => {
  switch (state) {
    case "blocked":
    case "ready":
    case "triage":
    case "waiting":
      return "backlog";
    case "claimed":
    case "in_review":
      return "in-progress";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
};

export const columnLabelOf = (id: GoalColumnId) => {
  switch (id) {
    case "backlog":
      return "Backlog";
    case "cancelled":
      return "Cancelled";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "in-progress":
      return "In progress";
  }
};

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
      (filter.project === undefined ||
        (goal.projectId ?? WORKSPACE_SCOPE) === filter.project),
  );

/** Every label the goals carry, once each, sorted. */
export const labelOptionsOf = (goals: readonly Goal[]): readonly string[] =>
  [...new Set(goals.flatMap((goal) => goal.labels.map(labelTextOf)))].sort();

const PRIORITY_RANK = { high: 0, low: 2, normal: 1 } as const;

/** High priority first, then the oldest; Done and Failed show the newest change first. */
const orderIn = (column: GoalColumnId, goals: readonly Goal[]) =>
  [...goals].sort((a, b) =>
    column === "backlog" || column === "in-progress"
      ? PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        a.createdAt.localeCompare(b.createdAt)
      : b.updatedAt.localeCompare(a.updatedAt),
  );

/**
 * The board's columns for the filtered goals. Every board column shows,
 * empty ones included, so cards keep their place; the list hides empty ones.
 */
export const columnsOf = (
  goals: readonly Goal[],
  filter: GoalFilter = {},
  sessions: SessionStatuses = {},
): readonly GoalColumn[] => {
  const kept = filterGoals(goals, filter, sessions);
  const ids: readonly GoalColumnId[] =
    filter.column === "cancelled" ? ["cancelled"] : BOARD_COLUMNS;
  return ids.map((id) => ({
    goals: orderIn(
      id,
      kept.filter((goal) => columnOf(goal.state) === id),
    ),
    id,
    label: columnLabelOf(id),
  }));
};

/** The goals in display order, the order J and K move through. */
export const flatOrderOf = (columns: readonly GoalColumn[]): readonly Goal[] =>
  columns.flatMap((column) => column.goals);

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
    : `Waits on ${String(open.length)} goals`;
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
 * words), Complete settles a claimed one, Cancel ends an open one, Reopen
 * brings back a settled one.
 */
export const actionsOf = (goal: Goal): readonly GoalActionKind[] => {
  switch (goal.state) {
    case "ready":
      return ["start", "cancel"];
    case "triage":
    case "waiting":
    case "blocked":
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

export const ACTION_LABELS: Readonly<Record<GoalActionKind, string>> = {
  cancel: "Cancel",
  complete: "Complete",
  reopen: "Reopen",
  start: "Start",
};

/** Why Start is missing on a backlog goal, for the card's hint; undefined when it can start. */
export const startBlockerOf = (goal: Goal): string | undefined => {
  if (goal.state === "waiting") return "Waits on other goals";
  if (goal.state === "blocked") return "On hold";
  if (goal.state === "triage") return "Waits for triage";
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
    backlog: inColumn("backlog"),
    done: inColumn("done"),
    inProgress: inColumn("in-progress"),
    needsYou: own.filter((goal) => needsYouOf(goal, sessions)).length,
  };
};
