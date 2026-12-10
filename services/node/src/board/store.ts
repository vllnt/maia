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
  BoardManageRequest,
  BoardMutationRequest,
  BoardPlanRequest,
  BoardReadRequest,
  BoardResult,
  BoardThreadRequest,
} from "./contract.js";
import { isBoardManageRequest, isBoardThreadReadRequest } from "./contract.js";
import { manageBoard } from "./manage.js";
import {
  type BoardMint,
  type ClaimBinding,
  type Context,
  mutateBoard,
} from "./mutations.js";
import { planBoardTasks } from "./plan.js";
import {
  listBoardTasks,
  readHeldTasks,
  type SessionHeldTasks,
  showBoardTask,
} from "./reads.js";
import type { BoardSource } from "./records.js";
import { mutateThread } from "./thread-mutations.js";
import { readBoardThreads } from "./thread-reads.js";

/** A write's context: `sampleNow` reads the clock inside the writer lock. */
export type BoardWriteContext = Omit<Context, "now"> & {
  readonly sampleNow: () => string;
};

/** Board task authority over the Node database; every change takes the Node's writer lock. */
export type BoardStore = {
  /** The board tasks each Session holds at the clock's now, in one query; a Session holding none holds 0. */
  readonly heldTasks: (
    sessionIds: readonly string[],
  ) => Effect.Effect<ReadonlyMap<string, SessionHeldTasks>, NodeRuntimeError>;
  /** A read of the board at the clock's now, for the board's delegation scope. */
  readonly inspect: <TValue>(
    caller: BoardCaller,
    read: (context: Context) => TValue,
  ) => Effect.Effect<TValue, NodeRuntimeError>;
  /**
   * A task change, a plan of up to 32 tasks (BRD-1c) or an owner's change
   * (BRD-1n). `binding` is the Node's own: a claim for a Session it starts
   * for a task holds until that Session ends; no request names it.
   */
  readonly mutate: (
    caller: BoardCaller,
    request: BoardManageRequest | BoardMutationRequest | BoardPlanRequest,
    binding?: ClaimBinding,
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
  /** A write under the Node's writer lock, for the board's delegation scope. */
  readonly transact: <TValue>(
    caller: BoardCaller,
    write: (context: BoardWriteContext) => TValue,
  ) => Effect.Effect<TValue, NodeRuntimeError>;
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

/** A read samples the clock once; a write samples it inside the writer lock. */
const accessWith = (
  input: BoardStoreInput,
): Pick<BoardStore, "inspect" | "transact"> => {
  const base = (caller: BoardCaller) => ({
    caller,
    database: input.database,
    mint: input.mint ?? randomMint,
    readLedgerRun: input.readLedgerRun,
  });
  return {
    inspect: (caller, read) =>
      Effect.flatMap(DateTime.now, (now) =>
        wrapStoreRead(() =>
          read({ ...base(caller), now: DateTime.formatIso(now) }),
        ),
      ),
    transact: (caller, write) =>
      wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
        write({ ...base(caller), sampleNow }),
      ),
  };
};

/**
 * `mint` is for tests that need fixed ids and tokens. The clock is Effect's,
 * so a lease runs on `TestClock` in tests.
 */
export const makeBoardStore = (input: BoardStoreInput): BoardStore => {
  const access = accessWith(input);
  return {
    ...access,
    heldTasks: (sessionIds) =>
      Effect.flatMap(DateTime.now, (now) =>
        wrapStoreRead(() =>
          readHeldTasks(input.database, sessionIds, DateTime.formatIso(now)),
        ),
      ),
    mutate: (caller, request, binding) =>
      access.transact(caller, (context) => {
        if (request.method === "board.task.plan")
          return planBoardTasks(context, request);
        return isBoardManageRequest(request)
          ? manageBoard(context, request)
          : mutateBoard(context, request, binding);
      }),
    read: (caller, request) =>
      access.inspect(caller, ({ now }) =>
        readWith(input, now)(caller, request),
      ),
    thread: threadWith(input),
  };
};
