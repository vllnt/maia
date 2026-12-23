import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  type InvocationContextShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type BoardCaller,
  type BoardDelegateRequest,
  type BoardRequest,
  type BoardResult,
  isBoardDelegateRequest,
  isBoardKernelRequest,
  isBoardReadRequest,
  isBoardThreadRequest,
} from "../contract/index.js";
import { type BoardStore, callBoardKernel } from "../store/index.js";

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "The board requires an authenticated operator or a Session's own credential.",
  );

/** The person every local Session acts for: the Node's operator. */
const OPERATOR = {
  id: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  kind: "person",
} as const;

/** A person's delegation of a task to a new Session, which the Node composes: it starts Sessions. */
export type BoardDelegate = (
  caller: BoardCaller,
  request: BoardDelegateRequest,
) => Effect.Effect<BoardResult, NodeRuntimeError>;

type BoardServices = {
  readonly board: BoardStore;
  readonly delegate?: BoardDelegate;
};

const personOnly = () =>
  makeNodeRuntimeError(
    "role_denied",
    "A Session never delegates a task; a person does.",
  );

const run = (
  { board, delegate }: BoardServices,
  caller: BoardCaller,
  request: BoardRequest,
): Effect.Effect<BoardResult, NodeRuntimeError> => {
  if (isBoardThreadRequest(request)) return board.thread(caller, request);
  if (isBoardDelegateRequest(request))
    return caller.session === undefined && delegate !== undefined
      ? delegate(caller, request)
      : Effect.fail(personOnly());
  return isBoardReadRequest(request)
    ? board.read(caller, request)
    : board.mutate(caller, request);
};

/** The operator's caller, from the client context the Node resolved; the board refuses any attached or non-client context. */
export const operatorCaller = (
  client: InvocationContextShowResult,
): Effect.Effect<BoardCaller, NodeRuntimeError> =>
  client.attachmentUsed || client.principal.kind !== "client"
    ? Effect.fail(operatorRequired())
    : Effect.succeed({ actorId: client.actorId, principal: OPERATOR });

/** The operator's caller; the board refuses an Invocation attachment credential. */
const authenticateOperator = (
  profile: string,
  invocationCredential: Uint8Array | undefined,
): Effect.Effect<BoardCaller, NodeRuntimeError> =>
  invocationCredential === undefined
    ? Effect.flatMap(showAuthenticatedClientContext(profile), operatorCaller)
    : Effect.fail(operatorRequired());

/**
 * The operator's request: the principal claims, or an agent it names with
 * `as` (`<agent> via <principal>`), which adds no access. The board refuses
 * an Invocation attachment, as the Run ledger does. An assign, a cancel, a
 * create, a needs replace, a reopen or an update runs through the kernel,
 * which authenticates first.
 */
export const executeBoardRequest = Effect.fn("Board.executeRequest")(function* (
  services: BoardServices & { readonly profile: string },
  request: BoardRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<BoardResult, NodeRuntimeError> {
  const authenticate = authenticateOperator(
    services.profile,
    invocationCredential,
  );
  if (isBoardKernelRequest(request))
    return yield* callBoardKernel(services.board, authenticate, request);
  return yield* run(services, yield* authenticate, request);
});

/**
 * A request a Session authenticated with its own credential: the Node names
 * that Session as the claimant, for the operator, and keeps the call in the
 * Session's Workspace. The agent name defaults to the Session's role.
 */
export const executeSessionBoardRequest = (
  store: BoardStore,
  session: {
    readonly actorId: string;
    readonly role: string;
    readonly sessionId: string;
    readonly workspaceId: string;
  },
  request: BoardRequest,
): Effect.Effect<BoardResult, NodeRuntimeError> =>
  run(
    { board: store },
    {
      actorId: session.actorId,
      principal: OPERATOR,
      session: {
        agent: session.role,
        sessionId: session.sessionId,
        workspaceId: session.workspaceId,
      },
    },
    request,
  );
