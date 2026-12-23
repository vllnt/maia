import { SESSION_ROLE_OPERATIONS } from "../../session-guard/index.js";

export const MAX_INVOCATION_CONTEXT_PROJECTION_BYTES = 16 * 1024;
/**
 * The most allowed actions a context or an attachment carries: the largest
 * operation set any Session role holds, so a Session's own `context.show`
 * still fits when its role gains an operation.
 */
export const MAX_INVOCATION_CONTEXT_ALLOWED_ACTIONS = Math.max(
  ...Object.values(SESSION_ROLE_OPERATIONS).map(({ length }) => length),
);
export const INVOCATION_CONTEXT_ACTOR_LOCAL_USER = "actor_local_user" as const;
export const INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID = "client_local" as const;
export const INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW = "context.show" as const;
export const INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE =
  "node_context_unavailable" as const;
export const INVOCATION_CONTEXT_ERROR_OVERRIDE_FORBIDDEN =
  "context_override_forbidden" as const;
export const INVOCATION_ATTACHMENT_CREDENTIAL_BYTES = 32;
