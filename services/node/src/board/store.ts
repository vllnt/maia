import { randomBytes } from "node:crypto";

import { boardTaskCancelParametersSchema } from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import { kernelCall, type KernelOperation } from "../kernel/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWriteAtLock,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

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
  cancelTask,
  type ClaimBinding,
  type Context,
  mutateBoard,
  replayTaskCommand,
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

type CancelRequest = Extract<
  BoardMutationRequest,
  { readonly method: "board.task.cancel" }
>;

/** `board.task.cancel` as the kernel runs it. */
export type BoardCancelOperation = KernelOperation<
  BoardCaller,
  CancelRequest["parameters"],
  BoardResult
>;

/** Board task authority over the Node database; every change takes the Node's writer lock. */
export type BoardStore = {
  /** The one cancel path: the Node's routes and `mutate` both run it through the kernel. */
  readonly cancel: BoardCancelOperation;
  /** The board at `now` for a write inside a transaction another owner holds, as the Session create a delegation joins. */
  readonly contextAt: (caller: BoardCaller, now: string) => Context;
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

/** No Session role reaches `board.task.cancel` (`SESSION_ROLE_OPERATIONS`); a person cancels. */
const authorizeCancel = (caller: BoardCaller) =>
  caller.session === undefined
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "role_denied",
          "A Session never cancels a task; a person does.",
        ),
      );

const cancelRequest = (
  parameters: CancelRequest["parameters"],
): CancelRequest => ({ method: "board.task.cancel", parameters });

/** The lookup and the change share one immediate transaction, whose clock reads after the writer lock. */
const cancelWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardCancelOperation => ({
  authorize: authorizeCancel,
  method: "board.task.cancel",
  parameters: boardTaskCancelParametersSchema,
  transact: (caller, body) =>
    wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
      inImmediateTransaction(input.database, () => {
        const context = { ...base(caller), now: sampleNow() };
        return body({
          apply: (parameters) => cancelTask(context, cancelRequest(parameters)),
          replay: (parameters) =>
            replayTaskCommand(context, cancelRequest(parameters)),
        });
      }),
    ),
});

/** A caller's context without its clock. */
const baseWith = (input: BoardStoreInput) => (caller: BoardCaller) => ({
  caller,
  database: input.database,
  mint: input.mint ?? randomMint,
  readLedgerRun: input.readLedgerRun,
});

/** A read that samples the clock once. */
const inspectWith =
  (base: ReturnType<typeof baseWith>): BoardStore["inspect"] =>
  (caller, read) =>
    Effect.flatMap(DateTime.now, (now) =>
      wrapStoreRead(() =>
        read({ ...base(caller), now: DateTime.formatIso(now) }),
      ),
    );

/** A cancel runs through the kernel; every other change takes the writer lock here. */
const mutateWith =
  (
    input: BoardStoreInput,
    base: ReturnType<typeof baseWith>,
    cancel: BoardCancelOperation,
  ): BoardStore["mutate"] =>
  (caller, request, binding) =>
    request.method === "board.task.cancel"
      ? kernelCall(cancel, {
          authenticate: Effect.succeed(caller),
          input: request.parameters,
        })
      : wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) => {
          const context = { ...base(caller), sampleNow };
          if (request.method === "board.task.plan")
            return planBoardTasks(context, request);
          return isBoardManageRequest(request)
            ? manageBoard(context, request)
            : mutateBoard(context, request, binding);
        });

/**
 * `mint` is for tests that need fixed ids and tokens. The clock is Effect's,
 * so a lease runs on `TestClock` in tests.
 */
export const makeBoardStore = (input: BoardStoreInput): BoardStore => {
  const base = baseWith(input);
  const inspect = inspectWith(base);
  const cancel = cancelWith(input, base);
  return {
    cancel,
    contextAt: (caller, now) => ({ ...base(caller), now }),
    heldTasks: (sessionIds) =>
      Effect.flatMap(DateTime.now, (now) =>
        wrapStoreRead(() =>
          readHeldTasks(input.database, sessionIds, DateTime.formatIso(now)),
        ),
      ),
    inspect,
    mutate: mutateWith(input, base, cancel),
    read: (caller, request) =>
      inspect(caller, ({ now }) => readWith(input, now)(caller, request)),
    thread: threadWith(input),
  };
};
