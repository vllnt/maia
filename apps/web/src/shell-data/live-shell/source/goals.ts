import { useMemo } from "react";

import {
  BOARD_AGGREGATE_TYPE,
  BOARD_TASK_AGGREGATE_TYPE,
  BOARD_THREAD_AGGREGATE_TYPE,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { followChanges } from "../../../connection";
import { useFollowed } from "../../../host";
import { routeOfSegments } from "../../../preview-shell";
import {
  type GoalOutcome,
  type GoalSource,
  mergeGoalBoards,
} from "../../../preview-shell/goals";
import {
  executorOf,
  type LiveSnapshot,
  type LiveTranscript,
  readGoalThread,
  shellDataOf,
  startGoal,
} from "../..";
import {
  goalBoardOf,
  type GoalProgram,
  goalProgramOf,
  type GoalThread,
  taskOf,
} from "../../goals";
import { tellingFailure } from "../../send";
import { answerOf, NOTHING } from "../reads";

import { type Runner, tellingDone } from "./ports";

/** The open goal's thread reads again at each change of a board, task or thread; every 10 seconds while the change stream is down. */
const THREAD_PACE = followChanges(
  {
    types: [
      BOARD_AGGREGATE_TYPE,
      BOARD_TASK_AGGREGATE_TYPE,
      BOARD_THREAD_AGGREGATE_TYPE,
    ],
  },
  "10 seconds",
);

/** The goal the address opens, as a page or in its drawer over a list (`w/<ws>/goals/<id>`), while the Node holds that goal. */
export const goalIdOf = (pathname: string, live?: LiveSnapshot) => {
  const route = routeOfSegments(pathname.split("/").filter(Boolean).slice(1));
  const goalId = route?.kind === "goal" ? route.goalId : undefined;
  return goalId !== undefined &&
    live?.boards !== undefined &&
    taskOf(live.boards, goalId) !== undefined
    ? goalId
    : undefined;
};

/** The open goal's task and thread (`board.task.show`) while the Node holds that goal. */
export const useGoalThread = (goalId: string | undefined) => {
  const program = useMemo(
    () =>
      goalId === undefined
        ? NOTHING
        : readGoalThread(goalId).pipe(Effect.map(Option.some)),
    [goalId],
  );
  return answerOf(useFollowed(program, "offline", THREAD_PACE));
};

type GoalFailure = Effect.Error<GoalProgram>;

/**
 * How a refused goal change reads: `failed` in the Node's words, or `filed`
 * when the new task stands but its assignment failed. When the Node never
 * answered that assignment, `again` sends it once more under its first
 * command id, through `sendAgain`.
 */
export const refusalOf = (
  { again, filed, text, unanswered }: GoalFailure,
  sendAgain: (retry: GoalProgram, next: (outcome: GoalOutcome) => void) => void,
): GoalOutcome => {
  if (filed === undefined) return { status: "failed", text };
  const retry =
    unanswered === true && again !== undefined
      ? again.pipe(Effect.mapError((failure) => ({ ...failure, filed })))
      : undefined;
  return {
    goalId: filed,
    status: "filed",
    text,
    ...(retry === undefined
      ? {}
      : {
          again: (next: (outcome: GoalOutcome) => void) => {
            sendAgain(retry, next);
          },
        }),
  };
};

/** Runs a goal change and tells `onOutcome` how the Node took it (`refusalOf`), then reads the Node again; a refusal that filed a task reads again too. */
export const runGoal =
  (runner: Runner) =>
  (program: GoalProgram, onOutcome: (outcome: GoalOutcome) => void): void => {
    runner.command.run(
      tellingFailure(
        tellingDone(program, () => {
          onOutcome({ status: "done" });
          runner.refresh();
        }),
        (failure) => {
          if (failure.filed !== undefined) runner.refresh();
          onOutcome(refusalOf(failure, runGoal(runner)));
        },
      ),
    );
  };

/** What the goal views read over one snapshot, and the page's runner their changes go through. */
export type GoalParts = Runner & {
  /** Whether the host sends `board.task.update` (`HostPage.taskUpdates`). */
  readonly canUpdate: boolean;
  readonly live: LiveSnapshot;
  /** Each create line draft's command id (`GoalContext.submissions`), kept across reads. */
  readonly submissions: WeakMap<object, string>;
  readonly thread?: GoalThread;
  readonly transcripts: readonly LiveTranscript[];
};

/** A Workspace's goal board over one snapshot: its Projects' boards and entries, with the open goal's thread. */
export const boardsIn =
  ({ live, thread, transcripts }: GoalParts) =>
  (workspaceId: string) => {
    const data = shellDataOf(live, workspaceId, transcripts);
    const ids = new Set(data.projects.map(({ id }) => id));
    return goalBoardOf(
      (live.boards ?? []).filter(({ projectId }) => ids.has(projectId)),
      {
        data,
        entries: [...live.byProject.values()].flat(),
        readAt: live.readAt,
        ...(thread === undefined ? {} : { thread }),
      },
    );
  };

/** Each goal change as a command: a caller that keeps a draft hears the outcome, and the rest leave a refusal to the rail. */
const changeOf =
  (
    { command, live, refresh, submissions }: GoalParts,
    boardIn: ReturnType<typeof boardsIn>,
  ): GoalSource["change"] =>
  (workspaceId, change, onOutcome) => {
    const executor = executorOf(live.usage);
    const program = goalProgramOf(change, {
      agentIds: new Set((live.agents ?? []).map(({ id }) => id)),
      board: boardIn(workspaceId),
      boards: live.boards ?? [],
      ...(executor === undefined ? {} : { executor }),
      start: startGoal,
      submissions,
    });
    if (onOutcome === undefined) command.run(program, refresh);
    else runGoal({ command, refresh })(program, onOutcome);
  };

/**
 * The goal views' source over one snapshot: each Workspace's Project goals
 * from the Node, and each change as a command, which the Node takes or
 * refuses with its reason. A refused board read shows no goals and refuses
 * each add, never a goal the browser keeps alone.
 */
export const goalSourceOf = (parts: GoalParts): GoalSource => {
  const boardIn = boardsIn(parts);
  return {
    boardOf: (workspaceId, local) =>
      mergeGoalBoards(local, boardIn(workspaceId)),
    canUpdate: parts.canUpdate,
    change: changeOf(parts, boardIn),
    projectsOf: (workspaceId) =>
      shellDataOf(parts.live, workspaceId).projects.map(({ id, name }) => ({
        id,
        name,
      })),
  };
};
