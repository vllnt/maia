import {
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
  type LocalNodeSuccessResult,
  SESSION_ROLE_OPERATIONS,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { isBoardRequest } from "../../board/index.js";
import { isBrowserRequest } from "../../browser/index.js";
import { isPortLeaseRequest } from "../../port-lease/index.js";
import {
  isProjectPageRequest,
  withLiveBlocks,
} from "../../project-page/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import type { SessionControlRequest } from "../../runtime/node-api/request/index.js";
import { isSessionMailboxRequest } from "../../session/application/index.js";
import type { SessionPrincipal } from "../../session-credential/index.js";
import { isOwnTriggerRequest } from "../session-triggers/index.js";

import {
  createChild,
  driveChild,
  isChildDriveRequest,
  readOrSuperviseChild,
} from "./child.js";
import { listProjectSessions, readOwnProject } from "./project.js";
import { isPersonProposal, proposeForPerson } from "./proposals.js";
import {
  executeOwnPullRequests,
  isOwnPullRequestRequest,
} from "./pull-requests.js";
import {
  executeBackground,
  executeOwnBoard,
  executeOwnBrowser,
  executeOwnMailbox,
  executePortLease,
  executeTriggers,
  isBackgroundRequest,
} from "./resources.js";
import {
  roleDenied,
  sessionActorId,
  type SessionPrincipalServices,
} from "./services.js";
import { executeOwnSecret, isSecretRequest, showOwnTools } from "./tools.js";

/** The ids a Session works within; a Session of no Project names none. */
const relatedIds = (principal: SessionPrincipal) => ({
  ...(principal.projectId.length > 0 ? { projectId: principal.projectId } : {}),
  sessionId: principal.sessionId,
  workspaceId: principal.workspaceId,
});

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
        related: relatedIds(principal),
        role: principal.role,
        schemaVersion: INVOCATION_CONTEXT_SCHEMA_VERSION,
      }),
  });

/**
 * The Pages of the Session's own Project. The store refuses another Project
 * with `role_denied` and decides from the Session's role and the Node's
 * record of its Agent which blocks it changes. A shown Page's `live` blocks
 * read as this Session would call each read: a read its role lacks is
 * `role_denied`, and every other runs through the same scoping.
 */
const executeOwnPages = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: Parameters<
    SessionPrincipalServices["pages"]["executeSessionPageRequest"]
  >[1],
) =>
  services.pages
    .executeSessionPageRequest(
      {
        actorId: sessionActorId(principal),
        projectId: principal.projectId,
        role: principal.role,
        sessionId: principal.sessionId,
      },
      request,
    )
    .pipe(
      Effect.flatMap(
        withLiveBlocks({
          read: (bound) =>
            SESSION_ROLE_OPERATIONS[principal.role].includes(bound.method)
              ? executeSessionPrincipalRequest(services, principal, bound)
              : roleDenied(principal, `does not allow ${bound.method}.`),
          sessionId: principal.sessionId,
        }),
      ),
    );

/** The Session's own mailbox, leases, browser, board, pull requests, triggers, Project Pages and background jobs (with its children's); none for any other operation. */
const executeOwnResource = (
  services: SessionPrincipalServices,
  principal: SessionPrincipal,
  request: SessionControlRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> | undefined => {
  if (isSessionMailboxRequest(request))
    return executeOwnMailbox(services, principal, request);
  if (isPortLeaseRequest(request))
    return executePortLease(services, principal, request);
  if (isBrowserRequest(request))
    return executeOwnBrowser(services, principal, request);
  if (isBoardRequest(request))
    return executeOwnBoard(services, principal, request);
  if (isOwnPullRequestRequest(request))
    return executeOwnPullRequests(services, principal, request);
  if (isOwnTriggerRequest(request))
    return executeTriggers(services, principal, request);
  if (isProjectPageRequest(request))
    return executeOwnPages(services, principal, request);
  if (isBackgroundRequest(request))
    return executeBackground(services, principal, request);
  return undefined;
};

/**
 * Runs one operation the role gate admitted, as the Session: its own
 * context, its own leases, its own Project's Sessions, guards and routines, and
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
  if (request.method === "session.tools.show")
    return showOwnTools(services, principal, request.parameters);
  const own = executeOwnResource(services, principal, request);
  if (own !== undefined) return own;
  if (request.method === "inbox.post")
    return services.postToInbox(
      { actorId: sessionActorId(principal), sessionId: principal.sessionId },
      request.parameters,
    );
  if (isSecretRequest(request))
    return executeOwnSecret(services, principal, request);
  const ownProject = readOwnProject(services, principal, request);
  if (ownProject !== undefined) return ownProject;
  if (request.method === "session.create")
    return createChild(services, principal, request);
  if (isPersonProposal(request))
    return proposeForPerson(services, principal, request);
  if (isChildDriveRequest(request))
    return driveChild(services, principal, request);
  return readOrSuperviseChild(services, principal, request);
};
