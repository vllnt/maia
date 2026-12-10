import type { DatabaseSync } from "node:sqlite";

import type {
  BoardTaskDelegateConfirmResult,
  BoardTaskDelegatePreviewParameters,
  BoardTaskDelegatePreviewResult,
  SessionCreateParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { makePreviewProofs } from "../../session/preview-proof/index.js";
import type { BoardCaller } from "../contract.js";
import {
  type DelegateServices,
  type DelegateSessions,
  executeDelegateRequest,
} from "../delegate/index.js";
import type { BoardStore } from "../store.js";

import { insertSession, OPERATOR } from "./store.js";
import { command } from "./thread.js";

/**
 * Sessions a delegation creates, as rows the board can bind a claim to: a
 * create answers its command ID once, and `beforeClaim` runs after the
 * create, where a racing change lands.
 */
export const delegateSessions = (
  database: DatabaseSync,
  beforeClaim: () => Effect.Effect<void> = () => Effect.void,
) => {
  const created: SessionCreateParameters[] = [];
  const stopped: string[] = [];
  const byCommand = new Map<string, string>();
  const sessions: DelegateSessions = {
    create: (parameters) =>
      Effect.gen(function* () {
        const known = byCommand.get(parameters.commandId);
        if (known !== undefined) return { id: known, role: "worker" };
        created.push(parameters);
        const id = `session_d${String(created.length)}`;
        insertSession(database, id);
        byCommand.set(parameters.commandId, id);
        yield* beforeClaim();
        return { id, role: "worker" };
      }),
    stop: ({ sessionId }) =>
      Effect.sync(() => {
        stopped.push(sessionId);
      }),
  };
  return { created, sessions, stopped };
};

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
