import { randomBytes } from "node:crypto";

import {
  boardTaskAssignParametersSchema,
  boardTaskCancelParametersSchema,
  boardTaskCreateParametersSchema,
  boardTaskNeedsReplaceParametersSchema,
  boardTaskReopenParametersSchema,
  boardTaskUpdateParametersSchema,
  localNodeRequestPayloadSchema,
  type RuntimeSchema,
} from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import { kernelCall, type KernelOperation } from "../../kernel/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  wrapStoreRead,
  wrapStoreWriteAtLock,
} from "../../storage/journal/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import type {
  BoardCaller,
  BoardKernelRequest,
  BoardManageRequest,
  BoardMutationRequest,
  BoardPlanRequest,
  BoardReadRequest,
  BoardResult,
  BoardThreadRequest,
} from "../contract/index.js";
import {
  isBoardKernelRequest,
  isBoardManageRequest,
  isBoardRequest,
  isBoardThreadReadRequest,
} from "../contract/index.js";
import {
  assignTask,
  manageBoard,
  replaceNeeds,
  updateTask,
} from "../planning/index.js";
import { planBoardTasks } from "../planning/index.js";
import type { BoardSource } from "../records/index.js";
import {
  type BoardMint,
  cancelOrReopen,
  type ClaimBinding,
  type Context,
  createTask,
  mutateBoard,
  replayTaskCommand,
} from "../tasks/index.js";
import {
  listBoardTasks,
  readHeldTasks,
  type SessionHeldTasks,
  showBoardTask,
} from "../threads/index.js";
import { mutateThread } from "../threads/index.js";
import { readBoardThreads } from "../threads/index.js";

type KernelRequest<TMethod extends BoardKernelRequest["method"]> = Extract<
  BoardKernelRequest,
  { readonly method: TMethod }
>;

/** A board task change as the kernel runs it. */
type BoardTaskOperation<TRequest extends BoardKernelRequest> = KernelOperation<
  BoardCaller,
  TRequest["parameters"],
  BoardResult
>;

/** `board.task.cancel` as the kernel runs it. */
export type BoardCancelOperation = BoardTaskOperation<
  KernelRequest<"board.task.cancel">
>;

/** `board.task.assign` as the kernel runs it. */
export type BoardAssignOperation = BoardTaskOperation<
  KernelRequest<"board.task.assign">
>;

/** `board.task.create` as the kernel runs it. */
export type BoardCreateOperation = BoardTaskOperation<
  KernelRequest<"board.task.create">
>;

/** `board.task.needs.replace` as the kernel runs it. */
export type BoardNeedsReplaceOperation = BoardTaskOperation<
  KernelRequest<"board.task.needs.replace">
>;

/** `board.task.reopen` as the kernel runs it. */
export type BoardReopenOperation = BoardTaskOperation<
  KernelRequest<"board.task.reopen">
>;

/** `board.task.update` as the kernel runs it. */
export type BoardUpdateOperation = BoardTaskOperation<
  KernelRequest<"board.task.update">
>;

