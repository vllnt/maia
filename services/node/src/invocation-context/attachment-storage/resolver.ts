import {
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  type InvocationContextShowResult,
} from "@maiaos/protocol";

export const LOCAL_INVOCATION_CONTEXT_REVISION = "1";

export const resolveAuthenticatedClientContext = (_input: {
  readonly profile: string;
}): InvocationContextShowResult => ({
  actorId: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: false,
  contextRevision: LOCAL_INVOCATION_CONTEXT_REVISION,
  method: "context.show",
  principal: {
    id: INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
    kind: "client",
  },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
});

/**
 * What a paired client or a panel session reads as its context: the person
 * who paired it. The Node's operator alone confirms a pairing, so that
 * person is the operator, who works as `actor_local_user`.
 */
export const resolvePairedPersonContext = (
  displayName: string,
): InvocationContextShowResult => ({
  actorId: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  allowedActions: [INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW],
  attachmentUsed: false,
  contextRevision: LOCAL_INVOCATION_CONTEXT_REVISION,
  method: "context.show",
  principal: {
    displayName,
    id: INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
    kind: "person",
  },
  schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
});
