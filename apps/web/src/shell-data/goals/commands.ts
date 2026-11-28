import { Effect } from "effect";

import { writeNode } from "../../connection";

import { GOALS_PATH } from "./board";

/** A task at the revision the page read: every change compares it. */
export type TaskAt = { readonly revision: string; readonly taskId: string };

/** Keeps a task for one Agent's Sessions, or returns it to the pool (`board.task.assign`). */
export const assignGoal = ({
  agentId,
  revision,
  taskId,
}: TaskAt & { readonly agentId?: string }) =>
  writeNode((client, { commandId, options }) =>
    client.assignBoardTask(
      {
        ...(agentId === undefined
          ? { pool: true as const }
          : { assignee: agentId }),
        commandId,
        expectedRevision: revision,
        taskId,
      },
      options,
    ),
  ).pipe(Effect.map(({ task }) => task));

/**
 * Adds a goal to a Project's board (`board.task.create` under `goals`),
 * kept for an Agent when the person names one (`board.task.assign`).
 */
export const createGoal = ({
  agentId,
  text,
  workspaceId,
}: {
  readonly agentId?: string;
  readonly text: string;
  readonly workspaceId: string;
}) =>
  writeNode((client, { commandId, options }) =>
    client.createBoardTask(
      { commandId, path: GOALS_PATH, text, workspaceId },
      options,
    ),
  ).pipe(
    Effect.flatMap(({ task }) =>
      agentId === undefined
        ? Effect.succeed(task)
        : assignGoal({ agentId, revision: task.revision, taskId: task.id }),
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
