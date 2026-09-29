import type { Session } from "@maiaos/protocol";
import { agentPermissionPreflightSchema } from "@maiaos/protocol/agent-definition";
import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import type { SessionRuntimeActivation } from "../session/storage/activation.js";
import type { NodeDatabaseResource } from "../storage/node-database.js";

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

// Read Node-owned state. Neither a definition's requested IDs nor process
// integration authorization is an Agent operation grant.
export const preflightAgentPermissions = Effect.fn(
  "Agent.preflightPermissions",
)(function* (
  database: Pick<NodeDatabaseResource, "showSession"> &
    Partial<Pick<NodeDatabaseResource, "readAgentPermissionGrant">>,
  activation: Pick<SessionRuntimeActivation, "sessionId" | "workspaceId">,
) {
  const { session } = yield* database.showSession(activation.sessionId);
  if (
    session.id !== activation.sessionId ||
    session.workspaceId !== activation.workspaceId
  ) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "Session activation scope does not match its durable Session.",
      ),
    );
  }
  if (session.agentDefinitionRef === undefined) return;
  const grant = yield* database.readAgentPermissionGrant?.(session.id) ??
    Effect.succeed(undefined);
  if (grant !== undefined) {
    if (
      grant.actorId !== "actor_local_user" ||
      grant.sessionId !== session.id ||
      grant.workspaceId !== session.workspaceId ||
      grant.expectedSessionRevision !== session.revision ||
      grant.expectedWorkspaceRevision !== session.workspaceRevision ||
      grant.definitionRef.key !== session.agentDefinitionRef.key ||
      grant.definitionRef.version !== session.agentDefinitionRef.version ||
      grant.definitionRef.contentDigest !==
        session.agentDefinitionRef.contentDigest
    ) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "storage_conflict",
          "The persisted Agent permission scope is stale.",
        ),
      );
    }
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "The granted Agent operations have no reviewed bound-worker adapter.",
      ),
    );
  }
  return yield* captureDenial(session);
});
