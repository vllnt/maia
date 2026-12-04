import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  type InvocationContextShowResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type { ProjectPageDatabaseOperations } from "./database-operations.js";
import type {
  ProjectPageCaller,
  ProjectPageRequest,
  ProjectPageResult,
} from "./stored/index.js";

export type ProjectPageRequestServices = {
  /** The authenticated client's invocation context, which the Node composes from its profile. */
  readonly client: Effect.Effect<InvocationContextShowResult, NodeRuntimeError>;
  readonly database: Pick<
    ProjectPageDatabaseOperations,
    "executeProjectPageRequest"
  >;
};

/** The person every local client and Session acts for: the Node's operator. */
const OPERATOR = {
  id: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  kind: "person",
} as const;

const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Project Pages need an authenticated operator without an Invocation attachment; Session access arrives with the Page agent tools.",
  );

/** The operator's caller; an attached or non-client context fails, so a principal never upgrades. */
export const operatorPageCaller = (
  client: InvocationContextShowResult,
): Effect.Effect<ProjectPageCaller, NodeRuntimeError> =>
  client.attachmentUsed || client.principal.kind !== "client"
    ? Effect.fail(operatorRequired())
    : Effect.succeed({
        actor: { principal: OPERATOR },
        actorId: client.actorId,
      });

/**
 * Precondition: the Node transport authenticated the profile's operator, a
 * person. The Node refuses a Session credential here; the Page agent
 * tools (P6) route a Session through `sessionPageCaller`.
 */
export const executeProjectPageRequest = Effect.fn(
  "ProjectPage.executeRequest",
)(function* (
  services: ProjectPageRequestServices,
  request: ProjectPageRequest,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<ProjectPageResult, NodeRuntimeError> {
  if (invocationCredential !== undefined)
    return yield* Effect.fail(operatorRequired());
  const caller = yield* operatorPageCaller(yield* services.client);
  return yield* services.database.executeProjectPageRequest(caller, request);
});

/**
 * The caller of a Session that authenticated with its own credential: it
 * acts for the operator, every revision names the Session, its Agent and its
 * parent chain, and it reaches no Project but its own.
 */
export const sessionPageCaller = (session: {
  readonly actorId: string;
  readonly agent: string;
  readonly parentChain: readonly string[];
  readonly projectId: string;
  readonly sessionId: string;
}): ProjectPageCaller => ({
  actor: {
    agent: session.agent,
    ...(session.parentChain.length === 0
      ? {}
      : { parentChain: session.parentChain }),
    principal: OPERATOR,
    sessionId: session.sessionId,
  },
  actorId: session.actorId,
  projectId: session.projectId,
});
