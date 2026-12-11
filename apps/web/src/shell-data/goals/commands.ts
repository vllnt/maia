import { Effect } from "effect";

import {
  type Connection,
  keepingCommand,
  type WriteFailure,
  writeNode,
} from "../../connection";
import type { GoalPriority } from "../../preview-shell/goals";

import { GOALS_PATH } from "./board";

/** A task at the revision the page read: every change compares it. */
export type TaskAt = { readonly revision: string; readonly taskId: string };

/** Who keeps a task (`board.task.assign`): an Agent's Sessions, or a person. */
export type Keeper = {
  readonly id: string;
  readonly kind: "agent" | "person";
};

const keeperFieldOf = (keeper?: Keeper) => {
  if (keeper === undefined) return { pool: true as const };
  return keeper.kind === "agent"
    ? { assignee: keeper.id }
    : { personAssignee: keeper.id };
};

/**
 * A goal change the Node refused or never answered. A new task's carries
 * `filed`, the task the Node filed before its assignment failed, and
 * `again`, that assignment once more under its first command id.
 */
export type GoalFailure = WriteFailure & {
  readonly again?: Effect.Effect<unknown, GoalFailure, Connection>;
  readonly filed?: string;
};

/**
 * Keeps a task for its keeper, or returns it to the pool when there is
 * none; under `commandId` when given, so a retry is the same command.
 */
export const assignGoal = ({
  commandId,
  keeper,
  revision,
  taskId,
}: TaskAt & { readonly commandId?: string; readonly keeper?: Keeper }) =>
  writeNode(
    (client, call) =>
      client.assignBoardTask(
        {
          ...keeperFieldOf(keeper),
          commandId: call.commandId,
          expectedRevision: revision,
          taskId,
        },
        call.options,
      ),
    commandId,
  ).pipe(Effect.map(({ task }) => task));

type NewTask = {
  /** The create's command id: sent again, the Node answers the task it made and files none. */
  readonly commandId: string;
  readonly keeper?: Keeper;
  readonly priority: GoalPriority;
  readonly text: string;
  readonly triage: boolean;
  readonly workspaceId: string;
};

/**
 * A new task's assignment, or its Retry, under one command id its retries
 * keep with its inputs; its failure names the filed task. No keeper
 * returns the task to the pool.
 */
export const assignFiled = (filed: TaskAt, keeper?: Keeper) =>
  keepingCommand((commandId) =>
    assignGoal({
      ...filed,
      commandId,
      ...(keeper === undefined ? {} : { keeper }),
    }),
  ).pipe(
    Effect.mapError((failure): GoalFailure => ({
      ...failure,
      filed: filed.taskId,
    })),
  );

/**
 * Adds a task to a Project's board (`board.task.create` under `goals`) at
 * its priority, in Triage when asked, then kept for its assignee. When the
 * assignment fails, the failure names the filed task (`GoalFailure`).
 */
export const createGoal = ({
  commandId,
  keeper,
  priority,
  text,
  triage,
  workspaceId,
}: NewTask): Effect.Effect<unknown, GoalFailure, Connection> =>
  writeNode(
    (client, call) =>
      client.createBoardTask(
        {
          commandId: call.commandId,
          path: GOALS_PATH,
          priority,
          text,
          ...(triage ? { triage: true as const } : {}),
          workspaceId,
        },
        call.options,
      ),
    commandId,
  ).pipe(
    Effect.flatMap(({ task }) =>
      keeper === undefined
        ? Effect.succeed(task)
        : assignFiled({ revision: task.revision, taskId: task.id }, keeper),
    ),
  );

/**
 * A person's change (`board.task.update`): the text, the priority, or
 * `accepted` to take a triage or held task to the backlog.
 */
export const updateGoal = ({
  priority,
  revision,
  state,
  taskId,
  text,
}: TaskAt & {
  readonly priority?: GoalPriority;
  readonly state?: "accepted";
  readonly text?: string;
}) =>
  writeNode((client, { commandId, options }) =>
    client.updateBoardTask(
      {
        commandId,
        expectedRevision: revision,
        ...(priority === undefined ? {} : { priority }),
        ...(state === undefined ? {} : { state }),
        taskId,
        ...(text === undefined ? {} : { text }),
      },
      options,
    ),
  );

/** Cancels a goal (`board.task.cancel`). */
export const cancelGoal = ({ revision, taskId }: TaskAt) =>
  writeNode((client, { commandId, options }) =>
    client.cancelBoardTask(
      { commandId, expectedRevision: revision, taskId },
      options,
    ),
  );

/** Reopens a cancelled, failed or completed goal (`board.task.reopen`). */
export const reopenGoal = ({ revision, taskId }: TaskAt) =>
  writeNode((client, { commandId, options }) =>
    client.reopenBoardTask(
      { commandId, expectedRevision: revision, taskId },
      options,
    ),
  );

/** What Start takes: the goal at its revision, its Project, and the first message. */
export type GoalStart = TaskAt & {
  readonly executor?: string;
  readonly projectId: string;
  readonly text: string;
};
