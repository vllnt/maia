import { randomBytes } from "node:crypto";

import { DateTime, Effect, type Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";

import type {
  BoardCaller,
  BoardMutationRequest,
  BoardReadRequest,
  BoardResult,
} from "./contract.js";
import { type BoardMint, mutateBoard } from "./mutations.js";
import { listBoardTasks, showBoardTask } from "./reads.js";
import type { BoardSource } from "./records.js";

/** Board task authority over the Node database; every change takes the Node's writer lock. */
export type BoardStore = {
  readonly mutate: (
    caller: BoardCaller,
    request: BoardMutationRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
  readonly read: (
    caller: BoardCaller,
    request: BoardReadRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
};

/** 128-bit ids and a 256-bit claim token. */
const randomMint: BoardMint = {
  id: (prefix) => `${prefix}_${randomBytes(16).toString("hex")}`,
  token: () => randomBytes(32).toString("base64url"),
};

const readWith =
  (source: BoardSource, now: string) =>
  (caller: BoardCaller, request: BoardReadRequest): BoardResult => {
    const workspaceId = caller.session?.workspaceId;
    if (request.method === "board.task.show")
      return showBoardTask(source, {
        now,
        taskId: request.parameters.taskId,
        ...(workspaceId === undefined ? {} : { workspaceId }),
      });
    if (
      workspaceId !== undefined &&
      request.parameters.workspaceId !== workspaceId
    )
      throw makeNodeRuntimeError(
        "role_denied",
        "A Session reaches its own Workspace's board only.",
      );
    return listBoardTasks(source, request.parameters, now);
  };

/**
 * `mint` is for tests that need fixed ids and tokens. The clock is Effect's,
 * so a lease runs on `TestClock` in tests.
 */
export const makeBoardStore = (
  input: BoardSource & {
    readonly mint?: BoardMint;
    readonly semaphore: Semaphore.Semaphore;
  },
): BoardStore => ({
  mutate: (caller, request) =>
    wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
      mutateBoard(
        {
          caller,
          database: input.database,
          mint: input.mint ?? randomMint,
          readLedgerRun: input.readLedgerRun,
          sampleNow,
        },
        request,
      ),
    ),
  read: (caller, request) =>
    Effect.flatMap(DateTime.now, (now) =>
      wrapStoreRead(() =>
        readWith(input, DateTime.formatIso(now))(caller, request),
      ),
    ),
});
