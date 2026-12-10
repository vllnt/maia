/**
 * The goals view model: an organisation or Project goal is a board task
 * (`packages/protocol/src/board`). Its title, text, labels, path, assignee,
 * `needs`, state, claim and result or reason mirror the protocol; the fields
 * marked "prototype" have no protocol source yet and come from mock data.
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

/** One line of a goal's history, newest last. */
export type GoalActivity = {
  /** Who did it: a person's or an Agent's principal id. */
  readonly actorId: string;
  /** ISO time. */
  readonly at: string;
  readonly id: string;
  /** Prototype: the person an Agent acted for; absent when the actor acted for itself. */
  readonly onBehalfOfId?: string;
  readonly text: string;
};

/** Who a goal names, by role; every id is a principal (person, Agent or Team). */
export type GoalRole = "assignee" | "reviewers" | "watchers";

export type GoalPriority = "high" | "low" | "normal";

export type Goal = {
  readonly activity: readonly GoalActivity[];
  /** Who owns it: a person, an Agent or a Team (the protocol `assignee` names an Agent; people and Teams are prototype). */
  readonly assigneeId?: string;
  /** ISO time. */
  readonly createdAt: string;
  /** The task text after its first line; empty when the text is the title alone. */
  readonly description: string;
  /** Prototype: no due date in the protocol. ISO date. */
  readonly due?: string;
  readonly id: string;
  readonly labels: readonly GoalLabel[];
  /** The goals this one waits on (the protocol `needs`). */
  readonly needs: readonly string[];
  readonly path: string;
  /** Prototype: no priority in the protocol. */
  readonly priority: GoalPriority;
  /** Prototype: 0 to 100; no progress in the protocol. */
  readonly progress?: number;
  /** Prototype: the protocol lists tasks by the Project of the Session that holds them, not by a Project field. Absent: an organisation goal. */
  readonly projectId?: string;
  /** Why a failed goal failed. */
  readonly reason?: string;
  /** What a completed goal produced. */
  readonly result?: string;
  /** Prototype: who reviews the result. Principal ids. */
  readonly reviewerIds: readonly string[];
  /** The Session that holds the claim, while claimed. */
  readonly sessionId?: string;
  /** Every Session that worked on it, oldest first; the current one last. */
  readonly sessionIds: readonly string[];
  readonly state: GoalState;
  readonly title: string;
  /** ISO time. */
  readonly updatedAt: string;
  /** Prototype: who follows it. Principal ids. */
  readonly watcherIds: readonly string[];
};

/** The board's columns, in display order. */
export type GoalColumnId =
  "backlog" | "cancelled" | "done" | "failed" | "in-progress";

export type GoalColumn = {
  readonly goals: readonly Goal[];
  readonly id: GoalColumnId;
  /** The caps heading: `IN PROGRESS`. */
  readonly label: string;
};

export type GoalLayout = "board" | "list";

/** What the filter bar narrows to; absent fields match every goal. */
export type GoalFilter = {
  /** One principal's goals. */
  readonly assigneeId?: string;
  /** "Assigned to me": goals owned by any of these ids (the viewer and their Teams). */
  readonly assigneeIds?: readonly string[];
  readonly column?: GoalColumnId;
  /** A label key, or `key: value`. */
  readonly label?: string;
  /** Narrows to goals waiting on a person: held, or claimed by a Session that asks you something. */
  readonly needsYou?: boolean;
  /** A Project id, or `WORKSPACE_SCOPE` for the organisation's own goals. */
  readonly project?: string;
};

/** The filter value for goals that belong to no Project: the organisation's own. */
export const WORKSPACE_SCOPE = "workspace";

/** A goal action a person takes from a card, a row or the detail. */
export type GoalActionKind = "cancel" | "complete" | "reopen" | "start";
