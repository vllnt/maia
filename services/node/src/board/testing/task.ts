import type { DatabaseSync } from "node:sqlite";

import type { BoardPlanTask } from "@maiaos/protocol";
import { Effect } from "effect";

import type { BoardCaller } from "../contract/index.js";
import type { BoardStore } from "../store/index.js";

import {
  claimResult,
  expectMethod,
  OPERATOR,
  send,
  WORKSPACE,
} from "./store.js";
import { command } from "./thread.js";

/** Task helpers for the needs and plan tests (BRD-1c). */

type TaskRef = { readonly id: string; readonly revision: string };

export const createTask = (
  store: BoardStore,
  input: {
    readonly caller?: BoardCaller;
    readonly needs?: readonly string[];
    readonly path?: string;
    readonly text?: string;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.create",
      parameters: {
        commandId: command(),
        ...(input.needs === undefined ? {} : { needs: input.needs }),
        path: input.path ?? "dev",
        text: input.text ?? "Do the work.",
        workspaceId: WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.create").task,
  );

export const showTask = (store: BoardStore, taskId: string) =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.show",
      parameters: { taskId },
    }),
    (result) => expectMethod(result, "board.task.show").task,
  );

export const claimTask = (
  store: BoardStore,
  task: TaskRef,
  input: { readonly as?: string; readonly caller?: BoardCaller } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.claim",
      parameters: {
        ...(input.as === undefined ? {} : { as: input.as }),
        commandId: command(),
        expectedRevision: task.revision,
        taskId: task.id,
      },
    }),
    claimResult,
  );

/** Claims the task by id and completes or fails it; answers the settled task. */
export const finishTask = (
  store: BoardStore,
  task: TaskRef,
  outcome: "board.task.complete" | "board.task.fail" = "board.task.complete",
) =>
  Effect.gen(function* () {
    const claimed = yield* claimTask(store, task);
    const parameters = {
      claimToken: claimed.claimToken,
      commandId: command(),
      expectedRevision: claimed.task.revision,
      taskId: task.id,
    };
    const result = yield* outcome === "board.task.fail"
      ? send(store, OPERATOR, {
          method: outcome,
          parameters: { ...parameters, reason: "It broke." },
        })
      : send(store, OPERATOR, { method: outcome, parameters });
    return expectMethod(result, outcome).task;
  });

/** Cancels or reopens the task at its revision. */
export const changeTask = (
  store: BoardStore,
  task: TaskRef,
  method: "board.task.cancel" | "board.task.reopen",
) =>
  Effect.map(
    send(store, OPERATOR, {
      method,
      parameters: {
        commandId: command(),
        expectedRevision: task.revision,
        taskId: task.id,
      },
    }),
    (result) => expectMethod(result, method).task,
  );

export const planTasks = (
  store: BoardStore,
  tasks: readonly BoardPlanTask[],
  input: {
    readonly as?: string;
    readonly caller?: BoardCaller;
    readonly commandId?: string;
    readonly workspaceId?: string;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.plan",
      parameters: {
        ...(input.as === undefined ? {} : { as: input.as }),
        commandId: input.commandId ?? command(),
        tasks,
        workspaceId: input.workspaceId ?? WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.plan"),
  );

/** The rows a board table holds, to prove a refused change wrote none. */
export const rowCount = (
  database: DatabaseSync,
  table:
    "board_task_needs" | "board_tasks" | "board_threads" | "command_receipts",
): number =>
  Number(database.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
