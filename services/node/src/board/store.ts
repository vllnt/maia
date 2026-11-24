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
  BoardThreadRequest,
} from "./contract.js";
import { isBoardThreadReadRequest } from "./contract.js";
import { type BoardMint, mutateBoard } from "./mutations.js";
import {
  listBoardTasks,
  readHeldTasks,
  type SessionHeldTasks,
  showBoardTask,
} from "./reads.js";
import type { BoardSource } from "./records.js";
import { mutateThread } from "./thread-mutations.js";
import { readBoardThreads } from "./thread-reads.js";

/** Board task authority over the Node database; every change takes the Node's writer lock. */
export type BoardStore = {
  /** The board tasks each Session holds at the clock's now, in one query; a Session holding none holds 0. */
  readonly heldTasks: (
    sessionIds: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, SessionHeldTasks>, NodeRuntimeError>;
  readonly mutate: (
    caller: BoardCaller,
    request: BoardMutationRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
  readonly read: (
    caller: BoardCaller,
    request: BoardReadRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
  /** Messages and threads (BRD-1m): a post and a reply write; a path read and a thread show read. */
  readonly thread: (
    caller: BoardCaller,
    request: BoardThreadRequest,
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
        ...request.parameters,
        now,
        ...(workspaceId === undefined ? {} : { workspaceId }),
      });
    if (workspaceId === undefined)
      return listBoardTasks(source, request.parameters, now);
    if (
      request.parameters.workspaceId !== undefined &&
      request.parameters.workspaceId !== workspaceId
    )
      throw makeNodeRuntimeError(
        "role_denied",
        "A Session reaches its own Workspace's board only.",
      );
    return listBoardTasks(source, { ...request.parameters, workspaceId }, now);
  };

type BoardStoreInput = BoardSource & {
  readonly mint?: BoardMint;
  readonly semaphore: Semaphore.Semaphore;
};

/** A path read or thread show samples the clock once; a post or reply samples it inside the writer lock. */
const threadWith =
  (input: BoardStoreInput): BoardStore["thread"] =>
  (caller, request) =>
    isBoardThreadReadRequest(request)
      ? Effect.flatMap(DateTime.now, (now) =>
          wrapStoreRead(() =>
            readBoardThreads(
              { ...input, caller, now: DateTime.formatIso(now) },
              request,
            ),
          ),
        )
      : wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
          mutateThread(
            {
              caller,
              database: input.database,
              mint: input.mint ?? randomMint,
              readLedgerRun: input.readLedgerRun,
            },
            sampleNow,
            request,
          ),
        );

/**
 * `mint` is for tests that need fixed ids and tokens. The clock is Effect's,
 * so a lease runs on `TestClock` in tests.
 */
export const makeBoardStore = (input: BoardStoreInput): BoardStore => ({
  heldTasks: (sessionIds) =>
    Effect.flatMap(DateTime.now, (now) =>
      wrapStoreRead(() =>
        readHeldTasks(input.database, sessionIds, DateTime.formatIso(now)),
      ),
    ),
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
  thread: threadWith(input),
});
