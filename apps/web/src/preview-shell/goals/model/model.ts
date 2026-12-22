/**
 * The Tasks view model: a task is a board task
 * (`packages/protocol/src/board`). Its title, text, labels, path, priority,
 * assignee, `needs`, state, claim, revision and result or reason mirror the
 * protocol; `projectId` is the one field the page adds (the Project whose
 * board holds it).
 */

/** The board task states, as `boardTaskStateEffectSchema` names them. */
export type GoalState =
  | "blocked"
  | "cancelled"
  | "claimed"
  | "completed"
  | "failed"
  | "in_review"
  | "ready"
  | "triage"
  | "waiting";

/** A board label: a key with an optional value (`area: billing`). */
export type GoalLabel = { readonly key: string; readonly value?: string };

/** One line of a task's history, newest last. */
export type GoalActivity = {
  /** Who did it: a person's or an Agent's principal id, or a code host login. */
  readonly actorId: string;
  /** ISO time. */
  readonly at: string;
  readonly id: string;
  readonly text: string;
};

/** The board priorities, most pressing first (`BOARD_TASK_PRIORITIES`). */
export const GOAL_PRIORITIES = ["urgent", "high", "normal", "low"] as const;

export type GoalPriority = (typeof GOAL_PRIORITIES)[number];

export type Goal = {
  readonly activity: readonly GoalActivity[];
  /** Who keeps it: an Agent (the protocol `assignee`) or a person (`personAssignee`). */
  readonly assigneeId?: string;
  /** How the claim holds: a `lease`, or `session` until its Session ends. */
  readonly claimBinding?: "lease" | "session";
  /** ISO time. */
  readonly createdAt: string;
  /** The task text after its first line; empty when the text is the title alone. */
  readonly description: string;
  readonly id: string;
  readonly labels: readonly GoalLabel[];
  /** The tasks this one waits on (the protocol `needs`). */
  readonly needs: readonly string[];
  readonly path: string;
  readonly priority: GoalPriority;
  /** The Project whose board holds it. Absent: an organisation task of the sample. */
  readonly projectId?: string;
  /** Why a failed task failed. */
  readonly reason?: string;
  /** What a completed task produced. */
  readonly result?: string;
  /** The Node's revision, which every change compares; absent in the sample. */
  readonly revision?: string;
  /** The Session that holds the claim, while claimed. */
  readonly sessionId?: string;
  /** Every Session that worked on it, oldest first; the current one last. */
  readonly sessionIds: readonly string[];
  readonly state: GoalState;
  /**
   * The whole text as the Node holds it, once read: the title cuts its
   * first line to 120 characters, so an edit starts from this.
   */
  readonly text?: string;
  /** False while the description waits for the detail's read at this revision; absent where the text is whole (the sample). */
  readonly textLoaded?: boolean;
  readonly title: string;
  /** ISO time. */
  readonly updatedAt: string;
};

/** The six lanes, in display order. */
export type GoalColumnId =
  "backlog" | "cancelled" | "done" | "in-progress" | "in-review" | "triage";

export type GoalColumn = {
  readonly goals: readonly Goal[];
  readonly id: GoalColumnId;
  /** The caps heading: `IN PROGRESS`. */
  readonly label: string;
};

/** The three views `V` cycles through, List first. */
export const GOAL_LAYOUTS = ["list", "board", "triage"] as const;

export type GoalLayout = (typeof GOAL_LAYOUTS)[number];

/** What the filter bar narrows to; absent fields match every task. */
export type GoalFilter = {
  /** One principal's tasks. */
  readonly assigneeId?: string;
  /** "Assigned to me": tasks owned by any of these ids (the viewer and their Teams). */
  readonly assigneeIds?: readonly string[];
  readonly column?: GoalColumnId;
  /** A label key, or `key: value`. */
  readonly label?: string;
  /** Narrows to tasks waiting on a person: held, or claimed by a Session that asks you something. */
  readonly needsYou?: boolean;
  readonly priority?: GoalPriority;
  /** A Project id, or `WORKSPACE_SCOPE` for the organisation's own tasks. */
  readonly project?: string;
  /** Words the title must hold, in any case. */
  readonly query?: string;
};

/** The filter value for tasks that belong to no Project: the organisation's own. */
export const WORKSPACE_SCOPE = "workspace";

/** A task action a person takes from a card, a row or the detail. */
export type GoalActionKind =
  "accept" | "cancel" | "complete" | "reopen" | "start";
