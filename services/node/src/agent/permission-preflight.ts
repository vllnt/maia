import type { Session, SessionShowResult } from "@maiaos/protocol";
import { agentPermissionPreflightSchema } from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SessionRuntimeActivation } from "../session/storage/index.js";

import type { AgentPermissionDatabaseOperations } from "./permission-database-operations.js";

const captureDenial = (session: Session) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "storage_corrupt",
        "Bound Session permission scope is invalid.",
      ),
    try: () => {
      const result = agentPermissionPreflightSchema.parse({
        definitionRef: { ...session.agentDefinitionRef },
        grantedOperationIds: [],
        reason: "explicit_agent_grant_unavailable",
        schemaVersion: "maia.agent-permission-preflight/v1",
        sessionId: session.id,
        sessionRevision: session.revision,
        status: "denied",
        workspaceId: session.workspaceId,
        workspaceRevision: session.workspaceRevision,
      });
      Object.freeze(result.definitionRef);
      Object.freeze(result.grantedOperationIds);
      return Object.freeze(result);
    },
  });

type PreflightDatabase = {
  readonly showSession: (
    sessionId: string,
  ) => Effect.Effect<SessionShowResult, NodeRuntimeError>;
} & Partial<
  Pick<AgentPermissionDatabaseOperations, "readAgentPermissionGrant">
>;

type PreflightActivation = Pick<
  SessionRuntimeActivation,
  "sessionId" | "workspaceId"
>;

type PersistedGrant = NonNullable<
  Effect.Success<
    ReturnType<AgentPermissionDatabaseOperations["readAgentPermissionGrant"]>
  >
>;

type AgentDefinitionReference = NonNullable<Session["agentDefinitionRef"]>;

const activationMatchesSession = (
  session: Session,
  activation: PreflightActivation,
) =>
  session.id === activation.sessionId &&
  session.workspaceId === activation.workspaceId;

const grantMatchesSession = (
  grant: PersistedGrant,
  session: Session,
  definitionRef: AgentDefinitionReference,
) =>
  grant.actorId === "actor_local_user" &&
  grant.sessionId === session.id &&
  grant.workspaceId === session.workspaceId &&
  grant.expectedSessionRevision === session.revision &&
  grant.expectedWorkspaceRevision === session.workspaceRevision &&
  grant.definitionRef.key === definitionRef.key &&
  grant.definitionRef.version === definitionRef.version &&
  grant.definitionRef.contentDigest === definitionRef.contentDigest;

// A persisted grant never becomes effective: a stale scope conflicts, and a
// matching scope still lacks a reviewed bound-worker adapter.
const rejectPersistedGrant = (
  grant: PersistedGrant,
  session: Session,
  definitionRef: AgentDefinitionReference,
) =>
  Effect.fail(
    grantMatchesSession(grant, session, definitionRef)
      ? makeNodeRuntimeError(
          "command_not_implemented",
          "The granted Agent operations have no reviewed bound-worker adapter.",
        )
      : makeNodeRuntimeError(
          "storage_conflict",
          "The persisted Agent permission scope is stale.",
        ),
  );

// Read Node-owned state. Neither a definition's requested IDs nor process
// integration authorization is an Agent operation grant.
export const preflightAgentPermissions = Effect.fn(
  "Agent.preflightPermissions",
)(function* (database: PreflightDatabase, activation: PreflightActivation) {
  const { session } = yield* database.showSession(activation.sessionId);
  if (!activationMatchesSession(session, activation)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "Session activation scope does not match its durable Session.",
      ),
    );
  }
  const definitionRef = session.agentDefinitionRef;
  if (definitionRef === undefined) return;
  const grant = yield* database.readAgentPermissionGrant?.(session.id) ??
    Effect.undefined;
  if (grant !== undefined) {
    return yield* rejectPersistedGrant(grant, session, definitionRef);
  }
  return yield* captureDenial(session);
});
