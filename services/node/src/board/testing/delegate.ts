import type { DatabaseSync } from "node:sqlite";

import type {
  BoardTaskDelegateConfirmResult,
  BoardTaskDelegatePreviewParameters,
  BoardTaskDelegatePreviewResult,
  SessionCreateParameters,
} from "@maiaos/protocol";
import { DateTime, Effect } from "effect";

import { asNodeRuntimeError } from "../../runtime/errors/index.js";
import { makePreviewProofs } from "../../session/preview-proof/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import type { BoardCaller } from "../contract/index.js";
import {
  type DelegateServices,
  type DelegateSessions,
  executeDelegateRequest,
} from "../delegate/index.js";
import type { BoardStore } from "../store/index.js";

import { insertSession, OPERATOR } from "./store.js";
import { command } from "./thread.js";

/**
 * Sessions a delegation creates, as rows the board can bind a claim to,
 * each with its `alongside` write in one SQLite transaction: a refused
 * write leaves no row. A create answers its command ID once.
 * `beforeCreate` runs after the delegation's checks, where a racing change
 * lands.
 */
export const delegateSessions = (
  database: DatabaseSync,
  beforeCreate: Effect.Effect<unknown> = Effect.void,
) => {
  const created: SessionCreateParameters[] = [];
  const byCommand = new Map<string, string>();
  const sessions: DelegateSessions = {
    create: (parameters, { alongside }) =>
      Effect.flatMap(Effect.andThen(beforeCreate, DateTime.now), (now) =>
        Effect.try({
          catch: (error) =>
            asNodeRuntimeError(error, "storage_failed", "The create failed."),
          try: () => {
            const known = byCommand.get(parameters.commandId);
            if (known !== undefined)
              return { delivery: "duplicate" as const, id: known };
            const id = `session_d${String(created.length + 1)}`;
            inImmediateTransaction(database, () => {
              insertSession(database, id);
              alongside({ id }, DateTime.formatIso(now));
            });
            created.push(parameters);
            byCommand.set(parameters.commandId, id);
            return { delivery: "new" as const, id };
          },
        }),
      ),
  };
  return { created, sessions };
};

/** Whether the Session row exists: a refused delegation leaves none. */
export const sessionExists = (database: DatabaseSync, sessionId: string) =>
  database
    .prepare("SELECT 1 AS found FROM sessions WHERE session_id = ?")
    .get(sessionId) !== undefined;

export const delegateServices = (
  board: BoardStore,
  sessions: DelegateSessions,
): DelegateServices => ({
  board,
  previewProofs: makePreviewProofs(),
  sessions,
});

type TaskRef = { readonly id: string; readonly revision: string };

export const previewDelegation = (
  services: DelegateServices,
  task: TaskRef,
  input: {
    readonly caller?: BoardCaller;
    readonly executor?: BoardTaskDelegatePreviewParameters["executor"];
  } = {},
) =>
  Effect.flatMap(
    executeDelegateRequest(services, input.caller ?? OPERATOR, {
      method: "board.task.delegate.preview",
      parameters: {
        commandId: command(),
        expectedRevision: task.revision,
        ...(input.executor === undefined ? {} : { executor: input.executor }),
        taskId: task.id,
      },
    }),
    (result) =>
      result.method === "board.task.delegate.preview"
        ? Effect.succeed(result)
        : Effect.die("Expected a delegation preview."),
  );

/** Confirms what `preview` sealed, with `change` applied to the confirmation. */
export const confirmDelegation = (
  services: DelegateServices,
  preview: BoardTaskDelegatePreviewResult,
  change: Partial<BoardTaskDelegatePreviewResult> = {},
) => {
  const {
    claimBinding: _binding,
    goal: _goal,
    method: _method,
    workspaceId: _workspace,
    ...parameters
  } = { ...preview, ...change };
  return Effect.flatMap(
    executeDelegateRequest(services, OPERATOR, {
      method: "board.task.delegate.confirm",
      parameters,
    }),
    (result) =>
      result.method === "board.task.delegate.confirm"
        ? Effect.succeed(result)
        : Effect.die("Expected a delegation confirmation."),
  );
};

/** Previews and confirms a delegation of `task` by the operator. */
export const delegateTask = (
  services: DelegateServices,
  task: TaskRef,
): Effect.Effect<
  BoardTaskDelegateConfirmResult,
  { readonly code: string; readonly message: string }
> =>
  Effect.flatMap(previewDelegation(services, task), (preview) =>
    confirmDelegation(services, preview),
  );
