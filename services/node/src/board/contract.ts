import { createHash } from "node:crypto";

import type {
  BoardActor,
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type BoardRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `board.${string}` }
>;
type BoardTaskRequest = Extract<
  BoardRequest,
  { readonly method: `board.task.${string}` }
>;
export type BoardReadRequest = Extract<
  BoardTaskRequest,
  { readonly method: "board.task.list" | "board.task.show" }
>;
/** A plan creates up to 32 tasks at once (BRD-1c); its receipt is the board's. */
export type BoardPlanRequest = Extract<
  BoardTaskRequest,
  { readonly method: "board.task.plan" }
>;
/** The owner's changes (BRD-1n): assign, promote a thread, replace needs and update; no Session makes them. */
export type BoardManageRequest = Extract<
  BoardTaskRequest,
  {
    readonly method:
      | "board.task.assign"
      | "board.task.needs.replace"
      | "board.task.promote"
      | "board.task.update";
  }
>;
/** A person's delegation of a task to a new Session (TASK-FLOW-1); no Session makes one. */
export type BoardDelegateRequest = Extract<
  BoardTaskRequest,
  { readonly method: `board.task.delegate.${string}` }
>;
export type BoardMutationRequest = Exclude<
  BoardTaskRequest,
  | BoardDelegateRequest
  | BoardManageRequest
  | BoardPlanRequest
  | BoardReadRequest
>;
/** Every change to one task, recorded with the task's receipt. */
export type BoardTaskChangeRequest = BoardManageRequest | BoardMutationRequest;
/** Messages and threads, which are not tasks: post, reply, path read and thread show. */
export type BoardThreadRequest = Exclude<BoardRequest, BoardTaskRequest>;
export type BoardThreadReadRequest = Extract<
  BoardThreadRequest,
  { readonly method: "board.path.read" | "board.thread.show" }
>;
export type BoardThreadMutationRequest = Exclude<
  BoardThreadRequest,
  BoardThreadReadRequest
>;
export type BoardResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `board.${string}` }
>;

export const isBoardRequest = (
  request: LocalNodeRequestPayload,
): request is BoardRequest => request.method.startsWith("board.");

export const isBoardThreadRequest = (
  request: BoardRequest,
): request is BoardThreadRequest => !request.method.startsWith("board.task.");

export const isBoardThreadReadRequest = (
  request: BoardThreadRequest,
): request is BoardThreadReadRequest =>
  request.method === "board.path.read" ||
  request.method === "board.thread.show";

export const isBoardManageRequest = (
  request: BoardManageRequest | BoardMutationRequest | BoardPlanRequest,
): request is BoardManageRequest =>
  request.method === "board.task.assign" ||
  request.method === "board.task.needs.replace" ||
  request.method === "board.task.promote" ||
  request.method === "board.task.update";

/** The board methods the kernel runs; `makeBoardStore`'s kernel operations name the same list, as a test checks. */
export const BOARD_KERNEL_METHODS = [
  "board.task.assign",
  "board.task.cancel",
  "board.task.create",
  "board.task.needs.replace",
  "board.task.reopen",
  "board.task.update",
] as const satisfies readonly BoardTaskChangeRequest["method"][];

/** The task changes the kernel runs: the lookup and the write share one transaction after authentication, strict decoding and authorization. */
export type BoardKernelRequest = Extract<
  BoardTaskChangeRequest,
  { readonly method: (typeof BOARD_KERNEL_METHODS)[number] }
>;

const KERNEL_METHODS: ReadonlySet<string> = new Set(BOARD_KERNEL_METHODS);

export const isBoardKernelRequest = (
  request: BoardRequest,
): request is BoardKernelRequest => KERNEL_METHODS.has(request.method);

export const isBoardDelegateRequest = (
  request: BoardRequest,
): request is BoardDelegateRequest =>
  request.method.startsWith("board.task.delegate.");

export const isBoardReadRequest = (
  request: BoardRequest,
): request is BoardReadRequest =>
  request.method === "board.task.list" || request.method === "board.task.show";

/**
 * Who calls: the actor its receipts name and the principal it acts for. A
 * Session credential adds `session`, which the Node sets itself: the claimant
 * then names that Session, and every call stays in its Workspace. A request
 * cannot name a Session.
 */
export type BoardCaller = {
  readonly actorId: string;
  readonly principal: Extract<BoardActor, { readonly kind: "bot" | "person" }>;
  readonly session?: {
    /**
     * The name the Session's actor shows when the request names none, today
     * its role. It never matches an assignee: a claim matches the Agent the
     * Session started from, which the Node reads from its own record of the
     * Session, whatever `as` says.
     */
    readonly agent: string;
    readonly sessionId: string;
    readonly workspaceId: string;
  };
};

/** The actor a change records: `<agent> via <principal>` when an agent acts, else the principal. */
export const boardActorOf = (
  caller: BoardCaller,
  agent: string | undefined,
): BoardActor => {
  const { principal, session } = caller;
  if (session !== undefined)
    return {
      agent: agent ?? session.agent,
      kind: "session",
      sessionId: session.sessionId,
      via: principal,
    };
  return agent === undefined
    ? principal
    : { agent, kind: "session", via: principal };
};

/** Every request that changes the board under a command id. */
export type BoardCommandRequest =
  | BoardDelegateRequest
  | BoardPlanRequest
  | BoardTaskChangeRequest
  | BoardThreadMutationRequest;

export type BoardCommandIdentity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: BoardCommandRequest["method"];
  readonly requestDigest: string;
};

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => Number(left > right) - Number(left < right))
      .map(([key, item]) => [key, sorted(item)]),
  );
};

/** Binds a command id to the actor, its Session, the method and the exact input: a retry replays, a reuse conflicts. */
export const boardCommandIdentity = (
  caller: BoardCaller,
  request: BoardCommandRequest,
): BoardCommandIdentity => ({
  actorId: caller.actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.board/command/v1",
        caller.actorId,
        caller.session?.sessionId ?? "",
        request.method,
        sorted(request.parameters),
      ]),
    )
    .digest("hex"),
});

export const claimTokenDigest = (token: string): string =>
  createHash("sha256").update(token).digest("hex");
