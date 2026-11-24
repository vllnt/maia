import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  type InvocationContextShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type BoardCaller,
  type BoardRequest,
  type BoardResult,
  isBoardReadRequest,
  isBoardThreadRequest,
} from "./contract.js";
import type { BoardStore } from "./store.js";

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

const run = (
  store: BoardStore,
  caller: BoardCaller,
  request: BoardRequest,
): Effect.Effect<BoardResult, NodeRuntimeError> => {
  if (isBoardThreadRequest(request)) return store.thread(caller, request);
  return isBoardReadRequest(request)
    ? store.read(caller, request)
    : store.mutate(caller, request);
};

/** The operator's caller, from the client context the Node resolved; the board refuses any attached or non-client context. */
export const operatorCaller = (
  client: InvocationContextShowResult,
): Effect.Effect<BoardCaller, NodeRuntimeError> =>
  client.attachmentUsed || client.principal.kind !== "client"
    ? Effect.fail(operatorRequired())
    : Effect.succeed({ actorId: client.actorId, principal: OPERATOR });

/**
 * The operator's request: the principal claims, or an agent it names with
 * `as` (`<agent> via <principal>`), which adds no access. The board refuses
 * an Invocation attachment, as the Run ledger does.
 */
export const executeBoardRequest = Effect.fn("Board.executeRequest")(function* (
  services: { readonly board: BoardStore; readonly profile: string },
  request: BoardRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<BoardResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const client = yield* showAuthenticatedClientContext(services.profile);
  return yield* run(services.board, yield* operatorCaller(client), request);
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
    store,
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
