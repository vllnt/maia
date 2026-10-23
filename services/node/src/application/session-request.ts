import {
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
  type LocalNodeSuccessResult,
  type ProjectGuardShowResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
  SESSION_ROLE_OPERATIONS,
  type SessionCreateResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  isPortLeaseRequest,
  type PortLeaseRequest,
  type PortLeaseService,
} from "../port-lease/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { SessionControlRequest } from "../runtime/node-api/request/index.js";
import {
  executeSessionMailboxRequest,
  isSessionMailboxRequest,
  listSessionsWithAttention,
  type SessionCreator,
  type SessionListServices,
} from "../session/application/index.js";
import type { SessionMailboxDatabaseOperations } from "../session/index.js";
import type { SessionPrincipal } from "../session-credential/index.js";

type ChildCreateRequest = Extract<
  SessionControlRequest,
  { readonly method: "session.create" }
>;

/** What a Session principal's operations reach; each one stays within the Session's scope. */
export type SessionPrincipalServices = {
  readonly createChild: (
    request: ChildCreateRequest,
    creator: SessionCreator,
  ) => Effect.Effect<SessionCreateResult, NodeRuntimeError>;
  readonly mailbox: SessionMailboxDatabaseOperations;
  readonly portLeases?: PortLeaseService;
  readonly sessions: SessionListServices;
  readonly showProjectGuard: (
    projectId: string,
  ) => Effect.Effect<ProjectGuardShowResult, NodeRuntimeError>;
};

/** Receipts name the Session that acted, never the operator. */
export const sessionActorId = (principal: SessionPrincipal): string =>
  `actor_${principal.sessionId}`;

const roleDenied = (principal: SessionPrincipal, message: string) =>
  Effect.fail(
    makeNodeRuntimeError(
      SESSION_ROLE_DENIED_ERROR_CODE,
      `The ${principal.role} role of this Session credential ${message}`,
    ),
  );

const showContext = (
  principal: SessionPrincipal,
): Effect.Effect<InvocationContextShowResult, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "The Session invocation context is invalid.",
      ),
    try: () =>
      invocationContextShowResultSchema.parse({
        actorId: sessionActorId(principal),
        allowedActions: [...SESSION_ROLE_OPERATIONS[principal.role]],
        attachmentUsed: false,
        contextRevision: "1",
        credential: "session",
        expiresAt: principal.expiresAt,
        issuedAt: principal.issuedAt,
        method: "context.show",
        principal: { id: principal.sessionId, kind: "session" },
        related: {
          sessionId: principal.sessionId,
          workspaceId: principal.workspaceId,
        },
        role: principal.role,
        schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
      }),
  });

const executePortLease = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: PortLeaseRequest,
) =>
  services.portLeases === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "This Node does not lease ports.",
        ),
      )
    : services.portLeases.execute(
        {
          actorId: sessionActorId(principal),
          principalId: principal.sessionId,
          sessionId: principal.sessionId,
        },
        request,
      );

/**
 * A child stays in its parent's Workspace and reads it; a person creates
 * every coding Session, with its own writable worktree.
 */
const createChild = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: ChildCreateRequest,
) => {
  if (request.parameters.worktree !== undefined)
    return roleDenied(
      principal,
      "cannot create a coding Session; a person creates one with a base ref.",
    );
  return request.parameters.workspaceId === principal.workspaceId
    ? services.createChild(request, {
        actorId: sessionActorId(principal),
        parentSessionId: principal.sessionId,
      })
    : roleDenied(principal, "creates children in its own Workspace only.");
};

const listProjectSessions = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Extract<SessionControlRequest, { readonly method: "session.list" }>,
) => {
  const projectId = principal.projectId;
  if (typeof projectId !== "string" || projectId.length === 0)
    return roleDenied(principal, "has no resolved Project scope.");
  if (
    request.parameters.projectId !== undefined &&
    request.parameters.projectId !== projectId
  )
    return roleDenied(principal, "lists Sessions in its own Project only.");
  return listSessionsWithAttention(services.sessions, {
    ...request.parameters,
    projectId,
  });
};

/**
 * Runs one operation the role gate admitted, as the Session: its own
 * context, its own leases, its own Project's Sessions and guards, and
 * children in its own Workspace. The gate already checked the role's operations.
 */
export const executeSessionPrincipalRequest = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (request.method === "session.list")
    return listProjectSessions(services, principal, request);
  if (request.method === "context.show") return showContext(principal);
  if (isSessionMailboxRequest(request))
    return executeSessionMailboxRequest(
      services.mailbox,
      {
        actorId: sessionActorId(principal),
        sessionId: principal.sessionId,
        workspaceId: principal.workspaceId,
      },
      request,
    );
  if (isPortLeaseRequest(request))
    return executePortLease(services, principal, request);
  if (request.method === "project.guard.show")
    return request.parameters.projectId === principal.projectId
      ? services.showProjectGuard(principal.projectId)
      : roleDenied(principal, "reads its own Project's guards only.");
  if (request.method === "session.create")
    return createChild(services, principal, request);
  return roleDenied(principal, `does not allow ${request.method}.`);
};
