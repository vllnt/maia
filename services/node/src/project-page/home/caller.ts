import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  type InvocationContextShowResult,
  type SessionRole,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { ProjectPageCaller } from "../stored/index.js";

/** The person every local client and Session acts for: the Node's operator. */
const OPERATOR = {
  id: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  kind: "person",
} as const;

export const operatorRequired = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Project Pages need an authenticated operator without an Invocation attachment, or a Session's own credential.",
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
 * The caller of a Session that authenticated with its own credential: it
 * acts for the operator, every revision names the Session, its Agent, its
 * parent chain and the routine whose fire drives its turn, it reaches no
 * Project but its own, and its role and Agent decide which blocks it changes.
 */
export const sessionPageCaller = (session: {
  readonly actorId: string;
  readonly agentId?: string;
  readonly parentChain: readonly string[];
  readonly projectId: string;
  readonly role: SessionRole;
  readonly routineId?: string;
  readonly sessionId: string;
}): ProjectPageCaller => ({
  actor: {
    ...(session.agentId === undefined ? {} : { agent: session.agentId }),
    ...(session.parentChain.length === 0
      ? {}
      : { parentChain: session.parentChain }),
    principal: OPERATOR,
    ...(session.routineId === undefined
      ? {}
      : { routineId: session.routineId }),
    sessionId: session.sessionId,
  },
  actorId: session.actorId,
  projectId: session.projectId,
  session: {
    ...(session.agentId === undefined ? {} : { agentId: session.agentId }),
    role: session.role,
    sessionId: session.sessionId,
  },
});
