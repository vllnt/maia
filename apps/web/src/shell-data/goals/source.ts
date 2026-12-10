import { Effect } from "effect";

import type { Connection, WriteFailure } from "../../connection";
import type { GoalBoardState, GoalChange } from "../../preview-shell/goals";

import { type ProjectBoard, taskOf } from "./board";
import {
  assignGoal,
  cancelGoal,
  createGoal,
  type GoalStart,
  reopenGoal,
} from "./commands";

/** A goal change as one command to the Node. */
export type GoalProgram = Effect.Effect<unknown, WriteFailure, Connection>;

/**
 * What a change on the Node's goals reads: the boards, the goals as shown,
 * the Node's Agent ids, the executor a start names, and how Start turns a
 * goal into a Session (the New Session flow, which this scope does not own).
 */
export type GoalContext = {
  readonly agentIds: ReadonlySet<string>;
  readonly board: GoalBoardState;
  readonly boards: readonly ProjectBoard[];
  readonly executor?: string;
  readonly start: (start: GoalStart) => GoalProgram;
};

/** The CLI line that files a task on a Workspace's board today. */
const CREATE_LINE =
  "maia board tasks create --workspace <workspace-id> --path goals --text '<task>'";

/** Words for a change the protocol has no field for, or a task the Node has no board for. */
export const NOT_ON_NODE = {
  board: (projectId: string) =>
    `The Node holds no task board for this Project yet, so the page cannot add the task. Use the CLI: maia workspace list --project ${projectId}, then ${CREATE_LINE}`,
  complete:
    "Only the Session that claimed a task completes it: the Node keeps its claim token.",
  goal: "This task is not on the Node's boards. Read the board again, or use the CLI: maia board tasks list --workspace <workspace-id>",
  organisation: `The Node keeps each task on a Project's board: pick a Project under Scope, or use the CLI: ${CREATE_LINE}`,
  people:
    "People and Teams as assignees, reviewers and watchers are sample data: the Node assigns a task to an Agent only.",
} as const;

const refuse = (text: string): GoalProgram => Effect.fail({ text });

/** The full text of a goal as the Node took it: its title, then its description when the page read one. */
const textOf = (goal: {
  readonly description: string;
  readonly title: string;
}) =>
  goal.description === "" ? goal.title : `${goal.title}\n\n${goal.description}`;

/**
 * A new goal on its Project's board. The page refuses a goal of no Project,
 * or of a Project the Node holds no board for, with the CLI line: the page never
 * keeps a goal the Node does not hold.
 */
const addProgram = (
  { goal }: Extract<GoalChange, { readonly kind: "add" }>,
  { agentIds, boards }: GoalContext,
): GoalProgram => {
  if (goal.projectId === undefined) return refuse(NOT_ON_NODE.organisation);
  const board = boards.find(({ projectId }) => projectId === goal.projectId);
  if (board === undefined) return refuse(NOT_ON_NODE.board(goal.projectId));
  const agentId =
    goal.assigneeId !== undefined && agentIds.has(goal.assigneeId)
      ? goal.assigneeId
      : undefined;
  return createGoal({
    ...(agentId === undefined ? {} : { agentId }),
    text: textOf(goal),
    workspaceId: board.workspaceId,
  });
};

/** The assignee a person picked: an Agent of the Node, or none (back to the pool); people and Teams stay sample. */
const peopleProgram = (
  change: Extract<GoalChange, { readonly kind: "set-people" }>,
  at: { readonly revision: string; readonly taskId: string },
  { agentIds }: GoalContext,
): GoalProgram => {
  const picked = change.ids.at(-1);
  if (change.role !== "assignee") return refuse(NOT_ON_NODE.people);
  if (picked === undefined) return assignGoal(at);
  return agentIds.has(picked)
    ? assignGoal({ ...at, agentId: picked })
    : refuse(NOT_ON_NODE.people);
};

/**
 * The command a goal change runs on the Node, or its refusal with the
 * Node's reason and the CLI line: no change stays in the browser alone.
 */
export const goalProgramOf = (
  change: GoalChange,
  context: GoalContext,
): GoalProgram => {
  if (change.kind === "add") return addProgram(change, context);
  const found = taskOf(context.boards, change.goalId);
  if (found === undefined) return refuse(NOT_ON_NODE.goal);
  const at = { revision: found.task.revision, taskId: found.task.id };
  if (change.kind === "set-people") return peopleProgram(change, at, context);
  switch (change.kind) {
    case "cancel":
      return cancelGoal(at);
    case "complete":
      return refuse(NOT_ON_NODE.complete);
    case "reopen":
      return reopenGoal(at);
    case "start": {
      const goal = context.board.goals.find(({ id }) => id === change.goalId);
      return context.start({
        ...at,
        ...(context.executor === undefined
          ? {}
          : { executor: context.executor }),
        projectId: found.board.projectId,
        text: textOf(goal ?? { description: "", title: found.task.title }),
      });
    }
  }
};
