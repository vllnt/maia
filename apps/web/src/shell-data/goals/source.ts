import { nextCompactId } from "@maiaos/client-core/id-generator";
import { Effect } from "effect";

import type { Connection } from "../../connection";
import {
  type GoalBoardState,
  type GoalChange,
  goalTextOf,
} from "../../preview-shell/goals";

import { type ProjectBoard, taskOf } from "./board";
import {
  assignFiled,
  assignGoal,
  cancelGoal,
  createGoal,
  type GoalFailure,
  type GoalStart,
  type Keeper,
  reopenGoal,
  updateGoal,
} from "./commands";

/** A goal change as one command to the Node. */
export type GoalProgram = Effect.Effect<unknown, GoalFailure, Connection>;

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
  /**
   * The command id each create line draft's create went out under, by the
   * draft's submission (`GoalChange` "add"): a retry of the draft sends it
   * again, a new draft gets its own, and a dropped draft's entry goes.
   */
  readonly submissions: WeakMap<object, string>;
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
  reload:
    "If you reload the page, look for the task in the list before you add it again.",
  stale:
    "Someone changed this task since you opened it. Reload it, then make your change again.",
} as const;

const refuse = (text: string): GoalProgram => Effect.fail({ text });

/** A refusal for a revision the task moved past, in plain words with the reload hint. */
const plainStale = (program: GoalProgram): GoalProgram =>
  program.pipe(
    Effect.mapError((failure) =>
      failure.code === "board_revision_conflict"
        ? { ...failure, text: NOT_ON_NODE.stale }
        : failure,
    ),
  );

/** Who an assignee id names: one of the Node's Agents, else a person. */
const keeperOf = (
  id: string | undefined,
  agentIds: ReadonlySet<string>,
): Keeper | undefined =>
  id === undefined
    ? undefined
    : { id, kind: agentIds.has(id) ? "agent" : "person" };

/**
 * A new task on its Project's board, under its draft's command id: a
 * retry of the same draft is the same create, so the Node answers with the
 * task it filed and never files it twice. The page refuses a task of no
 * Project, or of a Project the Node holds no board for, with the CLI line:
 * the page never keeps a task the Node does not hold.
 */
const addProgram = (
  { goal, submission }: Extract<GoalChange, { readonly kind: "add" }>,
  { agentIds, boards, submissions }: GoalContext,
): GoalProgram => {
  if (goal.projectId === undefined) return refuse(NOT_ON_NODE.organisation);
  const board = boards.find(({ projectId }) => projectId === goal.projectId);
  if (board === undefined) return refuse(NOT_ON_NODE.board(goal.projectId));
  const keeper = keeperOf(goal.assigneeId, agentIds);
  const task = {
    ...(keeper === undefined ? {} : { keeper }),
    priority: goal.priority,
    text: goalTextOf(goal),
    triage: goal.state === "triage",
    workspaceId: board.workspaceId,
  };
  return commandOf(submissions, submission).pipe(
    Effect.flatMap((commandId) => createGoal({ ...task, commandId })),
    Effect.mapError((failure) =>
      failure.unanswered === true && failure.filed === undefined
        ? { ...failure, text: `${failure.text} ${NOT_ON_NODE.reload}` }
        : failure,
    ),
  );
};

/** The command id of a draft's create: the one its first try got, else a new one. */
const commandOf = (
  submissions: WeakMap<object, string>,
  submission?: object,
): Effect.Effect<string> =>
  nextCompactId("command").pipe(
    Effect.map((fresh) => {
      if (submission === undefined) return fresh;
      const kept = submissions.get(submission) ?? fresh;
      submissions.set(submission, kept);
      return kept;
    }),
  );

type TaskAt = { readonly revision: string; readonly taskId: string };

/** A person's edit, at the revision their editor read when it names one, else the board's. */
const updateProgram = (
  {
    priority,
    revision,
    text,
  }: Extract<GoalChange, { readonly kind: "update" }>,
  at: TaskAt,
): GoalProgram =>
  plainStale(
    updateGoal({
      ...at,
      ...(priority === undefined ? {} : { priority }),
      ...(revision === undefined ? {} : { revision }),
      ...(text === undefined ? {} : { text }),
    }),
  );

/**
 * A new keeper, or the pool. The create line's Retry of a task it filed
 * keeps its command id and inputs while the Node never answers it
 * (`assignFiled`).
 */
const assignProgram = (
  { assigneeId, filed }: Extract<GoalChange, { readonly kind: "assign" }>,
  at: TaskAt,
  agentIds: ReadonlySet<string>,
): GoalProgram => {
  const keeper = keeperOf(assigneeId, agentIds);
  return plainStale(
    filed === true
      ? assignFiled(at, keeper)
      : assignGoal({ ...at, ...(keeper === undefined ? {} : { keeper }) }),
  );
};

/** Start: the New Session flow, given the task's full text and its Project. */
const startProgram = (
  goalId: string,
  found: NonNullable<ReturnType<typeof taskOf>>,
  context: GoalContext,
): GoalProgram => {
  const goal = context.board.goals.find(({ id }) => id === goalId);
  return context.start({
    revision: found.task.revision,
    taskId: found.task.id,
    ...(context.executor === undefined ? {} : { executor: context.executor }),
    projectId: found.board.projectId,
    text: goalTextOf(goal ?? { description: "", title: found.task.title }),
  });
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
  switch (change.kind) {
    case "accept":
      return plainStale(updateGoal({ ...at, state: "accepted" }));
    case "assign":
      return assignProgram(change, at, context.agentIds);
    case "update":
      return updateProgram(change, at);
    case "cancel":
      return plainStale(cancelGoal(at));
    case "complete":
      return refuse(NOT_ON_NODE.complete);
    case "reopen":
      return plainStale(reopenGoal(at));
    case "start":
      return startProgram(change.goalId, found, context);
  }
};
