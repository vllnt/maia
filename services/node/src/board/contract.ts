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
export type BoardMutationRequest = Exclude<BoardTaskRequest, BoardReadRequest>;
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
    /** The agent name when the request names none: the Session's role. */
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

export type BoardCommandIdentity = {
  readonly actorId: string;
  readonly commandId: string;
  readonly method: (
    BoardMutationRequest | BoardThreadMutationRequest
  )["method"];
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
  request: BoardMutationRequest | BoardThreadMutationRequest,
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