/** Board task authority over the Node database; every change takes the Node's writer lock. */
export type BoardStore = {
  /** The one assign path: the Node's routes and `mutate` both run it through the kernel. */
  readonly assign: BoardAssignOperation;
  /** The one cancel path: the Node's routes and `mutate` both run it through the kernel. */
  readonly cancel: BoardCancelOperation;
  /** The board at `now` for a write inside a transaction another owner holds, as the Session create a delegation joins. */
  readonly contextAt: (caller: BoardCaller, now: string) => Context;
  /** The one create path: the Node's routes and `mutate` both run it through the kernel. */
  readonly create: BoardCreateOperation;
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
  /** The one needs replace path: the Node's routes and `mutate` both run it through the kernel. */
  readonly needsReplace: BoardNeedsReplaceOperation;
  readonly read: (
    caller: BoardCaller,
    request: BoardReadRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
  /** The one reopen path: the Node's routes and `mutate` both run it through the kernel. */
  readonly reopen: BoardReopenOperation;
  /** Messages and threads (BRD-1m): a post and a reply write; a path read and a thread show read. */
  readonly thread: (
    caller: BoardCaller,
    request: BoardThreadRequest,
  ) => Effect.Effect<BoardResult, NodeRuntimeError>;
  /** The one update path: the Node's routes and `mutate` both run it through the kernel. */
  readonly update: BoardUpdateOperation;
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

const sessionDenied = (message: string) =>
  Effect.fail(makeNodeRuntimeError("role_denied", message));

/** Refuses a Session's caller with `message`: a person makes the change. */
const personOnly = (message: string) => (caller: BoardCaller) =>
  caller.session === undefined ? Effect.void : sessionDenied(message);

/** One board task change for the kernel: who may make it, its strict schema and its change inside the transaction. */
type TaskChange<TRequest extends BoardKernelRequest> = {
  readonly authorize: (
    caller: BoardCaller,
    parameters: TRequest["parameters"],
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly change: (context: Context, request: TRequest) => BoardResult;
  readonly method: TRequest["method"];
  readonly parameters: RuntimeSchema<TRequest["parameters"]>;
  readonly request: (parameters: TRequest["parameters"]) => TRequest;
};

/** The lookup and the change share one immediate transaction, whose clock reads after the writer lock. */
const taskOperationWith = <TRequest extends BoardKernelRequest>(
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
  { authorize, change, method, parameters, request }: TaskChange<TRequest>,
): BoardTaskOperation<TRequest> => ({
  authorize,
  method,
  parameters,
  transact: (caller, body) =>
    wrapStoreWriteAtLock(input.semaphore, Effect.void, (sampleNow) =>
      inImmediateTransaction(input.database, () => {
        const context = { ...base(caller), now: sampleNow() };
        return body({
          apply: (decoded) => change(context, request(decoded)),
          replay: (decoded) => replayTaskCommand(context, request(decoded)),
        });
      }),
    ),
});

/** No Session role reaches `board.task.cancel` (`SESSION_ROLE_OPERATIONS`); a person cancels. */
const cancelWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardCancelOperation =>
  taskOperationWith(input, base, {
    authorize: personOnly("A Session never cancels a task; a person does."),
    change: cancelOrReopen,
    method: "board.task.cancel",
    parameters: boardTaskCancelParametersSchema,
    request: (parameters) => ({ method: "board.task.cancel", parameters }),
  });

/** No Session role reaches `board.task.reopen` (`SESSION_ROLE_OPERATIONS`); a person reopens. */
const reopenWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardReopenOperation =>
  taskOperationWith(input, base, {
    authorize: personOnly("A Session never reopens a task; a person does."),
    change: cancelOrReopen,
    method: "board.task.reopen",
    parameters: boardTaskReopenParametersSchema,
    request: (parameters) => ({ method: "board.task.reopen", parameters }),
  });

/** A person creates anywhere; a Session creates on its own Workspace's board alone, and sets no priority: people set the order. */
const authorizeCreate = (
  { session }: BoardCaller,
  { priority, workspaceId }: KernelRequest<"board.task.create">["parameters"],
): Effect.Effect<void, NodeRuntimeError> => {
  if (session === undefined) return Effect.void;
  if (priority !== undefined)
    return sessionDenied(
      "A Session cannot set a task's priority; a person does.",
    );
  return session.workspaceId === workspaceId
    ? Effect.void
    : sessionDenied("A Session reaches its own Workspace's board only.");
};

const createWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardCreateOperation =>
  taskOperationWith(input, base, {
    authorize: authorizeCreate,
    change: createTask,
    method: "board.task.create",
    parameters: boardTaskCreateParametersSchema,
    request: (parameters) => ({ method: "board.task.create", parameters }),
  });

/** The board's owner assigns; a Session's credential never does (BRD-1n). */
const assignWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardAssignOperation =>
  taskOperationWith(input, base, {
    authorize: personOnly(
      "A Session cannot assign a task; the board's owner does.",
    ),
    change: assignTask,
    method: "board.task.assign",
    parameters: boardTaskAssignParametersSchema,
    request: (parameters) => ({ method: "board.task.assign", parameters }),
  });

/** A person updates a task; a Session's credential never does (TASK-MODEL-1). */
const updateWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardUpdateOperation =>
  taskOperationWith(input, base, {
    authorize: personOnly(
      "A Session cannot update a task; the board's owner does.",
    ),
    change: updateTask,
    method: "board.task.update",
    parameters: boardTaskUpdateParametersSchema,
    request: (parameters) => ({ method: "board.task.update", parameters }),
  });

/** The board's owner replaces a task's needs; a Session's credential never does (BRD-1n). */
const needsReplaceWith = (
  input: BoardStoreInput,
  base: ReturnType<typeof baseWith>,
): BoardNeedsReplaceOperation =>
  taskOperationWith(input, base, {
    authorize: personOnly(
      "A Session cannot replace a task's needs; the board's owner does.",
    ),
    change: replaceNeeds,
    method: "board.task.needs.replace",
    parameters: boardTaskNeedsReplaceParametersSchema,
    request: (parameters) => ({
      method: "board.task.needs.replace",
      parameters,
    }),
  });

/** The task changes the kernel runs. */
type BoardKernel = Pick<
  BoardStore,
  "assign" | "cancel" | "create" | "needsReplace" | "reopen" | "update"
>;

/** The whole request decodes with the protocol payload schema, before the kernel and its writer lock. */
const decodeKernelRequest = (request: BoardKernelRequest) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError("frame_invalid", "The board request is invalid."),
    try: () => {
      const parsed = localNodeRequestPayloadSchema.parse(request);
      if (isBoardRequest(parsed) && isBoardKernelRequest(parsed)) return parsed;
      throw new TypeError("Expected a board kernel request.");
    },
  });

/**
 * Runs a kernel task change: authenticates the caller `authenticate`
 * yields, decodes the whole request, then hands the kernel the caller and
 * the parameters. The Node's route authenticates its operator here; `mutate`
 * passes the caller it already has.
 */
export const callBoardKernel = Effect.fn("Board.callKernel")(function* (
  store: BoardKernel,
  authenticate: Effect.Effect<BoardCaller, NodeRuntimeError>,
  input: BoardKernelRequest,
): Effect.fn.Return<BoardResult, NodeRuntimeError> {
  const caller = yield* authenticate;
  const request = yield* decodeKernelRequest(input);
  const call = {
    authenticate: Effect.succeed(caller),
    input: request.parameters,
  };
  switch (request.method) {
    case "board.task.assign":
      return yield* kernelCall(store.assign, call);
    case "board.task.cancel":
      return yield* kernelCall(store.cancel, call);
    case "board.task.create":
      return yield* kernelCall(store.create, call);
    case "board.task.needs.replace":
      return yield* kernelCall(store.needsReplace, call);
    case "board.task.reopen":
      return yield* kernelCall(store.reopen, call);
    case "board.task.update":
      return yield* kernelCall(store.update, call);
  }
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

/** An assign, a cancel, a create, a needs replace, a reopen or an update runs through the kernel; every other change takes the writer lock here. */
const mutateWith =
  (
    input: BoardStoreInput,
    base: ReturnType<typeof baseWith>,
    kernel: BoardKernel,
  ): BoardStore["mutate"] =>
  (caller, request, binding) =>
    isBoardKernelRequest(request)
      ? callBoardKernel(kernel, Effect.succeed(caller), request)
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
  const kernel = {
    assign: assignWith(input, base),
    cancel: cancelWith(input, base),
    create: createWith(input, base),
    needsReplace: needsReplaceWith(input, base),
    reopen: reopenWith(input, base),
    update: updateWith(input, base),
  };
  return {
    ...kernel,
    contextAt: (caller, now) => ({ ...base(caller), now }),
    heldTasks: (sessionIds) =>
      Effect.flatMap(DateTime.now, (now) =>
        wrapStoreRead(() =>
          readHeldTasks(input.database, sessionIds, DateTime.formatIso(now)),
        ),
      ),
    inspect,
    mutate: mutateWith(input, base, kernel),
    read: (caller, request) =>
      inspect(caller, ({ now }) => readWith(input, now)(caller, request)),
    thread: threadWith(input),
  };
};
